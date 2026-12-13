import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { skippedDatabaseUrl } from './helpers/skipped-database.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  canGrantRole,
  standardRoles,
} from '../src/modules/identity-access/domain/rbac.js';
import {
  createOpaqueSecurityToken,
  digestSecurityToken,
} from '../src/modules/identity-access/security/session-token.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';
import { processEmailOutbox } from '../src/modules/notifications/outbox.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { reassignRole } from './helpers/roles.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

describe('role ceiling', () => {
  it('lets nobody grant a role carrying permissions they lack', () => {
    const hr = standardRoles['hr-manager'].permissions;
    expect(canGrantRole(hr, 'employee')).toBe(true);
    expect(canGrantRole(hr, 'administrator')).toBe(false);
    expect(canGrantRole(hr, 'payroll-manager')).toBe(false);
    const admin = standardRoles.administrator.permissions;
    expect(canGrantRole(admin, 'payroll-manager')).toBe(true);
    expect(canGrantRole(admin, 'administrator')).toBe(false);
    // Holding the grant permission alone isn't enough.
    expect(canGrantRole(['users.manage'], 'accountant')).toBe(false);
  });
});

describe.runIf(url && migrationUrl)('invitation and reset security', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let runtime: Pool;
  const logs: string[] = [];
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
  const marker = `invsec-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  const tokens: string[] = [];
  let companyA: string;
  let companyB: string;
  let ownerA: Session;
  let ownerB: Session;
  let ownerMembershipA: string;
  let employeeA: string;
  let employeeB: string;
  let address = 0;
  const nextAddress = () => `198.51.100.${(address++ % 250) + 1}`;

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

  async function register(code: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: nextAddress(),
      payload: await withWorkspaceInvitation({
        companyCode: code,
        companyName: 'Invitation Fixture School',
        displayName: 'Fixture Owner',
        email: `${code}@example.com`,
        password,
      }),
    });
    expect(response.statusCode, response.body).toBe(201);
    return {
      companyId: response.json<{ companies: { id: string }[] }>().companies[0]!
        .id,
      membershipId: response.json<{
        companies: { membershipId: string }[];
      }>().companies[0]!.membershipId,
      session: sessionOf(response),
    };
  }

  async function createEmployee(
    companyId: string,
    owner: Session,
    employeeNumber: string,
  ) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/employees`,
      headers: headersOf(owner),
      payload: {
        employeeNumber,
        givenName: 'Fixture',
        familyName: employeeNumber,
        employment: { positionTitle: 'Clerk', startsOn: '2026-01-01' },
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ id: string }>().id;
  }

  async function inviteEmployee(employeeId: string, email: string) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyA}/employees/${employeeId}/invitations`,
      headers: headersOf(ownerA),
      remoteAddress: nextAddress(),
      payload: { email },
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json<{
      id: string;
      token: string;
      expiresAt: string;
    }>();
    tokens.push(body.token);
    return body;
  }

  const join = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      remoteAddress: nextAddress(),
      payload: { displayName: 'Fixture Employee', password, ...payload },
    });

  beforeAll(async () => {
    app = await buildApp({
      environment,
      database,
      keyring,
      emailSender: sender,
      logger: {
        level: 'debug',
        stream: new Writable({
          write(chunk, _encoding, done) {
            logs.push(String(chunk));
            done();
          },
        }),
      },
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    runtime = new Pool({ connectionString: url, max: 1 });
    const a = await register(`${marker}-a`);
    companyA = a.companyId;
    ownerA = a.session;
    ownerMembershipA = a.membershipId;
    const b = await register(`${marker}-b`);
    companyB = b.companyId;
    ownerB = b.session;
    employeeA = await createEmployee(companyA, ownerA, 'INV-001');
    employeeB = await createEmployee(companyB, ownerB, 'INV-900');
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
    await runtime?.end();
  });

  it('stores only a digest and expires invitations within 48 hours', async () => {
    const invitation = await inviteEmployee(
      employeeA,
      `${marker}-digest@example.com`,
    );
    const lifetime = Date.parse(invitation.expiresAt) - Date.now();
    expect(lifetime).toBeLessThanOrEqual(48 * 3_600_000);
    expect(lifetime).toBeGreaterThan(47 * 3_600_000);
    const stored = await migrator.query<{ token_digest: string }>(
      'SELECT token_digest FROM app.company_invitations WHERE id = $1',
      [invitation.id],
    );
    expect(stored.rows[0]!.token_digest).not.toBe(invitation.token);
    expect(stored.rows[0]!.token_digest).toBe(
      digestSecurityToken(invitation.token as never),
    );
    // The database refuses longer invitations, whatever the route does.
    await expect(
      migrator.query(
        `UPDATE app.company_invitations SET expires_at = created_at + interval '49 hours' WHERE id = $1`,
        [invitation.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await migrator.query(
      `UPDATE app.company_invitations SET status = 'revoked' WHERE id = $1`,
      [invitation.id],
    );
  });

  it('needs the employee number, answers wrong numbers like a bad token, and stops after five', async () => {
    const invalid = await join({ token: createOpaqueSecurityToken() });
    expect(invalid.statusCode).toBe(404);
    const invitation = await inviteEmployee(
      employeeA,
      `${marker}-number@example.com`,
    );
    const missing = await join({ token: invitation.token });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toBe(invalid.body);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const wrong = await join({
        token: invitation.token,
        employeeNumber: `INV-00${attempt + 1}`,
      });
      expect(wrong.statusCode).toBe(404);
      expect(wrong.body).toBe(invalid.body);
    }
    const right = await join({
      token: invitation.token,
      employeeNumber: 'INV-001',
    });
    expect(right.statusCode).toBe(404);
    expect(right.body).toBe(invalid.body);
    const rejected = await migrator.query<{ metadata: unknown }>(
      `SELECT metadata FROM app.audit_events
       WHERE company_id = $1 AND event_type = 'team.invitation-number-rejected' AND target_id = $2`,
      [companyA, invitation.id],
    );
    expect(rejected.rows).toHaveLength(5);
    expect(JSON.stringify(rejected.rows)).not.toContain('INV-00');
    await migrator.query(
      `UPDATE app.company_invitations SET status = 'revoked' WHERE id = $1`,
      [invitation.id],
    );
  });

  it('accepts the right number once, ignoring case and spaces', async () => {
    const invitation = await inviteEmployee(
      employeeA,
      `${marker}-employee@example.com`,
    );
    const accepted = await join({
      token: invitation.token,
      employeeNumber: '  inv-001 ',
    });
    expect(accepted.statusCode, accepted.body).toBe(201);
    const again = await join({
      token: invitation.token,
      employeeNumber: 'INV-001',
    });
    expect(again.statusCode).toBe(404);
  });

  it('refuses expired invitations', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyA}/team/invitations`,
      headers: headersOf(ownerA),
      remoteAddress: nextAddress(),
      payload: { email: `${marker}-late@example.com`, role: 'accountant' },
    });
    expect(response.statusCode, response.body).toBe(201);
    const invitation = response.json<{ id: string; token: string }>();
    tokens.push(invitation.token);
    await migrator.query(
      `UPDATE app.company_invitations
       SET created_at = statement_timestamp() - interval '3 days',
           expires_at = statement_timestamp() - interval '1 day',
           updated_at = statement_timestamp()
       WHERE id = $1`,
      [invitation.id],
    );
    const late = await join({ token: invitation.token });
    expect(late.statusCode).toBe(404);
  });

  it('cannot target an employee of another company', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyA}/employees/${employeeB}/invitations`,
      headers: headersOf(ownerA),
      remoteAddress: nextAddress(),
      payload: { email: `${marker}-cross@example.com` },
    });
    expect(response.statusCode).toBe(404);
    const stored = await migrator.query(
      'SELECT 1 FROM app.company_invitations WHERE employee_id = $1',
      [employeeB],
    );
    expect(stored.rows).toHaveLength(0);
  });

  it('refuses, in the database, invitations above the inviter’s own access', async () => {
    const client = await runtime.connect();
    const attempt = async (role: string) => {
      await client.query('BEGIN');
      try {
        await client.query(
          `SELECT pg_catalog.set_config('app.current_company_id', $1, true),
                  pg_catalog.set_config('app.current_permissions', $2, true)`,
          [companyA, standardRoles['hr-manager'].permissions.join(',')],
        );
        await client.query(
          `INSERT INTO app.company_invitations
             (id, company_id, email, role_code, token_digest, invited_by_membership_id, employee_id, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, statement_timestamp() + interval '1 hour')`,
          [
            randomUUID(),
            companyA,
            `${marker}-${role}@example.com`,
            role,
            digestSecurityToken(createOpaqueSecurityToken()),
            ownerMembershipA,
            role === 'employee' ? employeeA : null,
          ],
        );
      } finally {
        await client.query('ROLLBACK');
      }
    };
    try {
      await expect(attempt('administrator')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(attempt('payroll-manager')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(attempt('employee')).resolves.toBeUndefined();
    } finally {
      client.release();
    }
  });

  it('lets an HR Manager invite employees but not staff', async () => {
    const hr = await register(`${marker}-hr`);
    await reassignRole(migrator, hr.companyId, 'owner', 'hr-manager');
    const staff = await app.inject({
      method: 'POST',
      url: `/api/companies/${hr.companyId}/team/invitations`,
      headers: headersOf(hr.session),
      remoteAddress: nextAddress(),
      payload: { email: `${marker}-admin@example.com`, role: 'administrator' },
    });
    expect(staff.statusCode).toBe(403);
    await reassignRole(migrator, hr.companyId, 'hr-manager', 'owner');
  });

  it('rate-limits creating invitations', async () => {
    const from = '203.0.113.77';
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const response = await app.inject({
        method: 'POST',
        url: `/api/companies/${companyA}/team/invitations`,
        headers: headersOf(ownerA),
        remoteAddress: from,
        payload: {
          email: `${marker}-burst${i}@example.com`,
          role: 'accountant',
        },
      });
      statuses.push(response.statusCode);
      if (response.statusCode === 201)
        tokens.push(response.json<{ token: string }>().token);
    }
    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('limits sign-in per account across client addresses', async () => {
    const email = `${marker}-a@example.com`;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: nextAddress(),
        // Case and spacing variants count as the same account.
        payload: {
          email: i % 2 ? ` ${email.toUpperCase()}` : email,
          password: 'not the password at all',
        },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    // Unknown accounts get the same treatment, so the limit reveals nothing.
    const unknown = `${marker}-nobody@example.com`;
    let last = 0;
    for (let i = 0; i < 11; i++)
      last = (
        await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          remoteAddress: nextAddress(),
          payload: { email: unknown, password: 'not the password at all' },
        })
      ).statusCode;
    expect(last).toBe(429);
  });

  it('answers reset requests identically and keeps every token out of logs, audit and outbox params', async () => {
    const reset = (email: string) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/password-reset',
        remoteAddress: nextAddress(),
        payload: { email },
      });
    const known = await reset(`${marker}-b@example.com`);
    const unknown = await reset(`${marker}-unknown@example.com`);
    expect(known.statusCode).toBe(202);
    expect(unknown.statusCode).toBe(known.statusCode);
    expect(unknown.body).toBe(known.body);

    // Other suites may leave mail queued, so drain until ours has gone out.
    // (A running dev server shares this database and drains it too; stop it
    // while the integration suites run.)
    const resetTo = `${marker}-b@example.com`;
    for (
      let round = 0;
      round < 20 && !sender.sent.some((message) => message.to === resetTo);
      round++
    )
      await processEmailOutbox({ database, sender, keyring, environment }, 50);
    const resetMail = sender.sent.find((message) => message.to === resetTo);
    const resetToken = /#reset=([A-Za-z0-9_-]{43})/.exec(resetMail!.text)![1]!;
    tokens.push(resetToken);

    const audit = await migrator.query<{
      event_type: string;
      metadata: unknown;
    }>(
      `SELECT event_type, metadata FROM app.audit_events
       WHERE company_id = ANY($1::uuid[])
          OR (company_id IS NULL AND occurred_at > statement_timestamp() - interval '1 hour')`,
      [[companyA, companyB]],
    );
    const outbox = await migrator.query<{ params: unknown }>(
      'SELECT params FROM app.email_outbox WHERE company_id = ANY($1::uuid[]) OR company_id IS NULL',
      [[companyA, companyB]],
    );
    const stored = JSON.stringify([audit.rows, outbox.rows]);
    const written = logs.join('\n');
    expect(tokens.length).toBeGreaterThan(5);
    for (const token of tokens) {
      expect(stored).not.toContain(token);
      expect(written).not.toContain(token);
    }
    const types = new Set(audit.rows.map((row) => row.event_type));
    for (const expected of [
      'authentication.registration',
      'authentication.login',
      'authentication.password-reset-requested',
      'team.invitation-created',
      'team.employee-invited',
      'team.invitation-accepted',
      'team.invitation-number-rejected',
    ])
      expect(types, expected).toContain(expected);
  });
});
