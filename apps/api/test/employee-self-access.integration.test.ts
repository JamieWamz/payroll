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

/**
 * ADR 0017: an Employee-only member sees their own records and nothing about
 * anyone else, both through the API and directly in PostgreSQL.
 */
describe.runIf(url && migrationUrl)('employee self-access', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let runtime: Pool;
  const marker = `self-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  let companyId: string;
  let owner: Session;
  let employeeA: { id: string; employmentId: string };
  let employeeB: { id: string; employmentId: string };
  let memberA: Session;

  const headersOf = (session: Session) => ({
    cookie: session.cookie,
    'x-csrf-token': session.csrf,
  });
  const sessionOf = (response: {
    cookies: { name: string; value: string }[];
    json: () => { csrfToken: string };
  }): Session => ({
    cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    csrf: response.json().csrfToken,
  });

  async function createEmployee(number: string, givenName: string) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/employees`,
      headers: headersOf(owner),
      payload: {
        employeeNumber: number,
        employment: { positionTitle: 'Teacher', startsOn: '2026-01-01' },
        familyName: 'Fixture',
        givenName,
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json<{ id: string; employment: { id: string } }>();
    const salary = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/employments/${body.employment.id}/salaries`,
      headers: headersOf(owner),
      payload: { amount: '9000.00', startsOn: '2026-01-01' },
    });
    expect(salary.statusCode, salary.body).toBe(201);
    return { id: body.id, employmentId: body.employment.id };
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
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Self Access School',
        displayName: 'Fixture Owner',
        email: `${marker}-owner@example.com`,
        password,
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    companyId = registration.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
    owner = sessionOf(registration);

    employeeA = await createEmployee('SA-001', 'Alice');
    employeeB = await createEmployee('SA-002', 'Bwalya');
    await migrator.query(
      `INSERT INTO app.employee_payroll_details (company_id, employee_id, details)
       VALUES ($1, $2, '{"nrc":"100000/10/1"}'), ($1, $3, '{"nrc":"200000/20/1"}')`,
      [companyId, employeeA.id, employeeB.id],
    );

    const invitation = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/employees/${employeeA.id}/invitations`,
      headers: headersOf(owner),
      payload: { email: `${marker}-alice@example.com` },
    });
    expect(invitation.statusCode, invitation.body).toBe(201);
    const join = await app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      payload: {
        token: invitation.json<{ token: string }>().token,
        displayName: 'Alice Fixture',
        password,
        employeeNumber: 'SA-001',
      },
    });
    expect(join.statusCode, join.body).toBe(201);
    memberA = sessionOf(join);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
    await runtime?.end();
  });

  it('links the accepted invitation to the employee and shows only them', async () => {
    const me = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/me`,
      headers: { cookie: memberA.cookie },
    });
    expect(me.statusCode, me.body).toBe(200);
    expect(me.json()).toMatchObject({
      roles: ['employee'],
      permissions: [...standardRoles.employee.permissions].sort(),
      employee: {
        id: employeeA.id,
        employeeNumber: 'SA-001',
        givenName: 'Alice',
      },
    });

    const ownerMe = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/me`,
      headers: { cookie: owner.cookie },
    });
    expect(ownerMe.json()).toMatchObject({ roles: ['owner'], employee: null });
  });

  it('refuses company and other-employee routes', async () => {
    for (const path of [
      '/employees',
      `/employees/${employeeB.id}`,
      `/employees/${employeeA.id}`,
      `/employees/${employeeB.id}/payroll-details`,
      `/employments/${employeeB.employmentId}/compensation`,
      '/payroll-runs',
      '/statutory-configurations',
      '/team',
      '/setup',
    ]) {
      const response = await app.inject({
        method: 'GET',
        url: `/api/companies/${companyId}${path}`,
        headers: { cookie: memberA.cookie },
      });
      expect(response.statusCode, path).toBe(403);
    }
  });

  it('refuses a second invitation or login for the same employee', async () => {
    const again = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/employees/${employeeA.id}/invitations`,
      headers: headersOf(owner),
      payload: { email: `${marker}-alice-2@example.com` },
    });
    expect(again.statusCode).toBe(409);
  });

  it('limits rows to the caller’s own employee in PostgreSQL', async () => {
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT pg_catalog.set_config('app.current_company_id', $1, true),
                pg_catalog.set_config('app.current_permissions', $2, true),
                pg_catalog.set_config('app.current_employee_id', $3, true)`,
        [companyId, standardRoles.employee.permissions.join(','), employeeA.id],
      );
      const rows = async (sql: string) =>
        (await client.query<{ id: string }>(sql)).rows.map((row) => row.id);
      expect(await rows('SELECT id FROM app.employees')).toEqual([
        employeeA.id,
      ]);
      expect(
        await rows('SELECT employee_id AS id FROM app.employments'),
      ).toEqual([employeeA.id]);
      expect(
        await rows('SELECT employment_id AS id FROM app.salaries'),
      ).toEqual([employeeA.employmentId]);
      expect(
        await rows(
          'SELECT employee_id AS id FROM app.employee_payroll_details',
        ),
      ).toEqual([employeeA.id]);
      expect(await rows('SELECT id FROM app.payroll_runs')).toEqual([]);
      expect(await rows('SELECT id FROM app.statutory_configurations')).toEqual(
        [],
      );
      expect(await rows('SELECT id FROM app.company_invitations')).toEqual([]);
      await expect(
        client.query(
          "UPDATE app.employees SET given_name = 'Changed' WHERE id = $1",
          [employeeA.id],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await client.query('ROLLBACK');

      // With no permissions set at all, nothing is visible.
      await client.query('BEGIN');
      await client.query(
        "SELECT pg_catalog.set_config('app.current_company_id', $1, true)",
        [companyId],
      );
      expect(await rows('SELECT id FROM app.employees')).toEqual([]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('lets only invitation acceptance link a login to an employee', async () => {
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT pg_catalog.set_config('app.current_company_id', $1, true),
                pg_catalog.set_config('app.current_permissions', 'company.view,users.manage', true)`,
        [companyId],
      );
      await expect(
        client.query(
          'UPDATE app.company_memberships SET employee_id = $1 WHERE employee_id IS NULL',
          [employeeB.id],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
