import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

/**
 * Employee payslips (ADR 0017): an employee reads only their own finalized
 * payslips. Guessed ids, draft or approved runs, other employees and other
 * companies all look the same: not found.
 */
describe.runIf(url && migrationUrl)('employee payslips', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  const marker = `payslip-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  let address = 0;
  const nextAddress = () => `198.51.100.${(address++ % 250) + 1}`;
  let companyA: string;
  let companyB: string;
  let ownerA: Session;
  let employeeA1: Session;
  let a1: string;
  let a2: string;
  /** payroll_run_employees ids, by employee and month. */
  const lines: Record<string, string> = {};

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
  const read = (companyId: string, path: string, session: Session) =>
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
        companyName: `Telos Fixture ${code.slice(-1).toUpperCase()}`,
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

  async function linkEmployee(
    call: ApiCall,
    employeeId: string,
    employeeNumber: string,
  ) {
    const invitation = await call(
      'POST',
      `/employees/${employeeId}/invitations`,
      {
        email: `${marker}-${employeeNumber.toLowerCase()}@example.com`,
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
        employeeNumber,
      },
    });
    expect(join.statusCode, join.body).toBe(201);
    return sessionOf(join);
  }

  async function lineIds(companyId: string) {
    const rows = await migrator.query<{
      id: string;
      employee: string;
      code: string;
    }>(
      `SELECT line.id, line.employee_id::text AS employee, period.code
       FROM app.payroll_run_employees AS line
       JOIN app.payroll_runs AS run ON run.company_id = line.company_id AND run.id = line.payroll_run_id
       JOIN app.payroll_periods AS period ON period.company_id = run.company_id AND period.id = run.payroll_period_id
       WHERE line.company_id = $1`,
      [companyId],
    );
    for (const row of rows.rows) lines[`${row.employee}:${row.code}`] = row.id;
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

    const a = await register(`${marker}-a`);
    companyA = a.companyId;
    ownerA = a.session;
    const callA = caller(
      () => companyA,
      () => ownerA,
    );
    const { configurationId } = await preparePayrollCompany(callA, '2026');
    a1 = (
      await addPaidEmployee(callA, {
        employeeNumber: 'EP-001',
        givenName: 'Natasha',
        familyName: 'Mwila',
        salary: '10000.00',
        startsOn: '2026-01-01',
      })
    ).employeeId;
    a2 = (
      await addPaidEmployee(callA, {
        employeeNumber: 'EP-002',
        givenName: 'Kabwe',
        familyName: 'Phiri',
        salary: '14000.00',
        startsOn: '2026-01-01',
      })
    ).employeeId;
    await runPayroll(callA, {
      configurationId,
      code: 'JAN-2026',
      startsOn: '2026-01-01',
      endsOn: '2026-01-31',
      employeeIds: [a1, a2],
    });
    await runPayroll(callA, {
      configurationId,
      code: 'FEB-2026',
      startsOn: '2026-02-01',
      endsOn: '2026-02-28',
      employeeIds: [a1, a2],
      finalize: false,
    });
    employeeA1 = await linkEmployee(callA, a1, 'EP-001');
    await linkEmployee(callA, a2, 'EP-002');

    const b = await register(`${marker}-b`);
    companyB = b.companyId;
    const callB = caller(
      () => companyB,
      () => b.session,
    );
    const rulesB = await preparePayrollCompany(callB, '2026');
    const b1 = (
      await addPaidEmployee(callB, {
        employeeNumber: 'EP-900',
        givenName: 'Bwalya',
        familyName: 'Tembo',
        salary: '9000.00',
        startsOn: '2026-01-01',
      })
    ).employeeId;
    await runPayroll(callB, {
      configurationId: rulesB.configurationId,
      code: 'JAN-2026',
      startsOn: '2026-01-01',
      endsOn: '2026-01-31',
      employeeIds: [b1],
    });
    await lineIds(companyA);
    await lineIds(companyB);
    lines['b1'] = lines[`${b1}:JAN-2026`]!;
  }, 300_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
  });

  it('lists only the employee’s own finalized payslips', async () => {
    const response = await read(companyA, '/me/payslips', employeeA1);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const { items, years } = response.json<{
      items: { id: string; netPay: string }[];
      years: { year: string; grossPay: string; netPay: string }[];
    }>();
    expect(items).toEqual([
      expect.objectContaining({
        id: lines[`${a1}:JAN-2026`],
        periodStartsOn: '2026-01-01',
        periodEndsOn: '2026-01-31',
        paymentDate: '2026-01-31',
        grossPay: '11500.00',
      }),
    ]);
    // The tax year so far adds up the same payslips.
    expect(years).toEqual([
      expect.objectContaining({
        year: '2026',
        payslips: 1,
        grossPay: '11500.00',
        netPay: items[0]!.netPay,
      }),
    ]);
    expect(response.body).not.toMatch(/employer/i);
  });

  it('exports the employee’s own data for the Data Protection Act right of access', async () => {
    const response = await read(companyA, '/me/data-export', employeeA1);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['content-disposition']).toContain('my-data.json');
    const data = response.json<{
      employee: { employeeNumber: string };
      payslips: { id: string }[];
      employments: unknown[];
    }>();
    expect(data.payslips.map((p) => p.id)).toEqual([lines[`${a1}:JAN-2026`]]);
    expect(data.employments.length).toBeGreaterThan(0);
    // Nothing about anyone else.
    const other = (
      await migrator.query<{ number: string }>(
        'SELECT employee_number AS number FROM app.employees WHERE id = $1',
        [a2],
      )
    ).rows[0]!.number;
    expect(response.body).not.toContain(other);
    const audit = await migrator.query(
      `SELECT 1 FROM app.audit_events WHERE company_id = $1 AND event_type = 'employee.data-exported' AND target_id = $2`,
      [companyA, a1],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('shows the payslip detail without employer contributions or identifiers', async () => {
    const response = await read(
      companyA,
      `/me/payslips/${lines[`${a1}:JAN-2026`]}`,
      employeeA1,
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const payslip = response.json<Record<string, unknown>>();
    expect(payslip).toMatchObject({
      employee: { name: 'Natasha Mwila', employeeNumber: 'EP-001' },
      earnings: [{ code: 'BASE_SALARY', amount: '10000.00' }],
      allowances: [{ code: 'HOUSING', amount: '1500.00' }],
      otherDeductions: [{ code: 'STAFF_LOAN', amount: '200.00' }],
      grossPay: '11500.00',
    });
    expect(
      (payslip['statutoryDeductions'] as { code: string }[]).map((l) => l.code),
    ).toEqual(['PAYE', 'NAPSA', 'NHIMA']);
    const text = response.body;
    for (const hidden of [
      'EMPLOYER',
      'FIXTURE-NAPSA',
      '0000000000',
      'Fixture Bank',
    ])
      expect(text).not.toContain(hidden);
  });

  it('answers every payslip that isn’t theirs with the same not found', async () => {
    const own = lines[`${a1}:JAN-2026`]!;
    const notFound = await read(
      companyA,
      `/me/payslips/${randomUUID()}`,
      employeeA1,
    );
    expect(notFound.statusCode).toBe(404);
    for (const id of [
      lines[`${a2}:JAN-2026`]!, // a colleague's finalized payslip
      lines[`${a1}:FEB-2026`]!, // their own approved, unfinalized month
      lines['b1']!, // another company's payslip
    ]) {
      const response = await read(companyA, `/me/payslips/${id}`, employeeA1);
      expect(response.statusCode, id).toBe(404);
      expect(response.body).toBe(notFound.body);
    }
    expect(
      (await read(companyB, `/me/payslips/${lines['b1']}`, employeeA1))
        .statusCode,
    ).toBe(403);
    expect((await read(companyB, '/me/payslips', employeeA1)).statusCode).toBe(
      403,
    );
    expect(
      (await read(companyA, `/me/payslips/not-an-id`, employeeA1)).statusCode,
    ).toBe(400);
    expect(own).toBeTruthy();
  });

  it('takes the employee from the session, never the request', async () => {
    const response = await read(
      companyA,
      `/me/payslips?employeeId=${a2}`,
      employeeA1,
    );
    expect(response.statusCode).toBe(400);
  });

  it('gives a login with no employee record an empty list, not company payslips', async () => {
    // The Owner reads every line company-wide, so this proves the explicit
    // filter on the session's employee.
    const list = await read(companyA, '/me/payslips', ownerA);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toEqual({ items: [], years: [] });
    const detail = await read(
      companyA,
      `/me/payslips/${lines[`${a1}:JAN-2026`]}`,
      ownerA,
    );
    expect(detail.statusCode).toBe(404);

    // An Accountant reads payroll company-wide too, but has no payslips.
    const invitation = await caller(
      () => companyA,
      () => ownerA,
    )('POST', '/team/invitations', {
      email: `${marker}-accountant@example.com`,
      role: 'accountant',
    });
    expect(invitation.statusCode, invitation.body).toBe(201);
    const join = await app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      remoteAddress: nextAddress(),
      payload: {
        token: invitation.json<{ token: string }>().token,
        displayName: 'Fixture Accountant',
        password,
      },
    });
    expect(join.statusCode, join.body).toBe(201);
    const accountant = sessionOf(join);
    const own = await read(companyA, '/me/payslips', accountant);
    expect(own.statusCode, own.body).toBe(200);
    expect(own.json()).toEqual({ items: [], years: [] });
  });

  it('downloads the employee’s own payslip as a PDF, recorded in the audit log', async () => {
    const own = lines[`${a1}:JAN-2026`]!;
    const pdf = await read(companyA, `/me/payslips/${own}/pdf`, employeeA1);
    expect(pdf.statusCode, pdf.body).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['cache-control']).toBe('no-store');
    expect(pdf.headers['x-content-type-options']).toBe('nosniff');
    expect(pdf.headers['content-disposition']).toBe(
      'attachment; filename="payslip-2026-01.pdf"',
    );
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const audit = await migrator.query<{ metadata: unknown }>(
      `SELECT metadata FROM app.audit_events
       WHERE company_id = $1 AND event_type = 'payroll.document-downloaded' AND target_id = $2`,
      [companyA, own],
    );
    expect(audit.rows).toEqual([
      { metadata: { kind: 'own-payslip', format: 'pdf', employees: 1 } },
    ]);
  });

  it('refuses every PDF that isn’t the employee’s own finalized payslip', async () => {
    const notFound = await read(
      companyA,
      `/me/payslips/${randomUUID()}/pdf`,
      employeeA1,
    );
    expect(notFound.statusCode).toBe(404);
    for (const id of [
      lines[`${a2}:JAN-2026`]!,
      lines[`${a1}:FEB-2026`]!,
      lines['b1']!,
    ]) {
      const response = await read(
        companyA,
        `/me/payslips/${id}/pdf`,
        employeeA1,
      );
      expect(response.statusCode, id).toBe(404);
      expect(response.body).toBe(notFound.body);
    }
    expect(
      (await read(companyB, `/me/payslips/${lines['b1']}/pdf`, employeeA1))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await read(
          companyA,
          `/me/payslips/${lines[`${a1}:JAN-2026`]}/pdf`,
          ownerA,
        )
      ).statusCode,
    ).toBe(404);
  });

  it('tells employees their job and gives a year’s pay as one PDF', async () => {
    const me = await read(companyA, '/me', employeeA1);
    expect(me.statusCode, me.body).toBe(200);
    expect(me.json()).toMatchObject({
      job: { positionTitle: expect.any(String), startsOn: expect.any(String) },
    });
    const owner = await read(companyA, '/me', ownerA);
    expect(owner.json()).toMatchObject({ employee: null, job: null });

    const pdf = await read(companyA, '/me/pay-years/2026/pdf', employeeA1);
    expect(pdf.statusCode, pdf.body).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toBe(
      'attachment; filename="pay-summary-2026.pdf"',
    );
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const audit = await migrator.query<{ metadata: unknown }>(
      `SELECT metadata FROM app.audit_events
       WHERE company_id = $1 AND event_type = 'payroll.document-downloaded'
         AND metadata->>'kind' = 'own-pay-year'`,
      [companyA],
    );
    expect(audit.rows).toEqual([
      { metadata: { kind: 'own-pay-year', format: 'pdf', payslips: 1 } },
    ]);
    // No payslips that year, someone with no employee record, or a bad year.
    expect(
      (await read(companyA, '/me/pay-years/2025/pdf', employeeA1)).statusCode,
    ).toBe(404);
    expect(
      (await read(companyA, '/me/pay-years/2026/pdf', ownerA)).statusCode,
    ).toBe(404);
    expect(
      (await read(companyA, '/me/pay-years/26/pdf', employeeA1)).statusCode,
    ).toBe(400);
  });
});
