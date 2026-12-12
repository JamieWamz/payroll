import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { addPaidEmployee, type ApiCall } from './helpers/payroll-fixture.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const password = 'Correct horse battery staple 2026!';

interface Session {
  cookie: string;
  csrf: string;
}
interface MyLeave {
  balances: {
    code: string;
    entitlement: string | null;
    taken: string;
    pending: string;
    available: string | null;
  }[];
  requests: { id: string; status: string; days: string; version: number }[];
}

// ADR 0026. Fictional people, dates in 2026.
describe.runIf(url && migrationUrl)(
  'leave requests, approval and balances',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let migrator: Pool;
    let runtime: Pool;
    let companyId: string;
    let owner: Session;
    let hr: Session;
    let employee1: Session;
    let employee2: Session;
    let e1: string;
    let annual: string;
    let unpaid: string;
    const marker = `leave-${randomUUID().slice(0, 8)}`;
    let address = 0;
    const nextAddress = () => `198.51.100.${(address++ % 250) + 1}`;
    const email = (name: string) => `${marker}-${name}@example.com`;
    const sessionOf = (response: {
      cookies: { name: string; value: string }[];
      json: () => { csrfToken: string };
    }): Session => ({
      cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      csrf: response.json().csrfToken,
    });
    const as =
      (session: Session): ApiCall =>
      (method, path, payload) =>
        app.inject({
          method,
          url: `/api/companies/${companyId}${path}`,
          headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
          remoteAddress: nextAddress(),
          ...(payload ? { payload } : {}),
        });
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
    const myLeave = async (session: Session) =>
      (await as(session)('GET', '/me/leave?year=2026')).json<MyLeave>();
    const ask = (session: Session, body: Record<string, unknown>) =>
      as(session)('POST', '/me/leave/requests', body);
    const decide = (requestId: string, approve: boolean, version = 1) =>
      as(hr)('POST', `/leave-requests/${requestId}/decide`, {
        expectedVersion: version,
        approve,
        note: approve ? '' : 'Busy month',
      });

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
        remoteAddress: nextAddress(),
        payload: await withWorkspaceInvitation({
          companyCode: marker,
          companyName: 'Leave Fixture College',
          displayName: 'Fixture Owner',
          email: `${marker}@example.com`,
          password,
        }),
      });
      expect(registered.statusCode, registered.body).toBe(201);
      companyId = registered.json<{ companies: { id: string }[] }>()
        .companies[0]!.id;
      owner = sessionOf(registered);
      const people: string[] = [];
      for (const [number, given] of [
        ['L-001', 'Mwila'],
        ['L-002', 'Chanda'],
      ] as const)
        people.push(
          (
            await addPaidEmployee(as(owner), {
              employeeNumber: number,
              givenName: given,
              familyName: 'Fixture',
              salary: '7000.00',
              startsOn: '2026-01-01',
            })
          ).employeeId,
        );
      e1 = people[0]!;
      const hrInvite = await as(owner)('POST', '/team/invitations', {
        email: email('hr'),
        role: 'hr-manager',
      });
      expect(hrInvite.statusCode, hrInvite.body).toBe(201);
      hr = await join(hrInvite.json<{ token: string }>().token);
      const sessions: Session[] = [];
      for (const [index, number] of ['L-001', 'L-002'].entries()) {
        const invite = await as(owner)(
          'POST',
          `/employees/${people[index]}/invitations`,
          {
            email: email(number.toLowerCase()),
          },
        );
        expect(invite.statusCode, invite.body).toBe(201);
        sessions.push(
          await join(invite.json<{ token: string }>().token, number),
        );
      }
      [employee1, employee2] = sessions as [Session, Session];

      const created = await as(hr)('POST', '/leave-types', {
        code: 'annual',
        name: 'Annual leave',
        paid: true,
        entitlementDays: '24',
        accrual: 'yearly',
      });
      expect(created.statusCode, created.body).toBe(201);
      annual = created.json<{ id: string }>().id;
      unpaid = (
        await as(hr)('POST', '/leave-types', {
          code: 'UNPAID',
          name: 'Unpaid leave',
          paid: false,
          entitlementDays: null,
        })
      ).json<{ id: string }>().id;
    }, 300_000);

    afterAll(async () => {
      await runtime?.end();
      await migrator?.end();
      await app?.close();
    });

    it('lets an employee ask for leave on working days only, without overlaps', async () => {
      const response = await ask(employee1, {
        leaveTypeId: annual,
        startsOn: '2026-03-02',
        endsOn: '2026-03-08',
        reason: 'Family visit',
      });
      expect(response.statusCode, response.body).toBe(201);
      expect(response.json<{ days: string }>().days).toBe('5');
      expect(
        (
          await ask(employee1, {
            leaveTypeId: annual,
            startsOn: '2026-03-06',
            endsOn: '2026-03-10',
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await ask(employee1, {
            leaveTypeId: annual,
            startsOn: '2026-03-14',
            endsOn: '2026-03-15',
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await ask(employee1, {
            leaveTypeId: annual,
            startsOn: '2026-12-30',
            endsOn: '2027-01-02',
          })
        ).statusCode,
      ).toBe(400);
      const mine = await myLeave(employee1);
      expect(mine.balances.find((b) => b.code === 'ANNUAL')).toMatchObject({
        entitlement: '24',
        pending: '5',
        taken: '0',
        available: '24',
      });
      const outbox = await migrator.query(
        `SELECT 1 FROM app.email_outbox WHERE company_id = $1 AND template = 'leave-requested'`,
        [companyId],
      );
      expect(outbox.rowCount).toBeGreaterThan(0);
    });

    it('is approved by HR and counted as taken, with the employee told', async () => {
      const pending = (
        await as(hr)('GET', '/leave-requests?status=pending')
      ).json<{ items: { id: string; employeeNumber: string }[] }>();
      const request = pending.items.find((i) => i.employeeNumber === 'L-001')!;
      expect((await decide(request.id, true)).statusCode).toBe(204);
      expect((await decide(request.id, true, 2)).statusCode).toBe(409);
      expect(
        (await myLeave(employee1)).balances.find((b) => b.code === 'ANNUAL'),
      ).toMatchObject({ taken: '5', pending: '0', available: '19' });
      const membership = (
        await migrator.query<{ id: string }>(
          `SELECT requested_by_membership_id AS id FROM app.leave_requests WHERE id = $1`,
          [request.id],
        )
      ).rows[0]!.id;
      const told = await migrator.query(
        `SELECT 1 FROM app.notifications WHERE recipient_membership_id = $1 AND kind = 'leave.approved'`,
        [membership],
      );
      expect(told.rowCount).toBe(1);
    });

    it('refuses approval beyond the balance until HR adjusts it', async () => {
      const april = await ask(employee1, {
        leaveTypeId: annual,
        startsOn: '2026-04-01',
        endsOn: '2026-04-30',
      });
      expect(april.json<{ days: string }>().days).toBe('22');
      const id = april.json<{ id: string }>().id;
      const refused = await decide(id, true);
      expect(refused.statusCode).toBe(409);
      expect(refused.body).toContain('19 days');
      const adjusted = await as(hr)(
        'POST',
        `/employees/${e1}/leave-adjustments`,
        {
          leaveTypeId: annual,
          year: 2026,
          days: '3',
          reason: 'Carried over from 2025',
        },
      );
      expect(adjusted.statusCode, adjusted.body).toBe(201);
      expect((await decide(id, true)).statusCode).toBe(204);
      expect(
        (await myLeave(employee1)).balances.find((b) => b.code === 'ANNUAL'),
      ).toMatchObject({ available: '0' });
      // HR can cancel approved leave with a reason; the days come back.
      expect(
        (
          await as(hr)('POST', `/leave-requests/${id}/cancel`, {
            expectedVersion: 2,
            note: 'Trip called off',
          })
        ).statusCode,
      ).toBe(204);
      expect(
        (await myLeave(employee1)).balances.find((b) => b.code === 'ANNUAL'),
      ).toMatchObject({ available: '22' });
    });

    it('lets the employee withdraw a pending request, once', async () => {
      const may = await ask(employee1, {
        leaveTypeId: unpaid,
        startsOn: '2026-05-04',
        endsOn: '2026-05-04',
        halfDay: true,
      });
      expect(may.json<{ days: string }>().days).toBe('0.5');
      const id = may.json<{ id: string }>().id;
      const withdraw = () =>
        as(employee1)('POST', `/me/leave/requests/${id}/withdraw`, {
          expectedVersion: 1,
        });
      expect((await withdraw()).statusCode).toBe(204);
      expect((await withdraw()).statusCode).toBe(409);
    });

    it('keeps each person to their own leave and nobody approves their own', async () => {
      const other = await myLeave(employee2);
      expect(other.requests).toEqual([]);
      expect((await as(employee2)('GET', '/leave-requests')).statusCode).toBe(
        403,
      );
      expect(
        (await as(employee2)('GET', `/employees/${e1}/leave`)).statusCode,
      ).toBe(403);
      const own = (await myLeave(employee1)).requests[0]!;
      expect(
        (
          await as(employee1)('POST', `/leave-requests/${own.id}/decide`, {
            expectedVersion: own.version,
            approve: true,
          })
        ).statusCode,
      ).toBe(403);
      // At the database: an approver who is the employee is refused.
      const membership = (
        await migrator.query<{ id: string }>(
          `SELECT m.id FROM app.company_memberships m WHERE m.company_id = $1 AND m.employee_id = $2`,
          [companyId, e1],
        )
      ).rows[0]!.id;
      const pending = await ask(employee1, {
        leaveTypeId: unpaid,
        startsOn: '2026-06-01',
        endsOn: '2026-06-02',
      });
      const client = await runtime.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          `SELECT pg_catalog.set_config('app.current_company_id', $1, true),
                pg_catalog.set_config('app.current_permissions', 'leave.approve,leave.view', true),
                pg_catalog.set_config('app.current_membership_id', $2, true),
                pg_catalog.set_config('app.current_employee_id', $3, true)`,
          [companyId, membership, e1],
        );
        await expect(
          client.query(
            `UPDATE app.leave_requests SET status = 'approved', decided_by_membership_id = $2,
             decided_at = statement_timestamp(), version = version + 1 WHERE id = $1`,
            [pending.json<{ id: string }>().id, membership],
          ),
        ).rejects.toMatchObject({ code: '42501' });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      const events = await migrator.query<{ type: string }>(
        `SELECT DISTINCT event_type AS type FROM app.audit_events
       WHERE company_id = $1 AND event_type LIKE 'leave.%' ORDER BY 1`,
        [companyId],
      );
      expect(events.rows.map((r) => r.type)).toEqual([
        'leave.adjusted',
        'leave.approved',
        'leave.cancelled',
        'leave.requested',
        'leave.type-created',
        'leave.withdrawn',
      ]);
    });
  },
);
