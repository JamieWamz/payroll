import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { permissions } from '../src/modules/identity-access/domain/rbac.js';
import {
  registrationRefusedMessage,
  selfSignupClosedMessage,
} from '../src/routes/authentication.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testDatabaseMigrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const fixtureEmail = 'owner.auth-route@example.com';
const fixtureCompanyCode = 'auth-route-company';
const selfServiceEmail = 'self-service.auth-route@example.com';
const selfServiceCompanyCode = 'self-service-auth-route-company';
const validPassword = 'Correct horse battery staple 2026!';

describe.runIf(
  testDatabaseUrl !== undefined && testDatabaseMigrationUrl !== undefined,
)('authentication HTTP workflow', () => {
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let migrationPool: Pool | undefined;

  beforeAll(async () => {
    if (
      testDatabaseUrl === undefined ||
      testDatabaseMigrationUrl === undefined
    ) {
      throw new Error('Test database URLs are required');
    }
    migrationPool = new Pool({
      application_name: 'zampayroll-auth-routes-ddl',
      connectionString: testDatabaseMigrationUrl,
      connectionTimeoutMillis: 5_000,
      max: 1,
      statement_timeout: 10_000,
    });
    await cleanFixture(migrationPool);
    const environment = loadEnvironment({
      DATABASE_URL: testDatabaseUrl,
      NODE_ENV: 'test',
      SESSION_ABSOLUTE_TTL_SECONDS: '3600',
      SESSION_COOKIE_SECURE: 'false',
      SESSION_IDLE_TTL_SECONDS: '600',
    });
    app = await buildApp({
      database: createPostgresDatabase(environment),
      environment,
    });
  });

  afterAll(async () => {
    await app?.close();
    if (migrationPool !== undefined) {
      await cleanFixture(migrationPool);
      await migrationPool.end();
    }
  });

  it('rejects a blocked password without creating an account', async () => {
    const response = await requireApp().inject({
      method: 'POST',
      payload: await registrationPayload('passwordpassword'),
      url: '/api/auth/register',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'DomainError' });
  });

  it('refuses short passwords that are predictable or not complex, and says why', async () => {
    for (const [password, message] of [
      ['Password1!', /too easy to guess/],
      ['lusaka77', /At least 8 characters|Use at least 8 characters/],
    ] as const) {
      const response = await requireApp().inject({
        method: 'POST',
        payload: await registrationPayload(password),
        remoteAddress: '192.0.2.22',
        url: '/api/auth/register',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<{ message: string }>().message).toMatch(message);
    }
  });

  it('lets a customer create their first workspace without an invitation', async () => {
    const registration = await requireApp().inject({
      method: 'POST',
      payload: {
        companyCode: selfServiceCompanyCode,
        companyName: 'Self Service Route Company',
        displayName: 'Self Service Owner',
        email: selfServiceEmail,
        // ADR 0007 amendment: 8 complex characters are enough.
        password: 'Kafue7#Rv',
      },
      remoteAddress: '192.0.2.21',
      url: '/api/auth/register',
    });

    expect(registration.statusCode, registration.body).toBe(201);
    expect(registration.json()).toMatchObject({
      companies: [{ code: selfServiceCompanyCode }],
      user: { email: selfServiceEmail },
    });
  });

  it('does not say whether an email already has an account', async () => {
    const again = await requireApp().inject({
      method: 'POST',
      payload: {
        companyCode: `${selfServiceCompanyCode}-again`,
        companyName: 'Self Service Route Company Again',
        displayName: 'Someone Else',
        email: selfServiceEmail,
        password: 'Kafue7#Rv',
      },
      remoteAddress: '192.0.2.22',
      url: '/api/auth/register',
    });
    expect(again.statusCode).toBe(409);
    expect(again.json<{ message: string }>().message).toBe(
      registrationRefusedMessage,
    );
    expect(again.body).not.toMatch(/already exists|already has an account/i);
  });

  it('gives the same answer for a taken company code, with or without an account', async () => {
    const answers = [];
    for (const [email, remoteAddress] of [
      [selfServiceEmail, '192.0.2.24'],
      [`new-${selfServiceEmail}`, '192.0.2.25'],
    ] as const) {
      const response = await requireApp().inject({
        method: 'POST',
        payload: {
          companyCode: selfServiceCompanyCode,
          companyName: 'Self Service Route Company',
          displayName: 'Someone Else',
          email,
          password: 'Kafue7#Rv',
        },
        remoteAddress,
        url: '/api/auth/register',
      });
      answers.push({
        message: response.json<{ message: string }>().message,
        status: response.statusCode,
      });
    }
    const refused = { message: registrationRefusedMessage, status: 409 };
    expect(answers).toEqual([refused, refused]);
  });

  it('closes sign-up without an invitation when SELF_SIGNUP is invitation-only', async () => {
    const environment = loadEnvironment({
      DATABASE_URL: testDatabaseUrl,
      NODE_ENV: 'test',
      SELF_SIGNUP: 'invitation-only',
      SUPPORT_EMAIL: 'support@example.com',
    });
    const closed = await buildApp({
      database: createPostgresDatabase(environment),
      environment,
    });
    try {
      const settings = await closed.inject({
        method: 'GET',
        url: '/api/public/settings',
      });
      expect(settings.json()).toEqual({
        selfSignup: 'invitation-only',
        support: { email: 'support@example.com', phone: null },
      });
      const refused = await closed.inject({
        method: 'POST',
        payload: {
          companyCode: 'closed-signup-company',
          companyName: 'Closed Signup Company',
          displayName: 'Closed Owner',
          email: 'closed-signup@example.com',
          password: 'Kafue7#Rv',
        },
        remoteAddress: '192.0.2.23',
        url: '/api/auth/register',
      });
      expect(refused.statusCode).toBe(403);
      expect(refused.json<{ message: string }>().message).toBe(
        selfSignupClosedMessage,
      );
      const nobody = await migrationPool!.query(
        "SELECT 1 FROM app.user_accounts WHERE email = 'closed-signup@example.com'",
      );
      expect(nobody.rowCount).toBe(0);
    } finally {
      await closed.close();
    }
    const open = await requireApp().inject({
      method: 'GET',
      url: '/api/public/settings',
    });
    expect(open.json()).toEqual({ selfSignup: 'open', support: null });
  });

  it('registers, restores a session, enforces CSRF, logs out, and logs in', async () => {
    const registration = await requireApp().inject({
      method: 'POST',
      payload: await registrationPayload(validPassword),
      url: '/api/auth/register',
    });
    expect(registration.statusCode).toBe(201);
    expect(registration.json()).toMatchObject({
      companies: [{ code: fixtureCompanyCode }],
      user: { email: fixtureEmail },
    });
    const registeredCookies = readCookies(registration.headers['set-cookie']);
    const registrationCsrf = registration.json<{ csrfToken: string }>()
      .csrfToken;
    expect(registeredCookies.header).toContain('zampayroll_session=');
    expect(registeredCookies.header).toContain('zampayroll_csrf=');

    const stored = await requireMigrationPool().query<{
      auditCount: string;
      permissionCount: string;
    }>(`
      SELECT
        (SELECT count(*)::text FROM app.audit_events AS event
         JOIN app.user_accounts AS account
           ON account.id = event.actor_user_account_id
         WHERE account.email = '${fixtureEmail}') AS "auditCount",
        (SELECT count(*)::text FROM app.roles AS role
         JOIN app.standard_role_permissions AS permission
           ON permission.role_code = role.code
         JOIN app.companies AS company
           ON company.id = role.company_id
         WHERE company.code = '${fixtureCompanyCode}') AS "permissionCount"
    `);
    // The Owner holds every catalogue permission.
    expect(stored.rows).toEqual([
      { auditCount: '2', permissionCount: String(permissions.length) },
    ]);

    const profile = await requireApp().inject({
      headers: {
        cookie: registeredCookies.header,
        'x-csrf-token': registrationCsrf,
      },
      method: 'PATCH',
      payload: { displayName: 'Updated Route Owner' },
      url: '/api/auth/profile',
    });
    expect(profile.statusCode).toBe(200);
    expect(profile.json()).toMatchObject({
      user: {
        displayName: 'Updated Route Owner',
        email: fixtureEmail,
      },
    });

    // Registration allows 3 attempts per client per minute and this file has
    // already used them; a second client proves the duplicate rule (409)
    // rather than the rate limit (429).
    const duplicate = await requireApp().inject({
      method: 'POST',
      payload: await registrationPayload(validPassword),
      remoteAddress: '192.0.2.10',
      url: '/api/auth/register',
    });
    expect(duplicate.statusCode).toBe(409);

    const session = await requireApp().inject({
      headers: { cookie: registeredCookies.header },
      method: 'GET',
      url: '/api/auth/session',
    });
    expect(session.statusCode).toBe(200);
    expect(session.json()).toMatchObject({
      companies: [{ code: fixtureCompanyCode }],
      csrfToken: registrationCsrf,
      user: { email: fixtureEmail },
    });

    const rejectedLogout = await requireApp().inject({
      headers: {
        cookie: registeredCookies.header,
        'x-csrf-token': 'invalid',
      },
      method: 'POST',
      url: '/api/auth/logout',
    });
    expect(rejectedLogout.statusCode).toBe(403);

    const logout = await requireApp().inject({
      headers: {
        cookie: registeredCookies.header,
        'x-csrf-token': registrationCsrf,
      },
      method: 'POST',
      url: '/api/auth/logout',
    });
    expect(logout.statusCode).toBe(204);

    const expiredSession = await requireApp().inject({
      headers: { cookie: registeredCookies.header },
      method: 'GET',
      url: '/api/auth/session',
    });
    expect(expiredSession.statusCode).toBe(401);
    // The ended session's cookies are cleared.
    expect(expiredSession.headers['set-cookie']).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^zampayroll_session=;/),
        expect.stringMatching(/^zampayroll_csrf=;/),
      ]),
    );
    // With no cookies sent, none are cleared: a late answer to a signed-out
    // tab must not sign out someone who has just signed in.
    const signedOut = await requireApp().inject({
      method: 'GET',
      url: '/api/auth/session',
    });
    expect(signedOut.statusCode).toBe(401);
    expect(signedOut.headers['set-cookie']).toBeUndefined();

    const wrongPassword = await requireApp().inject({
      method: 'POST',
      payload: { email: fixtureEmail, password: `${validPassword}wrong` },
      url: '/api/auth/login',
    });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.json()).toMatchObject({
      message: 'Email or password is incorrect',
    });

    const login = await requireApp().inject({
      method: 'POST',
      payload: { email: fixtureEmail, password: validPassword },
      url: '/api/auth/login',
    });
    expect(login.statusCode).toBe(200);
    expect(login.json()).toMatchObject({
      companies: [{ code: fixtureCompanyCode }],
      user: { id: expect.any(String) },
    });
    expect(readCookies(login.headers['set-cookie']).header).toContain(
      'zampayroll_session=',
    );
  });

  function requireApp(): Awaited<ReturnType<typeof buildApp>> {
    if (app === undefined) {
      throw new Error('App is not initialized');
    }
    return app;
  }

  function requireMigrationPool(): Pool {
    if (migrationPool === undefined) {
      throw new Error('Migration pool is not initialized');
    }
    return migrationPool;
  }
});

function registrationPayload(password: string) {
  return withWorkspaceInvitation({
    companyCode: fixtureCompanyCode,
    companyName: 'Authentication Route Company',
    displayName: 'Route Owner',
    email: fixtureEmail,
    password,
  });
}

function readCookies(value: string | string[] | undefined) {
  const cookies =
    value === undefined ? [] : Array.isArray(value) ? value : [value];
  return { header: cookies.map((item) => item.split(';')[0]).join('; ') };
}

async function cleanFixture(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const account = await client.query<{ id: string }>(
      'SELECT id FROM app.user_accounts WHERE email = ANY($1::text[])',
      [[fixtureEmail, selfServiceEmail]],
    );
    const company = await client.query<{ id: string }>(
      'SELECT id FROM app.companies WHERE code = ANY($1::text[])',
      [[fixtureCompanyCode, selfServiceCompanyCode]],
    );
    const userIds = account.rows.map((row) => row.id);
    const companyIds = company.rows.map((row) => row.id);

    await client.query(
      `DELETE FROM app.audit_events
       WHERE actor_user_account_id = ANY($1::uuid[])
          OR company_id = ANY($2::uuid[])`,
      [userIds, companyIds],
    );
    await client.query(
      'DELETE FROM app.sessions WHERE user_account_id = ANY($1::uuid[])',
      [userIds],
    );
    await client.query(
      'DELETE FROM app.role_permissions WHERE company_id = ANY($1::uuid[])',
      [companyIds],
    );
    await client.query(
      'DELETE FROM app.membership_roles WHERE company_id = ANY($1::uuid[])',
      [companyIds],
    );
    await client.query(
      'DELETE FROM app.company_memberships WHERE company_id = ANY($1::uuid[])',
      [companyIds],
    );
    await client.query(
      'DELETE FROM app.roles WHERE company_id = ANY($1::uuid[])',
      [companyIds],
    );
    await client.query(
      'DELETE FROM app.password_credentials WHERE user_account_id = ANY($1::uuid[])',
      [userIds],
    );
    await client.query('DELETE FROM app.companies WHERE id = ANY($1::uuid[])', [
      companyIds,
    ]);
    await client.query(
      'DELETE FROM app.user_accounts WHERE id = ANY($1::uuid[])',
      [userIds],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
