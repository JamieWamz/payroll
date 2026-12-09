import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

// ADR 0030. Fictional account.
describe.runIf(url && migrationUrl)('operator two-step reset', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let runtime: Pool;
  let companyId: string;
  let cookie: string;
  let userId: string;
  const marker = `reset-${randomUUID().slice(0, 8)}`;
  const email = `${marker}@example.com`;

  beforeAll(async () => {
    const environment = loadEnvironment({
      DATABASE_URL: url,
      NODE_ENV: 'test',
    });
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    runtime = new Pool({ connectionString: url, max: 1 });
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.247',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Reset Fixture Farm',
        displayName: 'Fixture Owner',
        email,
        password: 'Correct horse battery staple 2026!',
      }),
    });
    expect(registered.statusCode, registered.body).toBe(201);
    companyId = registered.json<{ companies: { id: string }[] }>().companies[0]!
      .id;
    cookie = registered.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    userId = (
      await migrator.query<{ id: string }>(
        'SELECT id FROM app.user_accounts WHERE email = $1',
        [email],
      )
    ).rows[0]!.id;
    await migrator.query(
      `INSERT INTO app.mfa_totp_credentials (user_account_id, secret_ciphertext, confirmed_at)
       VALUES ($1, 'fixture.not-a-real-secret-value', statement_timestamp())`,
      [userId],
    );
    await migrator.query(
      `INSERT INTO app.mfa_recovery_codes (id, user_account_id, code_digest)
       VALUES ($1, $2, repeat('a', 64)), ($3, $2, repeat('b', 64))`,
      [randomUUID(), userId, randomUUID()],
    );
  }, 120_000);

  afterAll(async () => {
    await runtime?.end();
    await migrator?.end();
    await app?.close();
  });

  it('is not available to the application role', async () => {
    await expect(
      runtime.query('SELECT app.operator_reset_two_step($1, $2)', [
        email,
        'CASE-1',
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('needs a case reference and reports unknown addresses', async () => {
    await expect(
      migrator.query('SELECT app.operator_reset_two_step($1, $2)', [
        email,
        'x',
      ]),
    ).rejects.toMatchObject({ code: '22023' });
    const unknown = await migrator.query<{ result: { ok: boolean } }>(
      'SELECT app.operator_reset_two_step($1, $2) AS result',
      [`${marker}-nobody@example.com`, 'CASE-2'],
    );
    expect(unknown.rows[0]!.result).toEqual({ ok: false, reason: 'not-found' });
  });

  it('removes the credential, uses up recovery codes, signs out everywhere and records it', async () => {
    const before = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/me`,
      headers: { cookie },
    });
    expect(before.statusCode).not.toBe(401);
    const result = (
      await migrator.query<{ result: Record<string, unknown> }>(
        'SELECT app.operator_reset_two_step($1, $2) AS result',
        [email.toUpperCase(), 'CASE-2026-0042'],
      )
    ).rows[0]!.result;
    expect(result).toMatchObject({ ok: true, companies: 1 });
    expect(Number(result['sessionsRevoked'])).toBeGreaterThan(0);
    expect(
      (
        await migrator.query(
          'SELECT 1 FROM app.mfa_totp_credentials WHERE user_account_id = $1',
          [userId],
        )
      ).rowCount,
    ).toBe(0);
    expect(
      (
        await migrator.query(
          'SELECT 1 FROM app.mfa_recovery_codes WHERE user_account_id = $1 AND used_at IS NULL',
          [userId],
        )
      ).rowCount,
    ).toBe(0);
    const after = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/me`,
      headers: { cookie },
    });
    expect(after.statusCode).toBe(401);
    const audit = await migrator.query<{ metadata: unknown; request: string }>(
      `SELECT metadata, request_id AS request FROM app.audit_events
       WHERE company_id = $1 AND event_type = 'identity.two-step-reset-by-operator'`,
      [companyId],
    );
    expect(audit.rows).toEqual([
      {
        metadata: { case_reference: 'CASE-2026-0042' },
        request: 'operator:CASE-2026-0042',
      },
    ]);
    const mail = await migrator.query(
      `SELECT 1 FROM app.email_outbox WHERE to_address = $1 AND template = 'two-step-reset'`,
      [email],
    );
    expect(mail.rowCount).toBe(1);
  });
});
