import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { skippedDatabaseUrl } from './helpers/skipped-database.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';
import { processEmailOutbox } from '../src/modules/notifications/outbox.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

describe.runIf(url && migrationUrl)('account security', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  const environment = loadEnvironment({
    DATABASE_URL: url ?? skippedDatabaseUrl,
    NODE_ENV: 'test',
    WEB_ORIGIN: 'https://payroll.example.com',
  });
  const database = createPostgresDatabase(environment);
  const keyring = createDataKeyring(
    `test:${randomBytes(32).toString('base64')}`,
  );
  const sender = createMemoryEmailSender();
  const marker = `account-${randomUUID().slice(0, 8)}`;
  const email = `${marker}@example.com`;
  let password = 'Correct horse battery staple 2026!';
  let first: Session;
  let ip = 0;
  const nextIp = () => `198.51.100.${(ip += 1)}`;

  const sessionOf = (response: {
    cookies: { name: string; value: string }[];
    json: () => { csrfToken: string };
  }): Session => ({
    cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    csrf: response.json().csrfToken,
  });
  const headersOf = (session: Session) => ({
    cookie: session.cookie,
    'x-csrf-token': session.csrf,
  });
  const login = (secret: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: nextIp(),
      payload: { email, password: secret },
    });
  const requestReset = (address: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/password-reset',
      remoteAddress: nextIp(),
      payload: { email: address },
    });
  const resetLinks = async () => {
    await processEmailOutbox({ database, sender, keyring, environment }, 50);
    return sender.sent
      .filter((message) => message.to === email)
      .map((message) => /#reset=([A-Za-z0-9_-]{43})/.exec(message.text)?.[1])
      .filter((token): token is string => token !== undefined);
  };

  beforeAll(async () => {
    app = await buildApp({
      environment,
      database,
      keyring,
      emailSender: sender,
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: nextIp(),
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Account Fixture',
        displayName: 'Fixture Owner',
        email,
        password,
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    first = sessionOf(registration);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
  });

  it('lists the person’s sessions and signs out the others', async () => {
    const secondLogin = await login(password);
    expect(secondLogin.statusCode).toBe(200);
    const second = sessionOf(secondLogin);

    const list = await app.inject({
      method: 'GET',
      url: '/api/auth/sessions',
      headers: { cookie: first.cookie },
    });
    expect(list.statusCode).toBe(200);
    const sessions = list.json<{ sessions: { current: boolean }[] }>().sessions;
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((session) => session.current)).toHaveLength(1);

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/auth/sessions/revoke-others',
      headers: { cookie: first.cookie },
    });
    expect(noCsrf.statusCode).toBe(403);
    const revoked = await app.inject({
      method: 'POST',
      url: '/api/auth/sessions/revoke-others',
      headers: headersOf(first),
    });
    expect(revoked.json()).toEqual({ otherSessionsSignedOut: 1 });
    const stale = await app.inject({
      method: 'GET',
      url: '/api/auth/session',
      headers: { cookie: second.cookie },
    });
    expect(stale.statusCode).toBe(401);
  });

  it('changes the password only with the current one, signing out others', async () => {
    const other = sessionOf(await login(password));
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: headersOf(first),
      payload: { currentPassword: 'not it at all 2026!!', newPassword: 'x' },
    });
    expect(wrong.statusCode).toBe(400);
    const next = 'Another long fixture passphrase 2026';
    const changed = await app.inject({
      method: 'POST',
      url: '/api/auth/password',
      headers: headersOf(first),
      payload: { currentPassword: password, newPassword: next },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toEqual({ otherSessionsSignedOut: 1 });
    password = next;
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/auth/session',
          headers: { cookie: other.cookie },
        })
      ).statusCode,
    ).toBe(401);
    expect((await login(password)).statusCode).toBe(200);
    await processEmailOutbox({ database, sender, keyring, environment }, 50);
    expect(
      sender.sent.some(
        (message) =>
          message.to === email && message.subject.includes('was changed'),
      ),
    ).toBe(true);
  });

  it('answers reset requests the same way for unknown accounts', async () => {
    const unknown = await requestReset(`${marker}-nobody@example.com`);
    const known = await requestReset(email);
    expect(unknown.statusCode).toBe(202);
    expect(known.statusCode).toBe(202);
    expect(unknown.body).toBe(known.body);
    const queued = await migrator.query<{ params: object; secret: string }>(
      "SELECT params, secret_ciphertext AS secret FROM app.email_outbox WHERE to_address = $1 AND template = 'password-reset'",
      [email],
    );
    expect(queued.rows).toHaveLength(1);
    expect(queued.rows[0]!.params).toEqual({});
    const [token] = await resetLinks();
    expect(token).toBeDefined();
    expect(queued.rows[0]!.secret).not.toContain(token!);
    const stored = await migrator.query(
      'SELECT 1 FROM app.password_reset_requests WHERE token_digest = $1',
      [token],
    );
    expect(stored.rows).toHaveLength(0);
  });

  it('resets once with a strong password, then signs everyone out', async () => {
    const token = (await resetLinks()).at(-1)!;
    const weak = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/complete',
      remoteAddress: nextIp(),
      payload: { token, password: 'short' },
    });
    expect(weak.statusCode).toBe(400);
    const next = 'A third fixture passphrase for reset 2026';
    const reset = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/complete',
      remoteAddress: nextIp(),
      payload: { token, password: next },
    });
    expect(reset.statusCode, reset.body).toBe(204);
    const reused = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/complete',
      remoteAddress: nextIp(),
      payload: { token, password: `${next} again` },
    });
    expect(reused.statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/auth/session',
          headers: { cookie: first.cookie },
        })
      ).statusCode,
    ).toBe(401);
    expect((await login(password)).statusCode).toBe(401);
    password = next;
    expect((await login(password)).statusCode).toBe(200);
  });

  it('expires links after 30 minutes and throttles repeated requests', async () => {
    await migrator.query(
      'DELETE FROM app.password_reset_requests WHERE user_account_id = (SELECT id FROM app.user_accounts WHERE email = $1)',
      [email],
    );
    await requestReset(email);
    const token = (await resetLinks()).at(-1)!;
    await migrator.query(
      `UPDATE app.password_reset_requests
       SET created_at = created_at - interval '31 minutes',
           expires_at = expires_at - interval '31 minutes'
       WHERE user_account_id = (SELECT id FROM app.user_accounts WHERE email = $1)`,
      [email],
    );
    const expired = await app.inject({
      method: 'POST',
      url: '/api/auth/password-reset/complete',
      remoteAddress: nextIp(),
      payload: { token, password: 'Yet another fixture passphrase 2026' },
    });
    expect(expired.statusCode).toBe(400);

    for (let request = 0; request < 4; request += 1)
      expect((await requestReset(email)).statusCode).toBe(202);
    const recent = await migrator.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM app.password_reset_requests
       WHERE user_account_id = (SELECT id FROM app.user_accounts WHERE email = $1)
         AND created_at > statement_timestamp() - interval '15 minutes'`,
      [email],
    );
    expect(recent.rows[0]!.count).toBe(3);
  });
});
