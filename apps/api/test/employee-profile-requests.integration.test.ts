import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { openDetails } from '../src/shared/security/sensitive-fields.js';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  addPaidEmployee,
  preparePayrollCompany,
  runPayroll,
  type ApiCall,
} from './helpers/payroll-fixture.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const testKeyring = createDataKeyring(
  `test:${Buffer.alloc(32, 7).toString('base64')}`,
);
const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

/**
 * Employee profile change requests (ADR 0020). An employee suggests changes
 * to their own contact details, next of kin and bank account; HR reviews
 * them. Negative cases first: nobody reaches another person's details or
 * requests, nobody reviews their own, and nothing an employee types changes
 * a live record until a reviewer approves it.
 */
describe.runIf(url && migrationUrl)('employee profile change requests', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let runtime: Pool;
  const marker = `profile-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  let address = 0;
  const nextAddress = () => `198.51.100.${(address++ % 250) + 1}`;
  let companyA: string;
  let companyB: string;
  let owner: Session;
  let ownerB: Session;
  let hr: Session;
  let accountant: Session;
  let manager: Session;
  let employee1: Session;
  let employee2: Session;
  let e1: string;
  let e2: string;
  let runId: string;
  const email = (name: string) => `${marker}-${name}@example.com`;

  const sessionOf = (response: {
    cookies: { name: string; value: string }[];
    json: () => { csrfToken: string };
  }): Session => ({
    cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    csrf: response.json().csrfToken,
  });
  const caller =
    (companyId: () => string, session: () => Session): ApiCall =>
    (method, path, payload) =>
      app.inject({
        method,
        url: `/api/companies/${companyId()}${path}`,
        headers: { cookie: session().cookie, 'x-csrf-token': session().csrf },
        remoteAddress: nextAddress(),
        ...(payload ? { payload } : {}),
      });
  const as = (session: Session, companyId = companyA) =>
    caller(
      () => companyId,
      () => session,
    );
  const get = (session: Session, path: string, companyId = companyA) =>
    app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie },
    });

  async function register(code: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: nextAddress(),
      payload: await withWorkspaceInvitation({
        companyCode: code,
        companyName: `Chisamba Fixture ${code.slice(-1).toUpperCase()}`,
        displayName: 'Fixture Owner',
        email: `${code}@example.com`,
        password,
      }),
    });
    expect(response.statusCode, response.body).toBe(201);
    return {
      companyId: response.json<{ companies: { id: string }[] }>().companies[0]!
        .id,
      session: sessionOf(response),
    };
  }

  async function join(token: string, employeeNumber?: string) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      remoteAddress: nextAddress(),
      payload: {
        token,
        displayName: 'Fixture Member',
        password,
        ...(employeeNumber ? { employeeNumber } : {}),
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    return sessionOf(response);
  }

  async function staff(role: string) {
    const invitation = await as(owner)('POST', '/team/invitations', {
      email: email(role),
      role,
    });
    expect(invitation.statusCode, invitation.body).toBe(201);
    return join(invitation.json<{ token: string }>().token);
  }

  async function linkEmployee(employeeId: string, employeeNumber: string) {
    const invitation = await as(owner)(
      'POST',
      `/employees/${employeeId}/invitations`,
      { email: email(employeeNumber.toLowerCase()) },
    );
    expect(invitation.statusCode, invitation.body).toBe(201);
    return join(invitation.json<{ token: string }>().token, employeeNumber);
  }

  async function membershipOf(address: string) {
    return (
      await migrator.query<{ id: string; employee: string | null }>(
        `SELECT membership.id, membership.employee_id::text AS employee
         FROM app.company_memberships AS membership
         JOIN app.user_accounts AS account ON account.id = membership.user_account_id
         WHERE membership.company_id = $1 AND account.email = $2`,
        [companyA, address],
      )
    ).rows[0]!;
  }

  async function suggest(
    session: Session,
    section: string,
    proposed: Record<string, string>,
    expected = 201,
  ) {
    const response = await as(session)('POST', '/me/profile/requests', {
      section,
      proposed,
    });
    expect(response.statusCode, response.body).toBe(expected);
    return response;
  }

  /** Runs a callback as the runtime role with an explicit tenant context. */
  async function asRuntime<T>(
    context: {
      permissions: readonly string[];
      membershipId?: string;
      employeeId?: string;
    },
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT pg_catalog.set_config('app.current_company_id', $1, true),
                pg_catalog.set_config('app.current_permissions', $2, true),
                pg_catalog.set_config('app.current_membership_id', $3, true),
                pg_catalog.set_config('app.current_employee_id', $4, true)`,
        [
          companyA,
          context.permissions.join(','),
          context.membershipId ?? '',
          context.employeeId ?? '',
        ],
      );
      return await work(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  const sqlError = async (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (error: { code?: string }) => error.code ?? 'error',
    );

  beforeAll(async () => {
    const environment = loadEnvironment({
      DATABASE_URL: url,
      NODE_ENV: 'test',
    });
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
      keyring: testKeyring,
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    runtime = new Pool({ connectionString: url, max: 1 });

    const a = await register(`${marker}-a`);
    companyA = a.companyId;
    owner = a.session;
    const { configurationId } = await preparePayrollCompany(as(owner), '2026');
    e1 = (
      await addPaidEmployee(as(owner), {
        employeeNumber: 'PR-001',
        givenName: 'Chanda',
        familyName: 'Banda',
        salary: '9000.00',
        startsOn: '2026-01-01',
        accountNumber: '1111222233',
      })
    ).employeeId;
    e2 = (
      await addPaidEmployee(as(owner), {
        employeeNumber: 'PR-002',
        givenName: 'Mutale',
        familyName: 'Zulu',
        salary: '8000.00',
        startsOn: '2026-01-01',
      })
    ).employeeId;
    // Approved but not finalized: an open run that includes employee 1.
    runId = (
      await runPayroll(as(owner), {
        configurationId,
        code: 'JAN-2026',
        startsOn: '2026-01-01',
        endsOn: '2026-01-31',
        employeeIds: [e1, e2],
        finalize: false,
      })
    ).runId;
    employee1 = await linkEmployee(e1, 'PR-001');
    employee2 = await linkEmployee(e2, 'PR-002');
    hr = await staff('hr-manager');
    accountant = await staff('accountant');
    manager = await staff('manager');

    const b = await register(`${marker}-b`);
    companyB = b.companyId;
    ownerB = b.session;
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
    await runtime?.end();
  });

  describe('what an employee can reach', () => {
    it('shows their own details with the account number masked', async () => {
      const response = await get(employee1, '/me/profile');
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      const profile = response.json<{
        linked: boolean;
        canSuggest: boolean;
        bank: { accountNumber: string; bankName: string };
      }>();
      expect(profile.linked).toBe(true);
      expect(profile.canSuggest).toBe(true);
      expect(profile.bank.accountNumber).toBe('•••• 2233');
      expect(response.body).not.toContain('1111222233');
    });

    it('says an unlinked Owner has no employee record', async () => {
      const response = await get(owner, '/me/profile');
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ linked: false });
      const create = await as(owner)('POST', '/me/profile/requests', {
        section: 'contact',
        proposed: { phone: '+260 970 000 001' },
      });
      expect(create.statusCode).toBe(404);
    });

    it('rejects an employee id in the request body', async () => {
      const response = await as(employee1)('POST', '/me/profile/requests', {
        section: 'contact',
        proposed: { phone: '+260 970 000 001' },
        employeeId: e2,
      });
      expect(response.statusCode).toBe(400);
      const nested = await as(employee1)('POST', '/me/profile/requests', {
        section: 'contact',
        proposed: { phone: '+260 970 000 001', employeeId: e2 },
      });
      expect(nested.statusCode).toBe(400);
    });

    it('validates each section without guessing', async () => {
      await suggest(employee1, 'bank', { bankName: 'Fixture Bank' }, 400);
      await suggest(
        employee1,
        'bank',
        {
          bankName: 'Fixture Bank',
          accountName: 'Chanda Banda',
          accountNumber: '12-34',
        },
        400,
      );
      await suggest(employee1, 'next_of_kin', { kin1Name: 'Only A Name' }, 400);
      await suggest(employee1, 'contact', {}, 400);
      await suggest(employee1, 'contact', { phone: '12' }, 400);
    });

    it('cannot see, withdraw or decide another employee’s request', async () => {
      const created = await suggest(employee1, 'contact', {
        phone: '+260 970 000 001',
        town: 'Kafue',
      });
      const id = created.json<{ id: string }>().id;
      const other = await get(employee2, '/me/profile');
      expect(other.body).not.toContain(id);
      expect(other.body).not.toContain('Kafue');
      expect(
        (await as(employee2)('POST', `/me/profile/requests/${id}/withdraw`, {}))
          .statusCode,
      ).toBe(404);
      for (const path of [
        `/profile-requests/${id}/approve`,
        `/profile-requests/${id}/reject`,
      ])
        expect(
          (await as(employee2)('POST', path, { note: 'x' })).statusCode,
        ).toBe(403);
      expect((await get(employee2, '/profile-requests')).statusCode).toBe(403);
      expect((await get(employee2, `/profile-requests/${id}`)).statusCode).toBe(
        403,
      );
      expect(
        (await get(employee2, `/employees/${e1}/contact-details`)).statusCode,
      ).toBe(403);
      // A second pending request in the same section is refused.
      await suggest(employee1, 'contact', { town: 'Lusaka' }, 409);
      // Clean up for the review tests below.
      expect(
        (await as(employee1)('POST', `/me/profile/requests/${id}/withdraw`, {}))
          .statusCode,
      ).toBe(200);
      expect(
        (await as(employee1)('POST', `/me/profile/requests/${id}/withdraw`, {}))
          .statusCode,
      ).toBe(404);
    });

    it('cannot write live records or other people’s requests directly', async () => {
      const own = await membershipOf(email('pr-001'));
      const employeeContext = {
        permissions: ['self.profile.view', 'self.profile.edit'],
        membershipId: own.id,
        employeeId: e1,
      };
      expect(
        await asRuntime(employeeContext, (client) =>
          sqlError(
            client.query(
              `INSERT INTO app.employee_contact_details (company_id, employee_id, phone)
               VALUES ($1, $2, '+260970000009')`,
              [companyA, e1],
            ),
          ),
        ),
      ).toBe('42501');
      expect(
        await asRuntime(employeeContext, (client) =>
          sqlError(
            client.query(
              `UPDATE app.employee_payroll_details SET details = details || '{"accountNumber":"999999"}'
               WHERE company_id = $1 AND employee_id = $2 RETURNING 1`,
              [companyA, e1],
            ),
          ),
        ),
      ).toBe('42501');
      // A request for someone else is refused: their employee row is not
      // visible (trigger) and the policy would refuse it anyway.
      expect(['42501', '23514']).toContain(
        await asRuntime(employeeContext, (client) =>
          sqlError(
            client.query(
              `INSERT INTO app.employee_profile_requests
                 (id, company_id, employee_id, section, proposed, requested_by_membership_id)
               VALUES ($1, $2, $3, 'contact', '{"town":"Ndola"}', $4)`,
              [randomUUID(), companyA, e2, own.id],
            ),
          ),
        ),
      );
      // A request in someone else's name fails the policy.
      const otherMembership = await membershipOf(email('pr-002'));
      expect(
        await asRuntime(employeeContext, (client) =>
          sqlError(
            client.query(
              `INSERT INTO app.employee_profile_requests
                 (id, company_id, employee_id, section, proposed, requested_by_membership_id)
               VALUES ($1, $2, $3, 'contact', '{"town":"Ndola"}', $4)`,
              [randomUUID(), companyA, e1, otherMembership.id],
            ),
          ),
        ),
      ).toBe('42501');
      // Decisions only go through the reviewed function.
      expect(
        await asRuntime(employeeContext, (client) =>
          sqlError(
            client.query(
              `UPDATE app.employee_profile_requests SET status = 'approved' WHERE company_id = $1`,
              [companyA],
            ),
          ),
        ),
      ).toBe('42501');
      expect(
        await asRuntime(employeeContext, (client) =>
          sqlError(
            client.query(
              'SELECT * FROM app.decide_profile_request($1, true, NULL)',
              [randomUUID()],
            ),
          ),
        ),
      ).toBe('42501');
      // Staff can see every employee, so only the policy stops them filing
      // a request for someone else.
      const hrMembership = await membershipOf(email('hr-manager'));
      expect(
        await asRuntime(
          {
            permissions: [
              'company.view',
              'employee.view',
              'employee.edit',
              'employee.sensitive.view',
              'self.profile.view',
              'self.profile.edit',
            ],
            membershipId: hrMembership.id,
          },
          (client) =>
            sqlError(
              client.query(
                `INSERT INTO app.employee_profile_requests
                   (id, company_id, employee_id, section, proposed, requested_by_membership_id)
                 VALUES ($1, $2, $3, 'contact', '{"town":"Ndola"}', $4)`,
                [randomUUID(), companyA, e2, hrMembership.id],
              ),
            ),
        ),
      ).toBe('42501');
      // The database sets the time a request was made.
      const created = await asRuntime(employeeContext, (client) =>
        client.query<{ future: boolean }>(
          `INSERT INTO app.employee_profile_requests
             (id, company_id, employee_id, section, proposed, requested_by_membership_id, created_at)
           VALUES ($1, $2, $3, 'next_of_kin', '{"kin1Name":"A B"}', $4, now() + interval '10 years')
           RETURNING created_at > now() + interval '1 minute' AS future`,
          [randomUUID(), companyA, e1, own.id],
        ),
      );
      expect(created.rows[0]!.future).toBe(false);
      // Bank proposals need every field and a 5–20 digit account number.
      for (const proposed of [
        '{"accountNumber":"1234567890"}',
        '{"bankName":"B","branchCode":"","accountName":"A B","accountNumber":"12-34"}',
      ])
        expect(
          await asRuntime(employeeContext, (client) =>
            sqlError(
              client.query(
                `INSERT INTO app.employee_profile_requests
                   (id, company_id, employee_id, section, proposed, requested_by_membership_id)
                 VALUES ($1, $2, $3, 'bank', $4::jsonb, $5)`,
                [randomUUID(), companyA, e1, proposed, own.id],
              ),
            ),
          ),
        ).toBe('23514');
      // Field names and types are checked by the database too.
      expect(
        await asRuntime(employeeContext, (client) =>
          sqlError(
            client.query(
              `INSERT INTO app.employee_profile_requests
                 (id, company_id, employee_id, section, proposed, requested_by_membership_id)
               VALUES ($1, $2, $3, 'contact', '{"nrc":"123456/10/1"}', $4)`,
              [randomUUID(), companyA, e1, own.id],
            ),
          ),
        ),
      ).toBe('23514');
    });
  });

  describe('review', () => {
    let contactId: string;

    it('tells reviewers without personal values in notifications or email', async () => {
      const since = (
        await migrator.query<{ now: string }>(
          'SELECT clock_timestamp()::text AS now',
        )
      ).rows[0]!.now;
      const created = await suggest(employee1, 'contact', {
        phone: '+260 970 000 002',
        personalEmail: 'Chanda.Fixture@Example.com',
        address: 'Plot 1 Fixture Road',
        town: 'Kafue',
        province: 'Lusaka',
      });
      contactId = created.json<{ id: string }>().id;
      const notifications = await migrator.query<{
        params: Record<string, string>;
        recipient: string;
      }>(
        `SELECT params, recipient_membership_id::text AS recipient FROM app.notifications
         WHERE company_id = $1 AND kind = 'profile.change-requested' AND params->>'requestId' = $2`,
        [companyA, contactId],
      );
      const reviewers = [
        (await membershipOf(`${marker}-a@example.com`)).id,
        (await membershipOf(email('hr-manager'))).id,
      ].sort();
      expect(notifications.rows.map((row) => row.recipient).sort()).toEqual(
        reviewers,
      );
      for (const row of notifications.rows)
        expect(row.params).toEqual({
          requestId: contactId,
          section: 'contact',
        });
      const emails = await migrator.query<{
        to_address: string;
        params: Record<string, string>;
      }>(
        `SELECT to_address, params FROM app.email_outbox
         WHERE company_id = $1 AND template = 'profile-change-requested'
           AND created_at >= $2::timestamptz`,
        [companyA, since],
      );
      expect(emails.rows.map((row) => row.to_address).sort()).toEqual(
        [`${marker}-a@example.com`, email('hr-manager')].sort(),
      );
      for (const row of emails.rows) {
        expect(Object.keys(row.params).sort()).toEqual([
          'companyName',
          'section',
        ]);
        expect(JSON.stringify(row.params)).not.toMatch(
          /Kafue|970|Fixture Road/,
        );
      }
    });

    it('keeps the queue and the values from Managers, Accountants and other companies', async () => {
      for (const session of [manager, accountant]) {
        expect((await get(session, '/profile-requests')).statusCode).toBe(403);
        expect(
          (
            await as(session)(
              'POST',
              `/profile-requests/${contactId}/approve`,
              {},
            )
          ).statusCode,
        ).toBe(403);
      }
      expect(
        (await get(accountant, `/employees/${e1}/contact-details`)).statusCode,
      ).toBe(403);
      const elsewhere = await as(ownerB, companyB)(
        'POST',
        `/profile-requests/${contactId}/approve`,
        { expectedVersion: 0 },
      );
      expect(elsewhere.statusCode).toBe(404);
      expect(
        (await get(ownerB, `/profile-requests/${contactId}`, companyB))
          .statusCode,
      ).toBe(404);
    });

    it('shows HR the queue, then current and proposed values, audited', async () => {
      const queue = await get(hr, '/profile-requests');
      expect(queue.statusCode, queue.body).toBe(200);
      const items = queue.json<{ items: { id: string }[] }>().items;
      expect(items.map((item) => item.id)).toContain(contactId);
      expect(queue.body).not.toContain('Kafue');
      const detail = await get(hr, `/profile-requests/${contactId}`);
      expect(detail.statusCode, detail.body).toBe(200);
      expect(detail.json()).toMatchObject({
        section: 'contact',
        current: { town: '' },
        proposed: {
          town: 'Kafue',
          personalEmail: 'chanda.fixture@example.com',
        },
        ownRequest: false,
      });
      const audit = await migrator.query(
        `SELECT 1 FROM app.audit_events WHERE company_id = $1
           AND event_type = 'employee.contact-details-viewed' AND target_id = $2`,
        [companyA, e1],
      );
      expect(audit.rows.length).toBeGreaterThan(0);
    });

    it('needs a reason to reject, and a decided request never changes', async () => {
      expect(
        (await as(hr)('POST', `/profile-requests/${contactId}/reject`, {}))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await as(hr)('POST', `/profile-requests/${contactId}/reject`, {
            note: '   ',
          })
        ).statusCode,
      ).toBe(400);
      const rejected = await as(hr)(
        'POST',
        `/profile-requests/${contactId}/reject`,
        { note: 'Please give your full address.' },
      );
      expect(rejected.statusCode, rejected.body).toBe(200);
      expect(
        (
          await as(owner)('POST', `/profile-requests/${contactId}/approve`, {
            expectedVersion: 0,
          })
        ).statusCode,
      ).toBe(409);
      const profile = await get(employee1, '/me/profile');
      expect(profile.json()).toMatchObject({
        contact: { town: '' },
        requests: expect.arrayContaining([
          expect.objectContaining({
            id: contactId,
            status: 'rejected',
            reviewNote: 'Please give your full address.',
          }),
        ]),
      });
      const migratorError = await migrator
        .query(
          `UPDATE app.employee_profile_requests SET status = 'approved' WHERE id = $1`,
          [contactId],
        )
        .then(
          () => null,
          (error: { code?: string }) => error.code,
        );
      expect(migratorError).toBe('55000');
    });

    it('applies an approved change and tells the employee', async () => {
      const created = await suggest(employee1, 'next_of_kin', {
        kin1Name: 'Mwila Banda',
        kin1Relationship: 'Sister',
        kin1Phone: '+260 960 000 003',
      });
      const id = created.json<{ id: string }>().id;
      expect(
        (await as(hr)('POST', `/profile-requests/${id}/approve`, {}))
          .statusCode,
      ).toBe(400);
      const approved = await as(hr)('POST', `/profile-requests/${id}/approve`, {
        expectedVersion: 0,
      });
      expect(approved.statusCode, approved.body).toBe(200);
      const profile = await get(employee1, '/me/profile');
      expect(profile.json()).toMatchObject({
        nextOfKin: { kin1Name: 'Mwila Banda', kin2Name: '' },
      });
      const notified = await migrator.query(
        `SELECT 1 FROM app.notifications AS n
         JOIN app.company_memberships AS m ON m.id = n.recipient_membership_id
         WHERE n.company_id = $1 AND n.kind = 'profile.change-approved' AND m.employee_id = $2`,
        [companyA, e1],
      );
      expect(notified.rows.length).toBe(1);
      const contact = await get(hr, `/employees/${e1}/contact-details`);
      expect(contact.statusCode).toBe(200);
      expect(contact.json()).toMatchObject({
        nextOfKin: { kin1Relationship: 'Sister' },
      });
    });
  });

  describe('bank changes', () => {
    let bankId: string;

    it('alerts the employee’s sign-in address when one is requested', async () => {
      const created = await suggest(employee1, 'bank', {
        bankName: 'Second Fixture Bank',
        branchCode: '0042',
        accountName: 'Chanda Banda',
        accountNumber: '5555666677',
      });
      bankId = created.json<{ id: string }>().id;
      expect(created.json()).toMatchObject({
        proposed: { accountNumber: '•••• 6677' },
      });
      const alerts = await migrator.query<{ params: Record<string, string> }>(
        `SELECT params FROM app.email_outbox
         WHERE company_id = $1 AND template = 'profile-bank-change-alert' AND to_address = $2`,
        [companyA, email('pr-001')],
      );
      expect(alerts.rows.map((row) => row.params['event'])).toEqual([
        'requested',
      ]);
    });

    it('is invisible to a reviewer without access to bank details', async () => {
      const hrMembership = await membershipOf(email('hr-manager'));
      const narrow = {
        permissions: ['company.view', 'employee.view', 'employee.edit'],
        membershipId: hrMembership.id,
      };
      const seen = await asRuntime(narrow, (client) =>
        client.query(
          `SELECT id FROM app.employee_profile_requests WHERE company_id = $1 AND section = 'bank'`,
          [companyA],
        ),
      );
      expect(seen.rows).toEqual([]);
      expect(
        await asRuntime(narrow, (client) =>
          sqlError(
            client.query(
              'SELECT * FROM app.decide_profile_request($1, true, NULL)',
              [bankId],
            ),
          ),
        ),
      ).toBe('P0002');
    });

    it('cannot be approved by the person who asked for it, even with every permission', async () => {
      const own = await membershipOf(email('pr-001'));
      expect(
        await asRuntime(
          {
            permissions: [
              'employee.edit',
              'employee.sensitive.view',
              'self.profile.edit',
            ],
            membershipId: own.id,
            employeeId: e1,
          },
          (client) =>
            sqlError(
              client.query(
                'SELECT * FROM app.decide_profile_request($1, true, NULL)',
                [bankId],
              ),
            ),
        ),
      ).toBe('42501');
      // Nor by a reviewer whose own details it changes.
      const hrMembership = await membershipOf(email('hr-manager'));
      expect(
        await asRuntime(
          {
            permissions: ['employee.edit', 'employee.sensitive.view'],
            membershipId: hrMembership.id,
            employeeId: e1,
          },
          (client) =>
            sqlError(
              client.query(
                'SELECT * FROM app.decide_profile_request($1, true, NULL)',
                [bankId],
              ),
            ),
        ),
      ).toBe('42501');
    });

    it('makes the open run stale when approved, so it cannot be finalized', async () => {
      const before = (
        await migrator.query<{ version: number }>(
          'SELECT version FROM app.employee_payroll_details WHERE company_id = $1 AND employee_id = $2',
          [companyA, e1],
        )
      ).rows[0]!.version;
      const detail = await get(owner, `/profile-requests/${bankId}`);
      expect(detail.json()).toMatchObject({ openRuns: 1, version: before });
      // Only what the reviewer saw: a stale version is refused.
      const stale = await as(owner)(
        'POST',
        `/profile-requests/${bankId}/approve`,
        { expectedVersion: before - 1 },
      );
      expect(stale.statusCode).toBe(409);
      expect(stale.json<{ message: string }>().message).toMatch(
        /changed after you opened/,
      );
      const approved = await as(owner)(
        'POST',
        `/profile-requests/${bankId}/approve`,
        { expectedVersion: before },
      );
      expect(approved.statusCode, approved.body).toBe(200);
      expect(approved.json()).toEqual({ status: 'approved', openRuns: 1 });
      const after = await migrator.query<{
        version: number;
        details: Record<string, string>;
      }>(
        'SELECT version, details FROM app.employee_payroll_details WHERE company_id = $1 AND employee_id = $2',
        [companyA, e1],
      );
      expect(after.rows[0]!.version).toBe(before + 1);
      expect(openDetails(testKeyring, after.rows[0]!.details)).toMatchObject({
        bankName: 'Second Fixture Bank',
        accountNumber: '5555666677',
        bankCode: '',
        tpin: expect.any(String),
      });
      const finalize = await as(owner)(
        'POST',
        `/payroll-runs/${runId}/finalize`,
        { expectedVersion: 3, confirmed: true },
      );
      expect(finalize.statusCode, finalize.body).toBe(409);
      expect(finalize.json<{ message: string }>().message).toMatch(
        /changed\. Recalculate/,
      );
      const alerts = await migrator.query<{ params: Record<string, string> }>(
        `SELECT params FROM app.email_outbox
         WHERE company_id = $1 AND template = 'profile-bank-change-alert' AND to_address = $2
         ORDER BY created_at`,
        [companyA, email('pr-001')],
      );
      expect(alerts.rows.map((row) => row.params['event'])).toEqual([
        'requested',
        'approved',
      ]);
    });
  });

  it('stops former employees from suggesting changes, but not from reading', async () => {
    const pending = (
      await suggest(employee2, 'contact', { town: 'Ndola' })
    ).json<{ id: string }>().id;
    await migrator.query(
      `UPDATE app.employees SET status = 'archived', version = version + 1 WHERE company_id = $1 AND id = $2`,
      [companyA, e2],
    );
    const create = await as(employee2)('POST', '/me/profile/requests', {
      section: 'contact',
      proposed: { town: 'Ndola' },
    });
    expect(create.statusCode).toBe(403);
    const profile = await get(employee2, '/me/profile');
    expect(profile.statusCode).toBe(200);
    expect(profile.json()).toMatchObject({ linked: true, canSuggest: false });
    // Archiving withdrew the pending request, so nobody can approve it.
    expect(profile.json()).toMatchObject({
      requests: [expect.objectContaining({ id: pending, status: 'withdrawn' })],
    });
    expect(
      (
        await as(hr)('POST', `/profile-requests/${pending}/approve`, {
          expectedVersion: 0,
        })
      ).statusCode,
    ).toBe(409);
  });

  it('withdraws a pending change when the login that made it is disabled', async () => {
    const pending = (
      await suggest(employee1, 'bank', {
        bankName: 'Attacker Fixture Bank',
        accountName: 'Chanda Banda',
        accountNumber: '9999000011',
      })
    ).json<{ id: string }>().id;
    const own = await membershipOf(email('pr-001'));
    // HR disables the login (the reviewed function suspends the membership).
    const disabled = await as(owner)(
      'POST',
      `/employees/${e1}/login/disable`,
      {},
    );
    expect(disabled.statusCode, disabled.body).toBe(200);
    const status = await migrator.query<{ status: string }>(
      'SELECT status FROM app.employee_profile_requests WHERE id = $1',
      [pending],
    );
    expect(status.rows[0]!.status).toBe('withdrawn');
    // A request from a suspended login is refused even if it were pending.
    const orphan = randomUUID();
    await migrator.query(
      `INSERT INTO app.employee_profile_requests
         (id, company_id, employee_id, section, proposed, requested_by_membership_id)
       VALUES ($1, $2, $3, 'bank', '{"bankName":"Attacker Fixture Bank","branchCode":"","accountName":"Chanda Banda","accountNumber":"9999000011"}', $4)`,
      [orphan, companyA, e1, own.id],
    );
    const version = (await get(owner, `/profile-requests/${orphan}`)).json<{
      version: number;
    }>().version;
    const refused = await as(owner)(
      'POST',
      `/profile-requests/${orphan}/approve`,
      { expectedVersion: version },
    );
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toMatch(
      /no longer active/,
    );
    const details = await migrator.query<{ details: Record<string, string> }>(
      'SELECT details FROM app.employee_payroll_details WHERE company_id = $1 AND employee_id = $2',
      [companyA, e1],
    );
    expect(
      openDetails(testKeyring, details.rows[0]!.details)['accountNumber'],
    ).toBe('5555666677');
  });

  it('writes each step to the audit log with the section only', async () => {
    const events = await migrator.query<{
      event_type: string;
      metadata: Record<string, unknown>;
    }>(
      `SELECT event_type, metadata FROM app.audit_events
       WHERE company_id = $1 AND event_type LIKE 'employee.profile-change-%'`,
      [companyA],
    );
    expect(new Set(events.rows.map((row) => row.event_type))).toEqual(
      new Set([
        'employee.profile-change-requested',
        'employee.profile-change-withdrawn',
        'employee.profile-change-rejected',
        'employee.profile-change-approved',
      ]),
    );
    for (const row of events.rows)
      expect(JSON.stringify(row.metadata)).not.toMatch(
        /Kafue|5555666677|Mwila|970/,
      );
  });
});
