import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { standardRoles } from '../src/modules/identity-access/domain/rbac.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

describe.runIf(url && migrationUrl)(
  'former employees and employee logins',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let migrator: Pool;
    let runtime: Pool;
    const marker = `logins-${randomUUID().slice(0, 8)}`;
    const password = 'Correct horse battery staple 2026!';
    let companyId: string;
    let owner: Session;
    let ownerMembership: string;
    let leaver: Session;
    let leaverMembership: string;
    let leaverId: string;
    let colleagueId: string;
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
    const get = (path: string, session: Session) =>
      app.inject({
        method: 'GET',
        url: `/api/companies/${companyId}${path}`,
        headers: { cookie: session.cookie },
      });
    const post = (
      path: string,
      session: Session,
      payload: Record<string, unknown> = {},
    ) =>
      app.inject({
        method: 'POST',
        url: `/api/companies/${companyId}${path}`,
        headers: headersOf(session),
        remoteAddress: nextAddress(),
        payload,
      });

    async function createEmployee(employeeNumber: string, givenName: string) {
      const response = await post('/employees', owner, {
        employeeNumber,
        givenName,
        familyName: 'Fixture',
        employment: { positionTitle: 'Teacher', startsOn: '2026-01-01' },
      });
      expect(response.statusCode, response.body).toBe(201);
      return response.json<{ id: string }>().id;
    }

    async function linkEmployee(
      employeeId: string,
      number: string,
      email: string,
    ) {
      const invitation = await post(
        `/employees/${employeeId}/invitations`,
        owner,
        {
          email,
        },
      );
      expect(invitation.statusCode, invitation.body).toBe(201);
      const join = await app.inject({
        method: 'POST',
        url: '/api/auth/join-company',
        remoteAddress: nextAddress(),
        payload: {
          token: invitation.json<{ token: string }>().token,
          displayName: 'Fixture Employee',
          password,
          employeeNumber: number,
        },
      });
      expect(join.statusCode, join.body).toBe(201);
      return {
        session: sessionOf(join),
        membershipId: join.json<{ companies: { membershipId: string }[] }>()
          .companies[0]!.membershipId,
      };
    }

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
      const registration = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: nextAddress(),
        payload: await withWorkspaceInvitation({
          companyCode: marker,
          companyName: 'Logins Fixture School',
          displayName: 'Fixture Owner',
          email: `${marker}-owner@example.com`,
          password,
        }),
      });
      expect(registration.statusCode, registration.body).toBe(201);
      companyId = registration.json<{ companies: { id: string }[] }>()
        .companies[0]!.id;
      ownerMembership = registration.json<{
        companies: { membershipId: string }[];
      }>().companies[0]!.membershipId;
      owner = sessionOf(registration);
      leaverId = await createEmployee('LOG-001', 'Mutale');
      colleagueId = await createEmployee('LOG-002', 'Chanda');
      const linked = await linkEmployee(
        leaverId,
        'LOG-001',
        `${marker}-leaver@example.com`,
      );
      leaver = linked.session;
      leaverMembership = linked.membershipId;
    }, 120_000);

    afterAll(async () => {
      await app?.close();
      await migrator?.end();
      await runtime?.end();
    });

    it('shows HR whether an employee has a login', async () => {
      const linked = await get(`/employees/${leaverId}/login`, owner);
      expect(linked.statusCode, linked.body).toBe(200);
      expect(linked.json()).toEqual({
        status: 'active',
        staff: false,
        invitationExpiresAt: null,
      });
      expect(
        (await get(`/employees/${colleagueId}/login`, owner)).json(),
      ).toMatchObject({
        status: 'none',
      });
      const invited = await post(
        `/employees/${colleagueId}/invitations`,
        owner,
        {
          email: `${marker}-colleague@example.com`,
        },
      );
      expect(invited.statusCode).toBe(201);
      expect(
        (await get(`/employees/${colleagueId}/login`, owner)).json(),
      ).toMatchObject({
        status: 'invited',
      });
      // An employee can't look at, or switch off, anyone's login.
      expect(
        (await get(`/employees/${colleagueId}/login`, leaver)).statusCode,
      ).toBe(403);
      expect(
        (await post(`/employees/${colleagueId}/login/disable`, leaver))
          .statusCode,
      ).toBe(403);
    });

    it('keeps a former employee’s read-only access to their own records', async () => {
      await migrator.query(
        `UPDATE app.employees SET status = 'archived', version = version + 1, updated_at = statement_timestamp()
       WHERE company_id = $1 AND id = $2`,
        [companyId, leaverId],
      );
      const me = await get('/me', leaver);
      expect(me.statusCode, me.body).toBe(200);
      const body = me.json<{
        employee: { id: string; status: string };
        permissions: string[];
      }>();
      expect(body.employee).toMatchObject({ id: leaverId, status: 'archived' });
      expect(body.permissions).toEqual([
        'self.payslips.view',
        'self.profile.view',
      ]);
      expect((await get('/notifications', leaver)).statusCode).toBe(403);
    });

    it('lets HR disable the login, once, with an audit record', async () => {
      const disabled = await post(
        `/employees/${leaverId}/login/disable`,
        owner,
      );
      expect(disabled.statusCode, disabled.body).toBe(200);
      expect(disabled.json()).toEqual({ status: 'disabled' });
      expect((await get('/me', leaver)).statusCode).toBe(403);
      expect(
        (await get(`/employees/${leaverId}/login`, owner)).json(),
      ).toMatchObject({
        status: 'disabled',
      });
      const again = await post(`/employees/${leaverId}/login/disable`, owner);
      expect(again.json()).toEqual({ status: 'disabled' });
      const audit = await migrator.query<{
        target_id: string;
        actor: string | null;
      }>(
        `SELECT target_id::text, actor_user_account_id::text AS actor FROM app.audit_events
       WHERE company_id = $1 AND event_type = 'team.employee-login-disabled'`,
        [companyId],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]!.target_id).toBe(leaverMembership);
      expect(audit.rows[0]!.actor).not.toBeNull();
    });

    it('revokes a waiting invitation, and leaves staff logins to Team', async () => {
      const revoked = await post(
        `/employees/${colleagueId}/login/disable`,
        owner,
      );
      expect(revoked.json()).toEqual({ status: 'none' });
      expect(
        (await get(`/employees/${colleagueId}/login`, owner)).json(),
      ).toMatchObject({
        status: 'none',
      });
      const staffEmployee = await createEmployee('LOG-003', 'Bupe');
      const staff = await linkEmployee(
        staffEmployee,
        'LOG-003',
        `${marker}-staff@example.com`,
      );
      const version = (
        await migrator.query<{ version: string }>(
          'SELECT version FROM app.company_memberships WHERE id = $1',
          [staff.membershipId],
        )
      ).rows[0]!.version;
      const promoted = await app.inject({
        method: 'PUT',
        url: `/api/companies/${companyId}/team/members/${staff.membershipId}/role`,
        headers: headersOf(owner),
        payload: { role: 'accountant', expectedVersion: Number(version) },
      });
      expect(promoted.statusCode, promoted.body).toBe(204);
      const refused = await post(
        `/employees/${staffEmployee}/login/disable`,
        owner,
      );
      expect(refused.statusCode).toBe(409);
      expect((await get('/me', staff.session)).statusCode).toBe(200);
    });

    it('shows members to the company only, and lets only users.manage change them', async () => {
      const client = await runtime.connect();
      const as = async (permissions: readonly string[], membership: string) => {
        await client.query(
          `SELECT pg_catalog.set_config('app.current_company_id', $1, true),
                pg_catalog.set_config('app.current_permissions', $2, true),
                pg_catalog.set_config('app.current_membership_id', $3, true)`,
          [companyId, permissions.join(','), membership],
        );
      };
      try {
        await client.query('BEGIN');
        await as(standardRoles.employee.permissions, leaverMembership);
        const own = await client.query<{ id: string }>(
          'SELECT id FROM app.company_memberships',
        );
        expect(own.rows.map((row) => row.id)).toEqual([leaverMembership]);
        await client.query('ROLLBACK');

        await client.query('BEGIN');
        await as(standardRoles['hr-manager'].permissions, ownerMembership);
        await expect(
          client.query(
            `UPDATE app.company_memberships SET status = 'suspended' WHERE id = $1`,
            [ownerMembership],
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    });
  },
);
