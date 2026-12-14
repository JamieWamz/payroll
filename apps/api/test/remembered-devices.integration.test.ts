import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  decodeBase32,
  totpCode,
  totpStep,
} from '../src/modules/identity-access/security/totp.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';
import { unusedDatabaseUrl } from './helpers/unused-database.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
  token: string;
}
interface Person {
  email: string;
  companyId: string;
  secret: string;
  recoveryCodes: string[];
  lastStep: number;
}

const firefox =
  'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const sha256 = (value: string) =>
  createHash('sha256').update(value, 'utf8').digest('hex');

/** ADR 0037: "Don't ask for a code on this device for 30 days". */
describe.runIf(url && migrationUrl)('remembered two-step devices', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let runtime: Pool;
  const environment = loadEnvironment({
    DATABASE_URL: url ?? unusedDatabaseUrl,
    NODE_ENV: 'test',
    MFA_ENFORCEMENT: 'required',
  });
  const marker = `remember-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  let ip = 0;
  const remoteAddress = () => `198.51.100.${(ip += 1)}`;
  let ada: Person;
  let ben: Person;

  const sessionOf = (response: {
    cookies: { name: string; value: string }[];
    json: () => { csrfToken: string };
  }): Session => {
    const token = response.cookies.find(
      (c) => c.name === 'zampayroll_session',
    )!.value;
    return {
      cookie: `zampayroll_session=${token}; zampayroll_csrf=${response.json().csrfToken}`,
      csrf: response.json().csrfToken,
      token,
    };
  };
  const deviceCookieOf = (response: {
    cookies: {
      name: string;
      value: string;
      path?: string;
      httpOnly?: boolean;
      sameSite?: string;
      maxAge?: number;
    }[];
  }) => response.cookies.find((c) => c.name === 'zampayroll_device');
  const post = (
    path: string,
    session: Session,
    payload?: object,
    extraCookie = '',
  ) =>
    app.inject({
      method: 'POST',
      url: `/api${path}`,
      headers: {
        cookie: extraCookie
          ? `${session.cookie}; ${extraCookie}`
          : session.cookie,
        'x-csrf-token': session.csrf,
        'user-agent': firefox,
      },
      remoteAddress: remoteAddress(),
      ...(payload ? { payload } : {}),
    });
  const freshCode = async (person: Person) => {
    while (totpStep(Date.now()) <= person.lastStep)
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    person.lastStep = totpStep(Date.now());
    return totpCode(decodeBase32(person.secret), person.lastStep);
  };
  const login = async (person: Person, deviceToken?: string) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: remoteAddress(),
      headers: deviceToken
        ? { cookie: `zampayroll_device=${deviceToken}` }
        : {},
      payload: { email: person.email, password },
    });
    expect(response.statusCode, response.body).toBe(200);
    return {
      session: sessionOf(response),
      verified: response.json<{ mfa: { verified: boolean } }>().mfa.verified,
    };
  };
  const companyRead = async (person: Person, session: Session) =>
    (
      await app.inject({
        method: 'GET',
        url: `/api/companies/${person.companyId}/employees`,
        headers: { cookie: session.cookie },
      })
    ).statusCode;
  const auditCount = async (person: Person, eventType: string) =>
    Number(
      (
        await migrator.query<{ n: string }>(
          `SELECT count(*) AS n FROM app.audit_events e
           JOIN app.user_accounts a ON a.id = e.target_id
           WHERE a.email = $1 AND e.event_type = $2`,
          [person.email, eventType],
        )
      ).rows[0]!.n,
    );

  /** Registers an Owner and turns on two-step; remembers this device if asked. */
  const owner = async (name: string, remember: boolean) => {
    const email = `${marker}-${name}@example.com`;
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: remoteAddress(),
      payload: await withWorkspaceInvitation({
        companyCode: `${marker}-${name}`,
        companyName: `Remember Fixture ${name}`,
        displayName: `Fixture ${name}`,
        email,
        password,
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    const session = sessionOf(registration);
    const enrol = await post('/auth/mfa/enrol', session);
    expect(enrol.statusCode, enrol.body).toBe(200);
    const person: Person = {
      email,
      companyId: registration.json<{ companies: { id: string }[] }>()
        .companies[0]!.id,
      secret: enrol.json<{ setupKey: string }>().setupKey,
      recoveryCodes: [],
      lastStep: 0,
    };
    const confirm = await post('/auth/mfa/enrol/confirm', session, {
      code: await freshCode(person),
      remember,
    });
    expect(confirm.statusCode, confirm.body).toBe(200);
    person.recoveryCodes = confirm.json<{
      recoveryCodes: string[];
    }>().recoveryCodes;
    return { person, session, device: deviceCookieOf(confirm) };
  };

  beforeAll(async () => {
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
      keyring: createDataKeyring(`test:${randomBytes(32).toString('base64')}`),
      emailSender: createMemoryEmailSender(),
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    runtime = new Pool({ connectionString: url, max: 1 });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
    await runtime?.end();
  });

  let adaDevice = '';

  it('remembers a device when two-step is turned on, storing only a digest', async () => {
    const enrolled = await owner('ada', true);
    ada = enrolled.person;
    const cookie = enrolled.device;
    expect(cookie).toMatchObject({
      httpOnly: true,
      path: '/api/auth',
      sameSite: 'Strict',
      maxAge: 30 * 24 * 60 * 60,
    });
    adaDevice = cookie!.value;
    const stored = await migrator.query<{
      token_digest: string;
      label: string;
      days: string;
    }>(
      `SELECT d.token_digest, d.label,
         round(extract(epoch FROM d.expires_at - d.created_at) / 86400) AS days
       FROM app.mfa_remembered_devices d
       JOIN app.user_accounts a ON a.id = d.user_account_id WHERE a.email = $1`,
      [ada.email],
    );
    expect(stored.rows).toEqual([
      {
        token_digest: sha256(adaDevice),
        label: 'Firefox on Linux',
        days: '30',
      },
    ]);
    expect(await auditCount(ada, 'authentication.mfa-device-remembered')).toBe(
      1,
    );
  }, 90_000);

  it('skips the code at the next sign-in on that device, but still needs the password', async () => {
    const remembered = await login(ada, adaDevice);
    expect(remembered.verified).toBe(true);
    expect(await companyRead(ada, remembered.session)).toBe(200);
    expect(
      await auditCount(ada, 'authentication.mfa-remembered-device-used'),
    ).toBe(1);

    const wrongPassword = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: remoteAddress(),
      headers: { cookie: `zampayroll_device=${adaDevice}` },
      payload: { email: ada.email, password: 'Not the password 2026!' },
    });
    expect(wrongPassword.statusCode).toBe(401);
  });

  it('asks for the code on other devices and ignores a damaged cookie', async () => {
    const elsewhere = await login(ada);
    expect(elsewhere.verified).toBe(false);
    expect(await companyRead(ada, elsewhere.session)).toBe(403);
    const damaged = await login(ada, `${adaDevice.slice(0, -2)}xx`);
    expect(damaged.verified).toBe(false);
    const nonsense = await login(ada, 'not a token');
    expect(nonsense.verified).toBe(false);
  });

  it('never lets one person’s remembered device skip another person’s code', async () => {
    const enrolled = await owner('ben', false);
    ben = enrolled.person;
    expect(enrolled.device).toBeUndefined();
    const borrowed = await login(ben, adaDevice);
    expect(borrowed.verified).toBe(false);
    expect(await companyRead(ben, borrowed.session)).toBe(403);
  }, 90_000);

  it('remembers only when asked, after a code or a recovery code', async () => {
    const plain = await login(ben);
    const withoutRemember = await post('/auth/mfa/verify', plain.session, {
      code: await freshCode(ben),
    });
    expect(withoutRemember.statusCode, withoutRemember.body).toBe(204);
    expect(deviceCookieOf(withoutRemember)).toBeUndefined();

    const another = await login(ben);
    const recovery = await post('/auth/mfa/recovery', another.session, {
      code: ben.recoveryCodes[0],
      remember: true,
    });
    expect(recovery.statusCode, recovery.body).toBe(200);
    const device = deviceCookieOf(recovery);
    expect(device?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await login(ben, device!.value)).verified).toBe(true);
  }, 90_000);

  it('cannot remember a device from a session that has not just passed two-step', async () => {
    const unverified = await login(ben);
    const client = await runtime.connect();
    try {
      await expect(
        client.query('SELECT app.remember_mfa_device($1, $2, $3, $4, $5, $6)', [
          sha256(unverified.session.token),
          randomUUID(),
          sha256(randomUUID()),
          'Firefox on Linux',
          randomUUID(),
          'test',
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        client.query('SELECT * FROM app.mfa_remembered_devices'),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      client.release();
    }
  });

  it('lists remembered devices and marks this one', async () => {
    const signedIn = await login(ada, adaDevice);
    const list = await app.inject({
      method: 'GET',
      url: '/api/auth/mfa/remembered-devices',
      headers: {
        cookie: `${signedIn.session.cookie}; zampayroll_device=${adaDevice}`,
      },
    });
    expect(list.statusCode, list.body).toBe(200);
    const devices = list.json<{
      devices: { label: string; current: boolean; lastUsedAt: string | null }[];
    }>().devices;
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      label: 'Firefox on Linux',
      current: true,
    });
    expect(devices[0]!.lastUsedAt).not.toBeNull();
    expect(list.body).not.toContain(adaDevice);
    expect(list.body).not.toContain(sha256(adaDevice));
  });

  it('stops trusting a device once the password changes', async () => {
    const signedIn = await login(ada, adaDevice);
    expect(signedIn.verified).toBe(true);
    const changed = await post('/auth/password', signedIn.session, {
      currentPassword: password,
      newPassword: password.replace('2026', '2027'),
    });
    expect(changed.statusCode, changed.body).toBe(200);
    // Same password again so the other tests can sign in.
    const back = await post('/auth/password', signedIn.session, {
      currentPassword: password.replace('2026', '2027'),
      newPassword: password,
    });
    expect(back.statusCode, back.body).toBe(200);
    expect((await login(ada, adaDevice)).verified).toBe(false);
  });

  it('forgets every remembered device on request', async () => {
    const signedIn = await login(ben);
    const verified = await post('/auth/mfa/verify', signedIn.session, {
      code: await freshCode(ben),
      remember: true,
    });
    expect(verified.statusCode, verified.body).toBe(204);
    const device = deviceCookieOf(verified)!.value;
    const forget = await post(
      '/auth/mfa/remembered-devices/forget',
      signedIn.session,
      undefined,
      `zampayroll_device=${device}`,
    );
    expect(forget.statusCode, forget.body).toBe(200);
    expect(forget.json()).toEqual({ forgotten: 2 });
    expect(deviceCookieOf(forget)?.value).toBe('');
    expect((await login(ben, device)).verified).toBe(false);
    expect(await auditCount(ben, 'authentication.mfa-devices-forgotten')).toBe(
      1,
    );

    // ADR 0031: forgotten devices are deleted 30 days later by retention.
    await migrator.query(
      `UPDATE app.mfa_remembered_devices
       SET created_at = statement_timestamp() - interval '40 days',
           expires_at = statement_timestamp() - interval '10 days',
           revoked_at = statement_timestamp() - interval '31 days'
       WHERE token_digest = $1`,
      [sha256(device)],
    );
    const purged = await runtime.query<{ result: Record<string, number> }>(
      'SELECT app.apply_retention() AS result',
    );
    expect(purged.rows[0]!.result['rememberedDevices']).toBeGreaterThanOrEqual(
      1,
    );
    const left = await migrator.query(
      'SELECT 1 FROM app.mfa_remembered_devices WHERE token_digest = $1',
      [sha256(device)],
    );
    expect(left.rowCount).toBe(0);
  }, 90_000);

  it('stops trusting a device when it expires or two-step is reset', async () => {
    const enrolled = await owner('cleo', true);
    const cleo = enrolled.person;
    const device = enrolled.device!.value;
    // Move Cleo's history back 40 days so the device can be made old.
    await migrator.query(
      `WITH account AS (SELECT id FROM app.user_accounts WHERE email = $1)
       UPDATE app.password_credentials SET created_at = created_at - interval '40 days',
         password_changed_at = password_changed_at - interval '40 days'
       WHERE user_account_id = (SELECT id FROM account)`,
      [cleo.email],
    );
    await migrator.query(
      `UPDATE app.mfa_totp_credentials SET created_at = created_at - interval '40 days',
         confirmed_at = confirmed_at - interval '40 days'
       WHERE user_account_id = (SELECT id FROM app.user_accounts WHERE email = $1)`,
      [cleo.email],
    );
    const age = (created: string, expires: string) =>
      migrator.query(
        `UPDATE app.mfa_remembered_devices
         SET created_at = statement_timestamp() - $2::interval,
             expires_at = statement_timestamp() + $3::interval
         WHERE token_digest = $1`,
        [sha256(device), created, expires],
      );
    await age('29 days', '1 day');
    expect((await login(cleo, device)).verified).toBe(true);
    await age('31 days', '-1 day');
    expect((await login(cleo, device)).verified).toBe(false);

    await age('1 day', '29 days');
    expect((await login(cleo, device)).verified).toBe(true);
    await migrator.query('SELECT app.operator_reset_two_step($1, $2)', [
      cleo.email,
      'test:remembered-device',
    ]);
    expect((await login(cleo, device)).verified).toBe(false);
  }, 90_000);
});
