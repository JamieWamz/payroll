import rateLimit from '@fastify/rate-limit';
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import { documentBrand } from '../config/brand.js';
import type { Environment } from '../config/environment.js';
import type { Database } from '../infrastructure/database.js';
import {
  createRecoveryCodes,
  createTotpSecret,
  digestRecoveryCode,
  groupSecret,
  matchTotp,
  otpauthUri,
} from '../modules/identity-access/security/totp.js';
import { enqueueEmail } from '../modules/notifications/outbox.js';
import type { DataKeyring } from '../shared/security/data-encryption.js';
import { authenticateSessionRequest } from './account-security.js';
import { ApiError } from './api-error.js';
import { mfaStatusFor } from './mfa-status.js';
import {
  clearRememberedDeviceCookie,
  presentedDeviceDigest,
  rememberDevice,
} from './remembered-device.js';

const secretPurpose = 'totp-secret';
const codeSchema = z
  .object({ code: z.string().max(32), remember: z.boolean().optional() })
  .strict();
const limited = { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } };

function parseBody<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, 'Request body is invalid');
  return parsed.data;
}

/**
 * ADR 0017 two-step sign-in with an authenticator app (TOTP), plus single-use
 * recovery codes. Codes never leave this process; only the encrypted secret
 * and recovery-code digests are stored.
 */
export const mfaRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
}> = async (app, options) => {
  await app.register(rateLimit, { global: false });
  const session = (
    request: Parameters<typeof authenticateSessionRequest>[2],
    write: boolean,
  ) =>
    authenticateSessionRequest(
      options.database,
      options.environment,
      request,
      write,
    );

  async function loadSecret(tokenDigest: string) {
    return options.database.withSystemTransaction(async (tx) => {
      const row = (
        await tx.query<{
          secret_ciphertext: string;
          confirmed: boolean;
          last_used_step: string | null;
        }>(
          'SELECT secret_ciphertext, confirmed, last_used_step FROM app.mfa_secret($1)',
          [tokenDigest],
        )
      ).rows[0];
      const status = await mfaStatusFor(tx, options.environment, tokenDigest);
      const locked = (
        await tx.query<{ locked: boolean }>(
          'SELECT locked FROM app.mfa_status($1)',
          [tokenDigest],
        )
      ).rows[0]?.locked;
      return { row, status, locked: locked === true };
    });
  }

  async function failed(tokenDigest: string, requestId: string) {
    await options.database.withSystemTransaction((tx) =>
      tx.query('SELECT app.record_mfa_failure($1, $2, $3)', [
        tokenDigest,
        randomUUID(),
        requestId,
      ]),
    );
    return new ApiError(400, 'That code isn’t right. Try the newest code.');
  }

  app.get('/auth/mfa', async (request, reply) => {
    const authenticated = await session(request, false);
    const status = await options.database.withSystemTransaction((tx) =>
      mfaStatusFor(tx, options.environment, authenticated.tokenDigest),
    );
    return reply.header('cache-control', 'no-store').send(status);
  });

  app.post('/auth/mfa/enrol', limited, async (request, reply) => {
    const authenticated = await session(request, true);
    const secret = createTotpSecret();
    try {
      await options.database.withSystemTransaction((tx) =>
        tx.query('SELECT app.begin_mfa_enrolment($1, $2)', [
          authenticated.tokenDigest,
          options.keyring.encrypt(secret, secretPurpose),
        ]),
      );
    } catch (error) {
      if ((error as { code?: unknown }).code === '22023')
        throw new ApiError(409, 'Two-step sign-in is already on.');
      throw error;
    }
    return reply.header('cache-control', 'no-store').send({
      setupKey: groupSecret(secret),
      otpauthUri: otpauthUri(
        secret,
        authenticated.session.email,
        documentBrand.productName,
      ),
    });
  });

  app.post('/auth/mfa/enrol/confirm', limited, async (request, reply) => {
    const { code, remember } = parseBody(codeSchema, request.body);
    const authenticated = await session(request, true);
    const { row, locked } = await loadSecret(authenticated.tokenDigest);
    if (locked)
      throw new ApiError(
        429,
        'Too many attempts. Wait 15 minutes, then try again.',
      );
    if (!row || row.confirmed)
      throw new ApiError(409, 'Start setting up two-step sign-in first.');
    const step = matchTotp(
      options.keyring.decrypt(row.secret_ciphertext, secretPurpose),
      code,
      Date.now(),
      row.last_used_step === null ? null : Number(row.last_used_step),
    );
    if (step === null)
      throw await failed(authenticated.tokenDigest, request.id);
    const recoveryCodes = createRecoveryCodes();
    const accepted = await options.database.withSystemTransaction(
      async (tx) => {
        const ok = (
          await tx.query<{ ok: boolean }>(
            'SELECT app.accept_mfa_step($1, $2, $3, $4, $5) AS ok',
            [
              authenticated.tokenDigest,
              step,
              recoveryCodes.map(digestRecoveryCode),
              randomUUID(),
              request.id,
            ],
          )
        ).rows[0]!.ok;
        if (ok) {
          await enqueueEmail(tx, options.keyring, {
            companyId: null,
            to: authenticated.session.email,
            template: 'mfa-enabled',
          });
          if (remember)
            await rememberDevice(
              tx,
              reply,
              options.environment,
              request,
              authenticated.tokenDigest,
            );
        }
        return ok;
      },
    );
    if (!accepted) throw await failed(authenticated.tokenDigest, request.id);
    return reply.header('cache-control', 'no-store').send({ recoveryCodes });
  });

  app.post('/auth/mfa/verify', limited, async (request, reply) => {
    const { code, remember } = parseBody(codeSchema, request.body);
    const authenticated = await session(request, true);
    const { row, locked } = await loadSecret(authenticated.tokenDigest);
    if (locked)
      throw new ApiError(
        429,
        'Too many attempts. Wait 15 minutes, then try again.',
      );
    if (!row?.confirmed)
      throw new ApiError(409, 'Two-step sign-in isn’t set up yet.');
    const step = matchTotp(
      options.keyring.decrypt(row.secret_ciphertext, secretPurpose),
      code,
      Date.now(),
      row.last_used_step === null ? null : Number(row.last_used_step),
    );
    const accepted =
      step !== null &&
      (await options.database.withSystemTransaction(async (tx) => {
        const ok = (
          await tx.query<{ ok: boolean }>(
            'SELECT app.accept_mfa_step($1, $2, $3, $4, $5) AS ok',
            [authenticated.tokenDigest, step, [], randomUUID(), request.id],
          )
        ).rows[0]!.ok;
        if (ok && remember)
          await rememberDevice(
            tx,
            reply,
            options.environment,
            request,
            authenticated.tokenDigest,
          );
        return ok;
      }));
    if (!accepted) throw await failed(authenticated.tokenDigest, request.id);
    return reply.status(204).header('cache-control', 'no-store').send();
  });

  app.post('/auth/mfa/recovery', limited, async (request, reply) => {
    const { code, remember } = parseBody(codeSchema, request.body);
    const authenticated = await session(request, true);
    const { locked } = await loadSecret(authenticated.tokenDigest);
    if (locked)
      throw new ApiError(
        429,
        'Too many attempts. Wait 15 minutes, then try again.',
      );
    const remaining = await options.database.withSystemTransaction(
      async (tx) => {
        const left = (
          await tx.query<{ remaining: number | null }>(
            'SELECT app.use_mfa_recovery_code($1, $2, $3, $4) AS remaining',
            [
              authenticated.tokenDigest,
              digestRecoveryCode(code),
              randomUUID(),
              request.id,
            ],
          )
        ).rows[0]!.remaining;
        if (left !== null) {
          await enqueueEmail(tx, options.keyring, {
            companyId: null,
            to: authenticated.session.email,
            template: 'recovery-code-used',
            params: { remaining: String(left) },
          });
          if (remember)
            await rememberDevice(
              tx,
              reply,
              options.environment,
              request,
              authenticated.tokenDigest,
            );
        }
        return left;
      },
    );
    if (remaining === null)
      throw await failed(authenticated.tokenDigest, request.id);
    return reply
      .header('cache-control', 'no-store')
      .send({ recoveryCodesLeft: remaining });
  });

  app.post('/auth/mfa/recovery-codes', limited, async (request, reply) => {
    const authenticated = await session(request, true);
    const recoveryCodes = createRecoveryCodes();
    try {
      await options.database.withSystemTransaction((tx) =>
        tx.query('SELECT app.replace_mfa_recovery_codes($1, $2, $3, $4)', [
          authenticated.tokenDigest,
          recoveryCodes.map(digestRecoveryCode),
          randomUUID(),
          request.id,
        ]),
      );
    } catch (error) {
      if ((error as { code?: unknown }).code === '42501')
        throw new ApiError(
          403,
          'Sign in with your authenticator app before making new codes.',
        );
      throw error;
    }
    return reply.header('cache-control', 'no-store').send({ recoveryCodes });
  });

  app.get('/auth/mfa/remembered-devices', async (request, reply) => {
    const authenticated = await session(request, false);
    const rows = await options.database.withSystemTransaction(
      async (tx) =>
        (
          await tx.query<{
            id: string;
            label: string;
            created_at: Date;
            last_used_at: Date | null;
            expires_at: Date;
            current: boolean;
          }>(
            'SELECT id, label, created_at, last_used_at, expires_at, current FROM app.list_remembered_mfa_devices($1, $2)',
            [authenticated.tokenDigest, presentedDeviceDigest(request) ?? ''],
          )
        ).rows,
    );
    return reply.header('cache-control', 'no-store').send({
      devices: rows.map((row) => ({
        id: row.id,
        label: row.label,
        rememberedAt: row.created_at.toISOString(),
        lastUsedAt: row.last_used_at?.toISOString() ?? null,
        expiresAt: row.expires_at.toISOString(),
        current: row.current,
      })),
    });
  });

  app.post(
    '/auth/mfa/remembered-devices/forget',
    limited,
    async (request, reply) => {
      const authenticated = await session(request, true);
      const forgotten = await options.database.withSystemTransaction(
        async (tx) =>
          (
            await tx.query<{ forgotten: number }>(
              'SELECT app.forget_remembered_mfa_devices($1, $2, $3) AS forgotten',
              [authenticated.tokenDigest, randomUUID(), request.id],
            )
          ).rows[0]!.forgotten,
      );
      clearRememberedDeviceCookie(reply, options.environment);
      return reply.header('cache-control', 'no-store').send({ forgotten });
    },
  );
};
