import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { skippedDatabaseUrl } from './helpers/skipped-database.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  decodeBase32,
  totpCode,
  totpStep,
} from '../src/modules/identity-access/security/totp.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

describe.runIf(url && migrationUrl)('two-step sign-in (TOTP)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  const environment = loadEnvironment({
    DATABASE_URL: url ?? skippedDatabaseUrl,
    NODE_ENV: 'test',
    MFA_ENFORCEMENT: 'required',
  });
  const marker = `mfa-${randomUUID().slice(0, 8)}`;
  const ownerEmail = `${marker}-owner@example.com`;
  const password = 'Correct horse battery staple 2026!';
  let companyId: string;
  let owner: Session;
  let secret = '';
  let recoveryCodes: string[] = [];
  let enrolmentCode = '';
  let ip = 0;
  const remoteAddress = () => `203.0.113.${(ip += 1)}`;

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
  const companyRead = async (session: Session) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/companies/${companyId}/employees`,
        headers: { cookie: session.cookie },
      })
    ).statusCode;
  const post = (path: string, session: Session, payload?: object) =>
    app.inject({
      method: 'POST',
      url: `/api${path}`,
      headers: headersOf(session),
      remoteAddress: remoteAddress(),
      ...(payload ? { payload } : {}),
    });
  const codeAt = (offset = 0) =>
    totpCode(decodeBase32(secret), totpStep(Date.now()) + offset);
  const login = async (email: string) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: remoteAddress(),
      payload: { email, password },
    });
    expect(response.statusCode, response.body).toBe(200);
    return { session: sessionOf(response), body: response.json() };
  };

  beforeAll(async () => {
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
      keyring: createDataKeyring(`test:${randomBytes(32).toString('base64')}`),
      emailSender: createMemoryEmailSender(),
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: remoteAddress(),
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'MFA Fixture',
        displayName: 'Fixture Owner',
        email: ownerEmail,
        password,
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    expect(registration.json()).toMatchObject({
      mfa: { enrolled: false, verified: false, required: true },
    });
    companyId = registration.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
    owner = sessionOf(registration);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
  });

  it('keeps an Owner out of company data until two-step is set up', async () => {
    expect(await companyRead(owner)).toBe(403);
    const response = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/employees`,
      headers: { cookie: owner.cookie },
    });
    expect(response.json<{ message: string }>().message).toContain(
      'Two-step sign-in is required',
    );
    expect(
      (
        await post('/auth/password', owner, {
          currentPassword: password,
          newPassword: 'Another long passphrase 2026',
        })
      ).statusCode,
    ).toBe(403);
  });

  it('enrols with a code, stores the secret encrypted and gives recovery codes', async () => {
    const enrol = await post('/auth/mfa/enrol', owner);
    expect(enrol.statusCode, enrol.body).toBe(200);
    const body = enrol.json<{ setupKey: string; otpauthUri: string }>();
    secret = body.setupKey.replaceAll(' ', '');
    expect(body.otpauthUri).toContain(`secret=${secret}`);
    const stored = await migrator.query<{ secret_ciphertext: string }>(
      `SELECT secret_ciphertext FROM app.mfa_totp_credentials
       WHERE user_account_id = (SELECT id FROM app.user_accounts WHERE email = $1)`,
      [ownerEmail],
    );
    expect(stored.rows[0]!.secret_ciphertext).not.toContain(secret);

    const wrong = await post('/auth/mfa/enrol/confirm', owner, {
      code: codeAt(5),
    });
    expect(wrong.statusCode).toBe(400);
    enrolmentCode = codeAt(0);
    const confirmed = await post('/auth/mfa/enrol/confirm', owner, {
      code: enrolmentCode,
    });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    recoveryCodes = confirmed.json<{ recoveryCodes: string[] }>().recoveryCodes;
    expect(recoveryCodes).toHaveLength(10);
    const digests = await migrator.query<{ code_digest: string }>(
      `SELECT code_digest FROM app.mfa_recovery_codes
       WHERE user_account_id = (SELECT id FROM app.user_accounts WHERE email = $1)`,
      [ownerEmail],
    );
    expect(JSON.stringify(digests.rows)).not.toContain(recoveryCodes[0]!);
    expect(await companyRead(owner)).toBe(200);
    expect((await post('/auth/mfa/enrol', owner)).statusCode).toBe(409);
  });

  it('asks for a code at each sign-in and refuses a replayed code', async () => {
    const { session, body } = await login(ownerEmail);
    expect(body).toMatchObject({
      mfa: { enrolled: true, verified: false, required: true },
    });
    expect(await companyRead(session)).toBe(403);
    // The code used to confirm enrolment can't be used again.
    expect(
      (await post('/auth/mfa/verify', session, { code: enrolmentCode }))
        .statusCode,
    ).toBe(400);
    expect(
      (await post('/auth/mfa/verify', session, { code: codeAt(1) })).statusCode,
    ).toBe(204);
    expect(await companyRead(session)).toBe(200);
  });

  it('accepts each recovery code once', async () => {
    const { session } = await login(ownerEmail);
    const used = await post('/auth/mfa/recovery', session, {
      code: recoveryCodes[0]!.toUpperCase(),
    });
    expect(used.statusCode, used.body).toBe(200);
    expect(used.json()).toEqual({ recoveryCodesLeft: 9 });
    expect(await companyRead(session)).toBe(200);
    const again = await login(ownerEmail);
    expect(
      (
        await post('/auth/mfa/recovery', again.session, {
          code: recoveryCodes[0]!,
        })
      ).statusCode,
    ).toBe(400);
    const audit = await migrator.query<{ event_type: string }>(
      `SELECT event_type FROM app.audit_events
       WHERE actor_user_account_id = (SELECT id FROM app.user_accounts WHERE email = $1)
         AND event_type LIKE 'authentication.mfa-%' ORDER BY occurred_at`,
      [ownerEmail],
    );
    expect(audit.rows.map((row) => row.event_type)).toEqual([
      'authentication.mfa-failed',
      'authentication.mfa-enrolled',
      'authentication.mfa-failed',
      'authentication.mfa-verified',
      'authentication.mfa-recovery-used',
      'authentication.mfa-failed',
    ]);
  });

  it('applies on the next request when someone is promoted to Administrator', async () => {
    const invitation = await post(
      '/companies/' + companyId + '/team/invitations',
      owner,
      {
        email: `${marker}-colleague@example.com`,
        role: 'manager',
      },
    );
    expect(invitation.statusCode, invitation.body).toBe(201);
    const join = await app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      remoteAddress: remoteAddress(),
      payload: {
        token: invitation.json<{ token: string }>().token,
        displayName: 'Fixture Colleague',
        password,
      },
    });
    expect(join.statusCode, join.body).toBe(201);
    const colleague = sessionOf(join);
    const membershipId = join.json<{ companies: { membershipId: string }[] }>()
      .companies[0]!.membershipId;
    const reports = async () =>
      (
        await app.inject({
          method: 'GET',
          url: `/api/companies/${companyId}/leave-requests`,
          headers: { cookie: colleague.cookie },
        })
      ).statusCode;
    expect(await reports()).toBe(200);
    const promoted = await app.inject({
      method: 'PUT',
      url: `/api/companies/${companyId}/team/members/${membershipId}/role`,
      headers: headersOf(owner),
      payload: { role: 'administrator', expectedVersion: 1 },
    });
    expect(promoted.statusCode, promoted.body).toBe(204);
    expect(await reports()).toBe(403);
  });

  it('requires two-step for every role that can see pay or bank data', async () => {
    const join = async (role: string) => {
      const invitation = await post(
        '/companies/' + companyId + '/team/invitations',
        owner,
        { email: `${marker}-${role}@example.com`, role },
      );
      expect(invitation.statusCode, invitation.body).toBe(201);
      const joined = await app.inject({
        method: 'POST',
        url: '/api/auth/join-company',
        remoteAddress: remoteAddress(),
        payload: {
          token: invitation.json<{ token: string }>().token,
          displayName: `Fixture ${role}`,
          password,
        },
      });
      expect(joined.statusCode, joined.body).toBe(201);
      return joined;
    };
    for (const role of ['hr-manager', 'payroll-manager', 'accountant']) {
      const joined = await join(role);
      expect(joined.json(), role).toMatchObject({
        mfa: { enrolled: false, verified: false, required: true },
      });
      const session = sessionOf(joined);
      const response = await app.inject({
        method: 'GET',
        url: `/api/companies/${companyId}/setup`,
        headers: { cookie: session.cookie },
      });
      expect(response.statusCode, role).toBe(403);
      expect(response.json<{ message: string }>().message).toContain(
        'Two-step sign-in is required',
      );
    }
    // A Manager sees only leave, so a password stays enough.
    const manager = await join('manager');
    expect(manager.json()).toMatchObject({ mfa: { required: false } });
    const leave = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/leave-requests`,
      headers: { cookie: sessionOf(manager).cookie },
    });
    expect(leave.statusCode, leave.body).toBe(200);
  });

  it('locks two-step attempts after five wrong codes', async () => {
    const { session } = await login(ownerEmail);
    for (let attempt = 0; attempt < 5; attempt += 1)
      expect(
        (await post('/auth/mfa/verify', session, { code: codeAt(4) }))
          .statusCode,
      ).toBe(400);
    expect(
      (await post('/auth/mfa/verify', session, { code: codeAt(0) })).statusCode,
    ).toBe(429);
  });
});
