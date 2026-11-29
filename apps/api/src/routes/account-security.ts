import rateLimit from '@fastify/rate-limit';
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type { Database } from '../infrastructure/database.js';
import {
  commonPasswordBlocklist,
  createOpaqueSecurityToken,
  digestSecurityToken,
  hashPassword,
  parseOpaqueSecurityToken,
  parsePasswordHash,
  parseSecurityTokenDigest,
  securityTokenMatchesDigest,
  validateNewPassword,
  verifyPassword,
  type PasswordBlocklist,
} from '../modules/identity-access/security/index.js';
import { enqueueEmail } from '../modules/notifications/outbox.js';
import type { DataKeyring } from '../shared/security/data-encryption.js';
import { ApiError } from './api-error.js';
import { mfaStatusFor } from './mfa-status.js';
import { twoStepRequiredMessage } from './tenant-authorization.js';
import { csrfCookieName, sessionCookieName } from './authentication-cookies.js';
import {
  clearAuthenticationCookies,
  findAuthenticationRecord,
  readSingleHeader,
  resolveSession,
} from './authentication.js';

interface Options {
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
  passwordBlocklist?: PasswordBlocklist;
}

const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const resetAnswer = {
  message:
    'If that email belongs to an account, we’ve sent a link to reset the password. It works for 30 minutes.',
};

function parseBody<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, 'Request body is invalid');
  return parsed.data;
}

/**
 * ADR 0017 account security: password reset by email, password change, and
 * the person's own session list. Every write needs the CSRF double submit.
 */
export const accountSecurityRoutes: FastifyPluginAsync<Options> = async (
  app,
  options,
) => {
  const blocklist = options.passwordBlocklist ?? commonPasswordBlocklist;
  await app.register(rateLimit, { global: false });

  // Password and session changes need two-step sign-in first when the
  // account uses it, so a stolen password alone can't take over the account.
  const requireSession = async (request: FastifyRequest, write: boolean) => {
    const authenticated = await authenticateSessionRequest(
      options.database,
      options.environment,
      request,
      write,
    );
    const mfa = await options.database.withSystemTransaction((tx) =>
      mfaStatusFor(tx, options.environment, authenticated.tokenDigest),
    );
    if (mfa.required && !mfa.verified)
      throw new ApiError(403, twoStepRequiredMessage);
    return authenticated;
  };

  app.post(
    '/auth/password-reset',
    { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { email } = parseBody(
        z.object({ email: z.string().max(320) }).strict(),
        request.body,
      );
      const token = createOpaqueSecurityToken();
      await options.database.withSystemTransaction(async (tx) => {
        const account = (
          await tx.query<{ email: string }>(
            'SELECT email FROM app.request_password_reset($1, $2, $3, $4, $5)',
            [
              email,
              randomUUID(),
              digestSecurityToken(token),
              randomUUID(),
              request.id,
            ],
          )
        ).rows[0];
        if (account)
          await enqueueEmail(tx, options.keyring, {
            companyId: null,
            to: account.email,
            template: 'password-reset',
            secret: token,
          });
      });
      // The same answer whether or not the account exists.
      return reply
        .status(202)
        .header('cache-control', 'no-store')
        .send(resetAnswer);
    },
  );

  app.post(
    '/auth/password-reset/complete',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parseBody(
        z
          .object({ token: tokenSchema, password: z.string().max(256) })
          .strict(),
        request.body,
      );
      const passwordHash = await hashPassword(
        await validateNewPassword(body.password, blocklist),
      );
      try {
        await options.database.withSystemTransaction(async (tx) => {
          const account = (
            await tx.query<{ email: string }>(
              'SELECT email FROM app.complete_password_reset($1, $2, $3, $4)',
              [
                digestSecurityToken(parseOpaqueSecurityToken(body.token)),
                passwordHash,
                randomUUID(),
                request.id,
              ],
            )
          ).rows[0]!;
          await enqueueEmail(tx, options.keyring, {
            companyId: null,
            to: account.email,
            template: 'password-changed',
          });
        });
      } catch (error) {
        if ((error as { code?: unknown }).code === '22023')
          throw new ApiError(
            400,
            'This reset link is invalid or has expired. Ask for a new one.',
          );
        throw error;
      }
      clearAuthenticationCookies(reply, options.environment);
      return reply.status(204).header('cache-control', 'no-store').send();
    },
  );

  app.post(
    '/auth/password',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parseBody(
        z
          .object({
            currentPassword: z.string().max(256),
            newPassword: z.string().max(256),
          })
          .strict(),
        request.body,
      );
      const authenticated = await requireSession(request, true);
      const record = await options.database.withSystemTransaction((tx) =>
        findAuthenticationRecord(tx, authenticated.session.email),
      );
      if (
        record === undefined ||
        !(await verifyPassword(
          parsePasswordHash(record.passwordHash),
          body.currentPassword,
        ))
      ) {
        if (record)
          await options.database.withSystemTransaction((tx) =>
            tx.query('SELECT app.record_authentication_failure($1)', [
              record.userAccountId,
            ]),
          );
        throw new ApiError(400, 'Your current password is not correct.');
      }
      const passwordHash = await hashPassword(
        await validateNewPassword(body.newPassword, blocklist),
      );
      const revoked = await options.database.withSystemTransaction(
        async (tx) => {
          const count = (
            await tx.query<{ revoked: number }>(
              'SELECT app.change_authenticated_password($1, $2, $3, $4) AS revoked',
              [
                authenticated.tokenDigest,
                passwordHash,
                randomUUID(),
                request.id,
              ],
            )
          ).rows[0]!.revoked;
          await enqueueEmail(tx, options.keyring, {
            companyId: null,
            to: authenticated.session.email,
            template: 'password-changed',
          });
          return count;
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .send({ otherSessionsSignedOut: revoked });
    },
  );

  app.get('/auth/sessions', async (request, reply) => {
    const authenticated = await requireSession(request, false);
    const sessions = await options.database.withSystemTransaction(
      async (tx) =>
        (
          await tx.query(
            `SELECT id, created_at AS "createdAt", last_seen_at AS "lastSeenAt",
                    absolute_expires_at AS "expiresAt", current
             FROM app.list_authenticated_sessions($1)`,
            [authenticated.tokenDigest],
          )
        ).rows,
    );
    return reply.header('cache-control', 'no-store').send({ sessions });
  });

  app.post(
    '/auth/sessions/revoke-others',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const authenticated = await requireSession(request, true);
      const revoked = await options.database.withSystemTransaction(
        async (tx) =>
          (
            await tx.query<{ revoked: number }>(
              'SELECT app.revoke_other_sessions($1, $2, $3) AS revoked',
              [authenticated.tokenDigest, randomUUID(), request.id],
            )
          ).rows[0]!.revoked,
      );
      return reply
        .header('cache-control', 'no-store')
        .send({ otherSessionsSignedOut: revoked });
    },
  );
};

/** The caller's live session, with the CSRF double submit checked on writes. */
export async function authenticateSessionRequest(
  database: Database,
  environment: Environment,
  request: FastifyRequest,
  write: boolean,
) {
  const token = request.cookies[sessionCookieName];
  const authenticated = await resolveSession(database, environment, token);
  if (authenticated === undefined || token === undefined)
    throw new ApiError(401, 'Authentication is required');
  if (write) {
    const cookie = request.cookies[csrfCookieName];
    const header = readSingleHeader(request.headers['x-csrf-token']);
    if (
      cookie === undefined ||
      header === undefined ||
      cookie !== header ||
      !securityTokenMatchesDigest(
        header,
        parseSecurityTokenDigest(authenticated.session.csrfTokenDigest),
      )
    )
      throw new ApiError(403, 'CSRF validation failed');
  }
  return {
    ...authenticated,
    tokenDigest: digestSecurityToken(parseOpaqueSecurityToken(token)),
  };
}
