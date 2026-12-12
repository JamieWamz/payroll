import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { reassignRole } from './helpers/roles.js';
import { testStatutoryConfiguration } from './helpers/test-statutory-configuration.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
interface Spec {
  number: string;
  startsOn: string;
  endsOn?: string;
  salaries: { amount: string; startsOn: string; endsOn?: string }[];
  components?: {
    code: string;
    kind: 'allowance' | 'deduction';
    amount: string;
    startsOn: string;
    endsOn?: string;
  }[];
  archive?: boolean;
}

/**
 * ADR 0018 through the HTTP API: starters, leavers and pay changes inside
 * April 2026 (30 calendar days, 22 weekdays) are prorated, pinned into the
 * snapshot and payslip, and the company setting is part of the review.
 */
describe.runIf(url && migrationUrl)('partial-month proration', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let companyId: string;
  let session: { cookie: string; csrf: string };
  let configurationId: string;
  let periodId: string;
  const marker = `prorate-${randomUUID().slice(0, 8)}`;
  let address = 0;
  const ids: Record<string, string> = {};
  const call = (method: Method, path: string, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
      remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
      ...(payload ? { payload: payload as Record<string, unknown> } : {}),
    });
  const ok = async (
    method: Method,
    path: string,
    payload: unknown,
    status: number,
  ) => {
    const response = await call(method, path, payload);
    expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(
      status,
    );
    return response;
  };
  const createRun = async (numbers: string[]) =>
    (
      await ok(
        'POST',
        '/payroll-runs',
        {
          payrollPeriodId: periodId,
          statutoryConfigurationId: configurationId,
          employeeIds: numbers.map((n) => ids[n]!),
        },
        201,
      )
    ).json<{ id: string }>().id;
  const cancel = (runId: string, expectedVersion: number) =>
    ok(
      'POST',
      `/payroll-runs/${runId}/cancel`,
      { expectedVersion, reason: 'Test run' },
      200,
    );

  const people: Spec[] = [
    {
      number: 'P-001',
      startsOn: '2026-04-01',
      salaries: [{ amount: '9000.00', startsOn: '2026-04-01' }],
    },
    {
      number: 'P-002',
      startsOn: '2026-04-13',
      salaries: [{ amount: '12000.00', startsOn: '2026-04-13' }],
      components: [
        {
          code: 'HOUSING',
          kind: 'allowance',
          amount: '1500.00',
          startsOn: '2026-04-13',
        },
      ],
    },
    {
      number: 'P-003',
      startsOn: '2026-04-01',
      endsOn: '2026-04-10',
      salaries: [
        { amount: '6000.00', startsOn: '2026-04-01', endsOn: '2026-04-10' },
      ],
      archive: true,
    },
    {
      number: 'P-004',
      startsOn: '2026-04-01',
      salaries: [
        { amount: '10000.00', startsOn: '2026-04-01', endsOn: '2026-04-15' },
        { amount: '13000.00', startsOn: '2026-04-16' },
      ],
      components: [
        {
          code: 'STAFF_LOAN',
          kind: 'deduction',
          amount: '300.00',
          startsOn: '2026-04-01',
          endsOn: '2026-04-20',
        },
      ],
    },
    {
      // Saturday and Sunday only.
      number: 'P-005',
      startsOn: '2026-04-25',
      endsOn: '2026-04-26',
      salaries: [
        { amount: '3000.00', startsOn: '2026-04-25', endsOn: '2026-04-26' },
      ],
    },
    {
      // Joined in February; no opening balances and no payroll since.
      number: 'P-006',
      startsOn: '2026-02-01',
      salaries: [{ amount: '5000.00', startsOn: '2026-02-01' }],
    },
    {
      // Salary only from the 10th although employed from the 1st.
      number: 'P-007',
      startsOn: '2026-04-01',
      salaries: [{ amount: '5000.00', startsOn: '2026-04-10' }],
    },
  ];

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
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.253',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Proration Fixture School',
        displayName: 'Fixture Owner',
        email: `${marker}@example.com`,
        password: 'Correct horse battery staple 2026!',
      }),
    });
    expect(registered.statusCode, registered.body).toBe(201);
    companyId = registered.json<{ companies: { id: string }[] }>().companies[0]!
      .id;
    session = {
      cookie: registered.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      csrf: registered.json<{ csrfToken: string }>().csrfToken,
    };
    await ok(
      'PUT',
      '/payroll-settings',
      {
        expectedVersion: 0,
        details: {
          tpin: '1000000000',
          napsaNumber: 'EMPLOYER-NAPSA',
          nhimaNumber: 'EMPLOYER-NHIMA',
        },
      },
      200,
    );
    const rules = testStatutoryConfiguration('TEST-2026', '2026');
    configurationId = (
      await ok(
        'POST',
        '/statutory-configurations',
        {
          ...rules,
          parameters: {
            ...rules.parameters,
            componentTreatments: {
              ...rules.parameters.componentTreatments,
              HOUSING: {
                paye: 'taxable',
                napsa: 'included',
                nhima: 'excluded',
              },
            },
          },
        },
        201,
      )
    ).json<{ id: string }>().id;
    await ok(
      'POST',
      `/statutory-configurations/${configurationId}/verify`,
      { expectedRowVersion: 1, evidenceAttestation: true },
      200,
    );
    for (const person of people) {
      const created = (
        await ok(
          'POST',
          '/employees',
          {
            employeeNumber: person.number,
            givenName: person.number.replace('-', ''),
            familyName: 'Fixture',
            employment: {
              positionTitle: 'Teacher',
              startsOn: person.startsOn,
              ...(person.endsOn ? { endsOn: person.endsOn } : {}),
            },
          },
          201,
        )
      ).json<{ id: string; version: number; employment: { id: string } }>();
      ids[person.number] = created.id;
      const employment = `/employments/${created.employment.id}`;
      for (const salary of person.salaries)
        await ok('POST', `${employment}/salaries`, salary, 201);
      for (const component of person.components ?? [])
        await ok(
          'POST',
          `${employment}/components`,
          { ...component, name: component.code },
          201,
        );
      await ok(
        'PUT',
        `/employees/${created.id}/payroll-details`,
        {
          expectedVersion: 0,
          details: {
            tpin: `30000${person.number.replace(/\D/g, '').padStart(5, '0')}`,
            napsaNumber: `NAPSA-${person.number}`,
            nhimaNumber: `NHIMA-${person.number}`,
            // New starters this tax year state their earlier employment
            // explicitly; zero here means "none". P-006 records nothing.
            ...(person.number === 'P-006'
              ? {}
              : {
                  openingAsOf: '2026-03-31',
                  openingTaxableIncome: '0.00',
                  openingPaye: '0.00',
                }),
          },
        },
        200,
      );
      if (person.archive)
        await ok(
          'PATCH',
          `/employees/${created.id}`,
          { expectedVersion: Number(created.version ?? 1), status: 'archived' },
          200,
        );
    }
    periodId = (
      await ok(
        'POST',
        '/payroll-periods',
        {
          code: 'APR-2026',
          startsOn: '2026-04-01',
          endsOn: '2026-04-30',
          paymentDate: '2026-04-30',
        },
        201,
      )
    ).json<{ id: string }>().id;
  }, 300_000);

  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  it('defaults to calendar days and changes the method with CSRF, version and audit', async () => {
    const initial = await ok('GET', '/payroll-policy', undefined, 200);
    expect(initial.headers['cache-control']).toBe('no-store');
    expect(initial.json()).toMatchObject({
      prorationMethod: 'calendar-days',
      version: 0,
    });
    await ok(
      'PUT',
      '/payroll-policy',
      { expectedVersion: 0, prorationMethod: 'hours' },
      400,
    );
    const noCsrf = await app.inject({
      method: 'PUT',
      url: `/api/companies/${companyId}/payroll-policy`,
      headers: { cookie: session.cookie },
      payload: { expectedVersion: 0, prorationMethod: 'working-days' },
    });
    expect(noCsrf.statusCode).toBe(403);
    const saved = await ok(
      'PUT',
      '/payroll-policy',
      { expectedVersion: 0, prorationMethod: 'working-days' },
      200,
    );
    expect(saved.json()).toMatchObject({
      prorationMethod: 'working-days',
      version: 1,
    });
    await ok(
      'PUT',
      '/payroll-policy',
      { expectedVersion: 0, prorationMethod: 'calendar-days' },
      409,
    );
    const audit = await migrator.query<{ metadata: Record<string, string> }>(
      `SELECT metadata FROM app.audit_events WHERE company_id = $1 AND event_type = 'payroll.policy-updated'`,
      [companyId],
    );
    expect(audit.rows.map((r) => r.metadata)).toEqual([
      { proration_method: 'working-days' },
    ]);
  });

  it('refuses employees with nothing to pay or missing salary days, with a reason', async () => {
    const weekendOnly = await createRun(['P-005']);
    const refused = await call(
      'POST',
      `/payroll-runs/${weekendOnly}/calculate`,
      { expectedVersion: 1 },
    );
    expect(refused.statusCode).toBe(400);
    expect(refused.json<{ message: string }>().message).toContain(
      'P-005: the employment covers no working days',
    );
    await cancel(weekendOnly, 1);

    const gap = await createRun(['P-007']);
    const missing = await call('POST', `/payroll-runs/${gap}/calculate`, {
      expectedVersion: 1,
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json<{ message: string }>().message).toContain(
      'P-007: no salary is recorded from 2026-04-01 to 2026-04-09',
    );
    await cancel(gap, 1);

    const history = await createRun(['P-006']);
    const incomplete = await call(
      'POST',
      `/payroll-runs/${history}/calculate`,
      { expectedVersion: 1 },
    );
    expect(incomplete.statusCode).toBe(400);
    expect(incomplete.json<{ message: string }>().message).toContain(
      'P-006: joined during this tax year. In the employee profile, record opening balances for earlier employment this tax year, or zero if none',
    );
    await cancel(history, 1);
  });

  it('prorates starters, leavers and pay changes, and pins the allocation', async () => {
    const runId = await createRun(['P-001', 'P-002', 'P-003', 'P-004']);
    // Working days: April 2026 has 22; P-002 works 14 of them from Monday 13th.
    const working = await ok(
      'POST',
      `/payroll-runs/${runId}/calculate`,
      { expectedVersion: 1 },
      200,
    );
    type View = {
      employees: {
        id: string;
        identity: { employeeNumber: string };
        outcome: {
          grossPay: { amount: string };
          netPay: { amount: string };
          otherDeductions: { amount: string };
          breakdown: { code: string; amount: { amount: string } }[];
        };
        proration: {
          method: string;
          basisDays: number;
          employment: { coveredDays: number };
        } | null;
      }[];
    };
    const byNumber = (view: View, n: string) =>
      view.employees.find((e) => e.identity.employeeNumber === n)!;
    const line = (view: View, n: string, code: string) =>
      byNumber(view, n).outcome.breakdown.find((l) => l.code === code)?.amount
        .amount;
    const w = working.json<View>();
    expect(line(w, 'P-002', 'BASE_SALARY')).toBe('7636.36');
    expect(line(w, 'P-002', 'HOUSING')).toBe('954.55');
    expect(byNumber(w, 'P-002').proration).toMatchObject({
      method: 'working-days',
      basisDays: 22,
      employment: { coveredDays: 14 },
    });

    // P30: pages of people, sorted on the server.
    const numbers = async (query: string) =>
      (await ok('GET', `/payroll-runs/${runId}?${query}`, undefined, 200))
        .json<View & { page: { matching: number } }>()
        .employees.map((e) => e.identity.employeeNumber);
    expect(await numbers('sort=number&limit=2')).toEqual(['P-001', 'P-002']);
    expect(await numbers('sort=number&limit=2&offset=2')).toEqual([
      'P-003',
      'P-004',
    ]);
    const byNet = await numbers('sort=net-pay');
    expect(byNet).toHaveLength(4);
    const nets = w.employees
      .map(
        (e) =>
          [e.identity.employeeNumber, Number(e.outcome.netPay.amount)] as const,
      )
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    expect(byNet[0]).toBe(nets[0]![0]);
    expect(await numbers('search=p-003')).toEqual(['P-003']);

    // Changing the setting after review makes approval stale.
    await ok(
      'PUT',
      '/payroll-policy',
      { expectedVersion: 1, prorationMethod: 'calendar-days' },
      200,
    );
    const stale = await call('POST', `/payroll-runs/${runId}/approve`, {
      expectedVersion: 2,
      confirmed: true,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json<{ message: string }>().message).toContain(
      'proration setting',
    );

    const calendar = (
      await ok(
        'POST',
        `/payroll-runs/${runId}/calculate`,
        { expectedVersion: 2 },
        200,
      )
    ).json<View>();
    expect(line(calendar, 'P-001', 'BASE_SALARY')).toBe('9000.00');
    // 12,000 × 18/30 and 1,500 × 18/30
    expect(line(calendar, 'P-002', 'BASE_SALARY')).toBe('7200.00');
    expect(line(calendar, 'P-002', 'HOUSING')).toBe('900.00');
    expect(byNumber(calendar, 'P-002').outcome.grossPay.amount).toBe('8100.00');
    // Leaver, archived after the 10th: 6,000 × 10/30
    expect(line(calendar, 'P-003', 'BASE_SALARY')).toBe('2000.00');
    // (10,000 × 15 + 13,000 × 15) / 30; loan 300 × 20/30
    expect(line(calendar, 'P-004', 'BASE_SALARY')).toBe('11500.00');
    expect(line(calendar, 'P-004', 'STAFF_LOAN')).toBe('200.00');

    await ok(
      'POST',
      `/payroll-runs/${runId}/approve`,
      { expectedVersion: 3, confirmed: true },
      200,
    );
    await ok(
      'POST',
      `/payroll-runs/${runId}/finalize`,
      { expectedVersion: 4, confirmed: true },
      200,
    );

    const snapshot = (
      await migrator.query<{
        input: {
          compensation: { code: string; amount: { minorUnits: string } }[];
          proration: {
            method: string;
            basisDays: number;
            periodDays: number;
            employment: Record<string, unknown>;
            lines: Record<string, unknown>[];
            allocated: Record<string, unknown>[];
          };
        };
      }>(
        `SELECT input_snapshot AS input FROM app.payroll_run_employees WHERE company_id = $1 AND payroll_run_id = $2 AND employee_id = $3`,
        [companyId, runId, ids['P-004']],
      )
    ).rows[0]!.input;
    expect(snapshot.proration).toMatchObject({
      method: 'calendar-days',
      basisDays: 30,
      periodDays: 30,
      employment: {
        coveredFrom: '2026-04-01',
        coveredTo: '2026-04-30',
        coveredDays: 30,
      },
    });
    expect(
      snapshot.proration.lines.map((l) => [
        l['code'],
        l['coveredFrom'],
        l['coveredTo'],
        l['coveredDays'],
      ]),
    ).toEqual([
      ['BASE_SALARY', '2026-04-01', '2026-04-15', 15],
      ['BASE_SALARY', '2026-04-16', '2026-04-30', 15],
      ['STAFF_LOAN', '2026-04-01', '2026-04-20', 20],
    ]);
    expect(snapshot.proration.allocated).toEqual([
      {
        code: 'BASE_SALARY',
        kind: 'earning',
        amount: { currency: 'ZMW', minorUnits: '1150000', scale: 2 },
        coveredDays: 30,
        prorated: true,
      },
      {
        code: 'STAFF_LOAN',
        kind: 'deduction',
        amount: { currency: 'ZMW', minorUnits: '20000', scale: 2 },
        coveredDays: 20,
        prorated: true,
      },
    ]);
    expect(
      snapshot.compensation.map((c) => [c.code, c.amount.minorUnits]),
    ).toEqual([
      ['BASE_SALARY', '1150000'],
      ['STAFF_LOAN', '20000'],
    ]);

    // The finalized payslip register carries the prorated figures.
    const register = await ok(
      'GET',
      `/payroll-runs/${runId}/documents/register`,
      undefined,
      200,
    );
    expect(register.body).toContain('"P-002"');
    expect(register.body).toContain('"8100.00"');
  });

  it('needs compensation.edit to change the method', async () => {
    await reassignRole(migrator, companyId, 'owner', 'accountant');
    try {
      const read = await call('GET', '/payroll-policy');
      expect(read.statusCode).toBe(200);
      const refused = await call('PUT', '/payroll-policy', {
        expectedVersion: 2,
        prorationMethod: 'working-days',
      });
      expect(refused.statusCode).toBe(403);
    } finally {
      await reassignRole(migrator, companyId, 'accountant', 'owner');
    }
  });

  it("needs a new starter's opening balances to reach the month before they joined", async () => {
    const created = (
      await ok(
        'POST',
        '/employees',
        {
          employeeNumber: 'P-008',
          givenName: 'P008',
          familyName: 'Fixture',
          employment: { positionTitle: 'Teacher', startsOn: '2026-06-08' },
        },
        201,
      )
    ).json<{ id: string; employment: { id: string } }>();
    await ok(
      'POST',
      `/employments/${created.employment.id}/salaries`,
      { amount: '6000.00', startsOn: '2026-06-08' },
      201,
    );
    const details = (openingAsOf: string) => ({
      tpin: '3000000008',
      napsaNumber: 'NAPSA-P-008',
      nhimaNumber: 'NHIMA-P-008',
      openingAsOf,
      openingTaxableIncome: '0.00',
      openingPaye: '0.00',
    });
    // Dated 31 January: February to May would be unstated.
    await ok(
      'PUT',
      `/employees/${created.id}/payroll-details`,
      { expectedVersion: 0, details: details('2026-01-31') },
      200,
    );
    const june = (
      await ok(
        'POST',
        '/payroll-periods',
        {
          code: 'JUN-2026',
          startsOn: '2026-06-01',
          endsOn: '2026-06-30',
          paymentDate: '2026-06-30',
        },
        201,
      )
    ).json<{ id: string }>().id;
    const juneRun = async () =>
      (
        await ok(
          'POST',
          '/payroll-runs',
          {
            payrollPeriodId: june,
            statutoryConfigurationId: configurationId,
            employeeIds: [created.id],
          },
          201,
        )
      ).json<{ id: string }>().id;
    const early = await juneRun();
    const refused = await call('POST', `/payroll-runs/${early}/calculate`, {
      expectedVersion: 1,
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json<{ message: string }>().message).toContain(
      'P-008: joined during this tax year. In the employee profile, record opening balances for earlier employment this tax year, or zero if none, dated at the end of the month before they joined.',
    );
    await cancel(early, 1);

    // Dated 31 May, the end of the month before joining: accepted.
    await ok(
      'PUT',
      `/employees/${created.id}/payroll-details`,
      { expectedVersion: 1, details: details('2026-05-31') },
      200,
    );
    const accepted = await juneRun();
    await ok(
      'POST',
      `/payroll-runs/${accepted}/calculate`,
      { expectedVersion: 1 },
      200,
    );
  });
});
