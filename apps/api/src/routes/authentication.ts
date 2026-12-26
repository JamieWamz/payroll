import rateLimit from '@fastify/rate-limit';
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';

import { createCompany } from '../modules/companies/domain/index.js';
import { createUserAccount } from '../modules/identity-access/domain/index.js';
import {
  commonPasswordBlocklist,
  createSessionSecrets,
  digestSecurityToken,
  hashPassword,
  parseOpaqueSecurityToken,
  parsePasswordHash,
  parseSecurityTokenDigest,
  securityTokenMatchesDigest,
  validateNewPassword,
  verifyPassword,
  type PasswordBlocklist,
  type ValidatedPassword,
} from '../modules/identity-access/security/index.js';
import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import {
  createKeyedRateLimiter,
  emailRateLimitKey,
} from './keyed-rate-limit.js';
import { ApiError } from './api-error.js';
import { mfaStatusFor } from './mfa-status.js';
import { csrfCookieName, sessionCookieName } from './authentication-cookies.js';
import { applyRememberedDevice } from './remembered-device.js';

interface AuthenticationRoutesOptions {
  database: Database;
  environment: Environment;
  passwordBlocklist?: PasswordBlocklist;
  prefix?: string;
}

interface AuthenticationRecord {
  accountStatus: string;
  displayName: string;
  email: string;
  failedAttempts: number;
  lockedUntil: Date | null;
  passwordHash: string;
  userAccountId: string;
}

export interface MembershipRecord {
  companyCode: string;
  companyId: string;
  companyName: string;
  membershipId: string;
}

export interface SessionRecord {
  absoluteExpiresAt: Date;
  csrfTokenDigest: string;
  displayName: string;
  email: string;
  idleExpiresAt: Date;
  sessionId: string;
  userAccountId: string;
}

const registrationSchema = z
  .object({
    companyCode: z.string().max(128),
    companyName: z.string().max(320),
    displayName: z.string().max(240),
    email: z.string().max(320),
    password: z.string().max(256),
    inviteToken: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .optional(),
  })
  .strict();
const loginSchema = z
  .object({ email: z.string().max(320), password: z.string().max(256) })
  .strict();
/** One answer for every unusable invitation, including a wrong employee number. */
const invalidInvitationMessage =
  'This invitation is invalid, expired or revoked. Ask the company owner for a new link.';
const dummyPassword = 'zampayroll-timing-equalizer' as ValidatedPassword;

/** Sign-up from the sign-in page is closed (SELF_SIGNUP=invitation-only). */
export const selfSignupClosedMessage =
  'New workspaces are set up by invitation. Ask us for one, then use the link in the email.';

/**
 * The same words whether the email has an account or only the company code is
 * taken, so the answer does not confirm who uses ZamPayroll (audit finding S1).
 */
export const registrationRefusedMessage =
  'We couldn’t create this workspace with these details. If you already use ZamPayroll, sign in or reset your password. Otherwise, try a different company code.';

export const authenticationRoutes: FastifyPluginAsync<
  AuthenticationRoutesOptions
> = async (app, options) => {
  const passwordBlocklist =
    options.passwordBlocklist ?? commonPasswordBlocklist;
  const dummyPasswordHash = await hashPassword(dummyPassword);
  const mfaOf = (sessionTokenDigest: string) =>
    options.database.withSystemTransaction((transaction) =>
      mfaStatusFor(transaction, options.environment, sessionTokenDigest),
    );

  await app.register(rateLimit, { global: false });
  // Per account as well as per client address (see keyed-rate-limit.ts).
  const loginAttemptsPerEmail = createKeyedRateLimiter({
    max: 10,
    windowMs: 15 * 60_000,
  });

  app.post(
    '/auth/register',
    { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parseBody(registrationSchema, request.body);
      const userAccountId = randomUUID();
      const companyId = randomUUID();
      const membershipId = randomUUID();
      const roleId = randomUUID();
      const user = createUserAccount({
        displayName: body.displayName,
        email: body.email,
        id: userAccountId,
      });
      const company = createCompany({
        code: body.companyCode,
        id: companyId,
        name: body.companyName,
      });
      const session = createNewSession(options.environment);

      if (!body.inviteToken) {
        // Controlled launch: workspaces come only from operator invitations.
        if (options.environment.SELF_SIGNUP === 'invitation-only')
          throw new ApiError(403, selfSignupClosedMessage);
        try {
          const passwordHash = await hashPassword(
            await validateNewPassword(body.password, passwordBlocklist),
          );
          const authenticated = await options.database.withSystemTransaction(
            async (transaction) => {
              const existing = await findAuthenticationRecord(
                transaction,
                user.email,
              );
              if (existing !== undefined)
                throw new ApiError(409, registrationRefusedMessage);

              await transaction.query(
                `SELECT app.register_company_owner(
                   $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
                 )`,
                [
                  user.id,
                  company.id,
                  membershipId,
                  roleId,
                  user.email,
                  user.displayName,
                  company.code,
                  company.name,
                  passwordHash,
                  randomUUID(),
                  request.id,
                  null,
                ],
              );
              await persistSession(transaction, user.id, session, request.id);
              return {
                memberships: await findMemberships(transaction, user.id),
                user,
              };
            },
          );
          setAuthenticationCookies(reply, options.environment, session);
          return reply
            .status(201)
            .header('cache-control', 'no-store')
            .send({
              companies: serializeMemberships(authenticated.memberships),
              csrfToken: session.secrets.csrfToken,
              mfa: await mfaOf(session.secrets.sessionTokenDigest),
              user: {
                displayName: authenticated.user.displayName,
                email: authenticated.user.email,
                id: authenticated.user.id,
              },
            });
        } catch (error) {
          if (isPostgresError(error, '23505'))
            throw new ApiError(409, registrationRefusedMessage);
          throw error;
        }
      }

      const digest = digestSecurityToken(
        parseOpaqueSecurityToken(body.inviteToken),
      );
      let authenticated;
      try {
        authenticated = await options.database.withSystemTransaction(
          async (transaction) => {
            const invitation = (
              await transaction.query<{
                email: string;
                companyCode: string;
                companyName: string;
              }>(
                'SELECT email, company_code AS "companyCode", company_name AS "companyName" FROM app.inspect_workspace_invitation($1)',
                [digest],
              )
            ).rows[0];
            if (!invitation)
              throw new ApiError(
                409,
                'This invitation is invalid, expired or already used. Ask ZamPayroll for a new link.',
              );
            if (
              invitation.email !== user.email ||
              invitation.companyCode !== company.code ||
              invitation.companyName !== company.name
            ) {
              throw new ApiError(
                403,
                'Account and company details must match the invitation.',
              );
            }
            const existing = await findAuthenticationRecord(
              transaction,
              invitation.email,
            );
            if (existing) {
              const matches = await verifyPassword(
                parsePasswordHash(existing.passwordHash),
                body.password,
              );
              const locked =
                existing.lockedUntil !== null &&
                existing.lockedUntil.getTime() > Date.now();
              if (!matches || locked || existing.accountStatus !== 'active') {
                if (!matches && !locked)
                  await transaction.query(
                    'SELECT app.record_authentication_failure($1)',
                    [existing.userAccountId],
                  );
                await appendDeniedLoginAudit(
                  transaction,
                  existing.userAccountId,
                  request.id,
                );
                return undefined;
              }
              await transaction.query(
                'SELECT app.record_authentication_success($1)',
                [existing.userAccountId],
              );
            }
            const acceptedUser = existing
              ? createUserAccount({
                  id: existing.userAccountId,
                  email: existing.email,
                  displayName: existing.displayName,
                })
              : user;
            const passwordHash = existing
              ? null
              : await hashPassword(
                  await validateNewPassword(body.password, passwordBlocklist),
                );
            if (existing)
              await persistSession(
                transaction,
                acceptedUser.id,
                session,
                request.id,
              );
            await transaction.query(
              `SELECT app.accept_workspace_invitation(
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
             )`,
              [
                digest,
                acceptedUser.id,
                company.id,
                membershipId,
                roleId,
                acceptedUser.displayName,
                passwordHash,
                existing ? session.secrets.sessionTokenDigest : null,
                randomUUID(),
                request.id,
              ],
            );
            if (!existing)
              await persistSession(
                transaction,
                acceptedUser.id,
                session,
                request.id,
              );
            return {
              user: acceptedUser,
              memberships: (
                await findMemberships(transaction, acceptedUser.id)
              ).toSorted(
                (a, b) =>
                  Number(b.companyId === company.id) -
                  Number(a.companyId === company.id),
              ),
            };
          },
        );
      } catch (error) {
        if (isPostgresError(error, '23505')) {
          throw new ApiError(409, 'Account or company already exists');
        }
        if (isPostgresError(error, '22023'))
          throw new ApiError(
            409,
            'Invitation changed or can no longer be accepted. Ask ZamPayroll for a new link.',
          );
        throw error;
      }

      if (!authenticated)
        throw new ApiError(
          401,
          'The account credentials could not be verified. If you already have an account, use its existing password.',
        );
      setAuthenticationCookies(reply, options.environment, session);
      await reply
        .status(201)
        .header('cache-control', 'no-store')
        .send({
          companies: serializeMemberships(authenticated.memberships),
          csrfToken: session.secrets.csrfToken,
          mfa: await mfaOf(session.secrets.sessionTokenDigest),
          user: {
            displayName: authenticated.user.displayName,
            email: authenticated.user.email,
            id: authenticated.user.id,
          },
        });
    },
  );

  app.post(
    '/auth/workspace-invitation',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { token } = parseBody(
        z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
        request.body,
      );
      const invitation = await options.database.withSystemTransaction(
        async (tx) =>
          (
            await tx.query(
              'SELECT email, company_code AS "companyCode", company_name AS "companyName" FROM app.inspect_workspace_invitation($1)',
              [digestSecurityToken(parseOpaqueSecurityToken(token))],
            )
          ).rows[0],
      );
      if (!invitation)
        throw new ApiError(
          404,
          'This invitation is invalid, expired or already used. Ask ZamPayroll for a new link.',
        );
      return reply.header('cache-control', 'no-store').send(invitation);
    },
  );

  app.post(
    '/auth/login',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parseBody(loginSchema, request.body);
      if (!loginAttemptsPerEmail.allow(emailRateLimitKey(body.email)))
        throw new ApiError(
          429,
          'Too many sign-in attempts for this account. Wait 15 minutes, then try again.',
        );
      const authentication = await options.database.withSystemTransaction(
        async (transaction) => {
          const record = await findAuthenticationRecord(
            transaction,
            body.email,
          );
          const passwordHash =
            record === undefined
              ? dummyPasswordHash
              : parsePasswordHash(record.passwordHash);
          const passwordMatches = await verifyPassword(
            passwordHash,
            body.password,
          );
          const isLocked =
            record?.lockedUntil !== null &&
            record?.lockedUntil !== undefined &&
            record.lockedUntil.getTime() > Date.now();

          if (
            record === undefined ||
            record.accountStatus !== 'active' ||
            isLocked ||
            !passwordMatches
          ) {
            if (record !== undefined && !isLocked && !passwordMatches) {
              await transaction.query(
                'SELECT app.record_authentication_failure($1)',
                [record.userAccountId],
              );
            }
            await appendDeniedLoginAudit(
              transaction,
              record?.userAccountId,
              request.id,
            );
            return undefined;
          }

          await transaction.query(
            'SELECT app.record_authentication_success($1)',
            [record.userAccountId],
          );
          const session = createNewSession(options.environment);
          await persistSession(
            transaction,
            record.userAccountId,
            session,
            request.id,
          );
          // ADR 0037: a device remembered after two-step skips the code.
          await applyRememberedDevice(
            transaction,
            request,
            session.secrets.sessionTokenDigest,
          );
          const memberships = await findMemberships(
            transaction,
            record.userAccountId,
          );
          return { memberships, record, session };
        },
      );

      if (authentication === undefined) {
        throw new ApiError(401, 'Email or password is incorrect');
      }

      setAuthenticationCookies(
        reply,
        options.environment,
        authentication.session,
      );
      await reply.header('cache-control', 'no-store').send({
        companies: serializeMemberships(authentication.memberships),
        csrfToken: authentication.session.secrets.csrfToken,
        mfa: await mfaOf(authentication.session.secrets.sessionTokenDigest),
        user: {
          displayName: authentication.record.displayName,
          email: authentication.record.email,
          id: authentication.record.userAccountId,
        },
      });
    },
  );

  app.get('/auth/session', async (request, reply) => {
    const token = request.cookies[sessionCookieName];
    const csrfToken = request.cookies[csrfCookieName];
    const authenticated = await resolveSession(
      options.database,
      options.environment,
      token,
    );

    if (
      authenticated === undefined ||
      csrfToken === undefined ||
      !securityTokenMatchesDigest(
        csrfToken,
        parseSecurityTokenDigest(authenticated.session.csrfTokenDigest),
      )
    ) {
      // Clear only what this request sent. With nothing sent, an answer that
      // arrives after someone signs in (another tab, say) would sign them out.
      if (token !== undefined || csrfToken !== undefined)
        clearAuthenticationCookies(reply, options.environment);
      throw new ApiError(401, 'Authentication is required');
    }

    await reply.header('cache-control', 'no-store').send({
      companies: serializeMemberships(authenticated.memberships),
      csrfToken,
      mfa: await mfaOf(digestSecurityToken(parseOpaqueSecurityToken(token!))),
      user: {
        displayName: authenticated.session.displayName,
        email: authenticated.session.email,
        id: authenticated.session.userAccountId,
      },
    });
  });

  app.patch(
    '/auth/profile',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parseBody(
        z.object({ displayName: z.string().max(240) }).strict(),
        request.body,
      );
      const token = request.cookies[sessionCookieName];
      const csrfCookie = request.cookies[csrfCookieName];
      const csrfHeader = readSingleHeader(request.headers['x-csrf-token']);
      const authenticated = await resolveSession(
        options.database,
        options.environment,
        token,
      );

      if (
        authenticated === undefined ||
        csrfCookie === undefined ||
        csrfHeader === undefined ||
        csrfCookie !== csrfHeader ||
        !securityTokenMatchesDigest(
          csrfHeader,
          parseSecurityTokenDigest(authenticated.session.csrfTokenDigest),
        )
      ) {
        throw new ApiError(403, 'CSRF validation failed');
      }

      const user = createUserAccount({
        displayName: body.displayName,
        email: authenticated.session.email,
        id: authenticated.session.userAccountId,
      });
      const updated = await options.database.withSystemTransaction(
        async (transaction) =>
          (
            await transaction.query<{
              displayName: string;
              email: string;
              id: string;
            }>(
              `SELECT
                 user_account_id AS id,
                 email,
                 display_name AS "displayName"
               FROM app.update_authenticated_profile($1, $2, $3, $4)`,
              [
                digestSecurityToken(parseOpaqueSecurityToken(token!)),
                user.displayName,
                randomUUID(),
                request.id,
              ],
            )
          ).rows[0],
      );

      if (updated === undefined)
        throw new ApiError(401, 'Authentication is required');

      return reply.header('cache-control', 'no-store').send({
        companies: serializeMemberships(authenticated.memberships),
        csrfToken: csrfCookie,
        mfa: await mfaOf(digestSecurityToken(parseOpaqueSecurityToken(token!))),
        user: updated,
      });
    },
  );

  app.post(
    '/auth/invitation',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const { token } = parseBody(
        z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
        request.body,
      );
      const invitation = await options.database.withSystemTransaction(
        async (tx) =>
          (
            await tx.query<{
              companyId: string;
              companyName: string;
              email: string;
              role: string;
            }>(
              'SELECT company_id AS "companyId",company_name AS "companyName",email,role_code AS role FROM app.inspect_company_invitation($1)',
              [digestSecurityToken(parseOpaqueSecurityToken(token))],
            )
          ).rows[0],
      );
      if (!invitation) throw new ApiError(404, invalidInvitationMessage);
      return reply.header('cache-control', 'no-store').send(invitation);
    },
  );
  app.post(
    '/auth/join-company',
    { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = parseBody(
        z
          .object({
            token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
            displayName: z.string().min(1).max(120),
            password: z.string().min(1).max(256),
            employeeNumber: z.string().max(64).optional(),
          })
          .strict(),
        request.body,
      );
      const digest = digestSecurityToken(parseOpaqueSecurityToken(body.token));
      // An employee invitation also needs the employee number the employer
      // assigned. The check commits on its own so that wrong guesses count
      // towards the invitation's limit of five.
      const numberAccepted = await options.database.withSystemTransaction(
        async (tx) =>
          (
            await tx.query<{ accepted: boolean }>(
              'SELECT app.check_invitation_employee_number($1,$2,$3,$4) AS accepted',
              [digest, body.employeeNumber ?? null, randomUUID(), request.id],
            )
          ).rows[0]?.accepted === true,
      );
      if (!numberAccepted) throw new ApiError(404, invalidInvitationMessage);
      let authenticated;
      try {
        authenticated = await options.database.withSystemTransaction(
          async (tx) => {
            const invitation = (
              await tx.query<{ email: string; companyId: string }>(
                'SELECT email, company_id AS "companyId" FROM app.inspect_company_invitation($1)',
                [digest],
              )
            ).rows[0];
            if (!invitation) throw new ApiError(404, invalidInvitationMessage);
            const existing = await findAuthenticationRecord(
              tx,
              invitation.email,
            );
            if (existing) {
              const matches = await verifyPassword(
                parsePasswordHash(existing.passwordHash),
                body.password,
              );
              const locked =
                existing.lockedUntil !== null &&
                existing.lockedUntil.getTime() > Date.now();
              if (!matches || locked || existing.accountStatus !== 'active') {
                if (!matches && !locked)
                  await tx.query(
                    'SELECT app.record_authentication_failure($1)',
                    [existing.userAccountId],
                  );
                await appendDeniedLoginAudit(
                  tx,
                  existing.userAccountId,
                  request.id,
                );
                return undefined;
              }
              await tx.query('SELECT app.record_authentication_success($1)', [
                existing.userAccountId,
              ]);
            }
            const user = createUserAccount({
              id: existing?.userAccountId ?? randomUUID(),
              email: invitation.email,
              displayName: existing?.displayName ?? body.displayName,
            });
            const passwordHash = existing
              ? null
              : await hashPassword(
                  await validateNewPassword(body.password, passwordBlocklist),
                );
            const session = createNewSession(options.environment);
            if (existing)
              await persistSession(tx, user.id, session, request.id);
            await tx.query(
              'SELECT app.accept_company_invitation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
              [
                digest,
                user.id,
                user.displayName,
                passwordHash,
                existing ? session.secrets.sessionTokenDigest : null,
                randomUUID(),
                randomUUID(),
                randomUUID(),
                request.id,
                body.employeeNumber ?? null,
              ],
            );
            if (!existing)
              await persistSession(tx, user.id, session, request.id);
            return {
              user,
              session,
              memberships: (await findMemberships(tx, user.id)).toSorted(
                (a, b) =>
                  Number(b.companyId === invitation.companyId) -
                  Number(a.companyId === invitation.companyId),
              ),
            };
          },
        );
      } catch (error) {
        if (isPostgresError(error, '23505'))
          throw new ApiError(
            409,
            'This account already belongs to the company or changed during acceptance. Ask the owner to review Team access.',
          );
        if (isPostgresError(error, '22023'))
          throw new ApiError(
            409,
            'Invitation changed or can no longer be accepted. Ask the owner for a new invitation.',
          );
        throw error;
      }
      if (!authenticated)
        throw new ApiError(
          401,
          'The account credentials could not be verified. If you already have an account, use its existing password.',
        );
      setAuthenticationCookies(
        reply,
        options.environment,
        authenticated.session,
      );
      return reply
        .header('cache-control', 'no-store')
        .status(201)
        .send({
          companies: serializeMemberships(authenticated.memberships),
          csrfToken: authenticated.session.secrets.csrfToken,
          mfa: await mfaOf(authenticated.session.secrets.sessionTokenDigest),
          user: {
            id: authenticated.user.id,
            displayName: authenticated.user.displayName,
            email: authenticated.user.email,
          },
        });
    },
  );

  app.post('/auth/logout', async (request, reply) => {
    const token = request.cookies[sessionCookieName];
    const csrfCookie = request.cookies[csrfCookieName];
    const csrfHeader = readSingleHeader(request.headers['x-csrf-token']);
    const authenticated = await resolveSession(
      options.database,
      options.environment,
      token,
    );

    if (
      authenticated === undefined ||
      csrfCookie === undefined ||
      csrfHeader === undefined ||
      csrfCookie !== csrfHeader ||
      !securityTokenMatchesDigest(
        csrfHeader,
        parseSecurityTokenDigest(authenticated.session.csrfTokenDigest),
      )
    ) {
      throw new ApiError(403, 'CSRF validation failed');
    }

    const tokenDigest = digestSecurityToken(parseOpaqueSecurityToken(token!));
    await options.database.withSystemTransaction(async (transaction) => {
      await transaction.query(
        'SELECT app.revoke_authenticated_session($1, $2, $3, $4)',
        [tokenDigest, randomUUID(), request.id, null],
      );
    });
    clearAuthenticationCookies(reply, options.environment);
    await reply.status(204).header('cache-control', 'no-store').send();
  });
};

function parseBody<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(400, 'Request body is invalid');
  }
  return parsed.data;
}

function createNewSession(environment: Environment) {
  const now = Date.now();
  return {
    absoluteExpiresAt: new Date(
      now + environment.SESSION_ABSOLUTE_TTL_SECONDS * 1_000,
    ),
    idleExpiresAt: new Date(now + environment.SESSION_IDLE_TTL_SECONDS * 1_000),
    id: randomUUID(),
    secrets: createSessionSecrets(),
  };
}

async function persistSession(
  transaction: TenantTransaction,
  userAccountId: string,
  session: ReturnType<typeof createNewSession>,
  requestId: string,
): Promise<void> {
  await transaction.query(
    `SELECT app.create_authenticated_session(
       $1, $2, $3, $4, $5, $6, $7, $8, $9
     )`,
    [
      session.id,
      userAccountId,
      session.secrets.sessionTokenDigest,
      session.secrets.csrfTokenDigest,
      session.idleExpiresAt,
      session.absoluteExpiresAt,
      randomUUID(),
      requestId,
      null,
    ],
  );
}

export async function findAuthenticationRecord(
  transaction: TenantTransaction,
  email: string,
): Promise<AuthenticationRecord | undefined> {
  const result = await transaction.query<AuthenticationRecord>(
    `
    SELECT
      user_account_id AS "userAccountId",
      account_status AS "accountStatus",
      email,
      display_name AS "displayName",
      password_hash AS "passwordHash",
      failed_attempts AS "failedAttempts",
      locked_until AS "lockedUntil"
    FROM app.find_authentication_record($1)
  `,
    [email],
  );
  return result.rows[0];
}

async function appendDeniedLoginAudit(
  transaction: TenantTransaction,
  userAccountId: string | undefined,
  requestId: string,
): Promise<void> {
  await transaction.query(
    `SELECT app.append_audit_event(
       $1, NULL, $2, 'authentication.login', 'denied',
       NULL, NULL, $3, NULL, '{}'::jsonb
     )`,
    [randomUUID(), userAccountId ?? null, requestId],
  );
}

async function findMemberships(
  transaction: TenantTransaction,
  userAccountId: string,
): Promise<readonly MembershipRecord[]> {
  const result = await transaction.query<MembershipRecord>(
    `
    SELECT
      company_id AS "companyId",
      company_code AS "companyCode",
      company_name AS "companyName",
      membership_id AS "membershipId"
    FROM app.authentication_memberships($1)
  `,
    [userAccountId],
  );
  return result.rows;
}

export async function resolveSession(
  database: Database,
  environment: Environment,
  token: string | undefined,
): Promise<
  | { memberships: readonly MembershipRecord[]; session: SessionRecord }
  | undefined
> {
  if (token === undefined) {
    return undefined;
  }

  let tokenDigest: string;
  try {
    tokenDigest = digestSecurityToken(parseOpaqueSecurityToken(token));
  } catch {
    return undefined;
  }

  return database.withSystemTransaction(async (transaction) => {
    const result = await transaction.query<SessionRecord>(
      `
      SELECT
        session_id AS "sessionId",
        user_account_id AS "userAccountId",
        email,
        display_name AS "displayName",
        csrf_token_digest AS "csrfTokenDigest",
        idle_expires_at AS "idleExpiresAt",
        absolute_expires_at AS "absoluteExpiresAt"
      FROM app.resolve_authenticated_session($1, $2)
    `,
      [tokenDigest, environment.SESSION_IDLE_TTL_SECONDS],
    );
    const session = result.rows[0];
    if (session === undefined) {
      return undefined;
    }
    return {
      memberships: await findMemberships(transaction, session.userAccountId),
      session,
    };
  });
}

function setAuthenticationCookies(
  reply: FastifyReply,
  environment: Environment,
  session: ReturnType<typeof createNewSession>,
): void {
  const common = {
    maxAge: environment.SESSION_ABSOLUTE_TTL_SECONDS,
    path: '/api',
    sameSite: 'strict' as const,
    secure: environment.SESSION_COOKIE_SECURE,
  };
  reply.setCookie(sessionCookieName, session.secrets.sessionToken, {
    ...common,
    httpOnly: true,
  });
  reply.setCookie(csrfCookieName, session.secrets.csrfToken, {
    ...common,
    httpOnly: false,
  });
}

export function clearAuthenticationCookies(
  reply: FastifyReply,
  environment: Environment,
): void {
  const options = {
    path: '/api',
    sameSite: 'strict' as const,
    secure: environment.SESSION_COOKIE_SECURE,
  };
  reply.clearCookie(sessionCookieName, options);
  reply.clearCookie(csrfCookieName, options);
}

function serializeMemberships(memberships: readonly MembershipRecord[]) {
  return memberships.map((membership) => ({
    code: membership.companyCode,
    id: membership.companyId,
    membershipId: membership.membershipId,
    name: membership.companyName,
  }));
}

export function readSingleHeader(value: string | string[] | undefined) {
  return typeof value === 'string' ? value : undefined;
}

function isPostgresError(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}
