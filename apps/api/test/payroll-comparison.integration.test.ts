import { randomUUID } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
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
import { reassignRole } from './helpers/roles.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

// ADR 0023. Fictional people only.
const people = [
  {
    employeeNumber: 'C-001',
    givenName: 'Mwila',
    familyName: 'Fixture',
    salary: '10000.00',
  },
  {
    employeeNumber: 'C-002',
    givenName: 'Chanda',
    familyName: 'Sample',
    salary: '6000.00',
  },
  {
    employeeNumber: 'C-003',
    givenName: 'Bwalya',
    familyName: 'Example',
    salary: '4000.00',
  },
] as const;

interface View {
  id: string;
  revision: number;
  counts: Record<string, number>;
  compared: string[];
  state: { sheet: number; headerRow: number; columns: Record<string, number> };
  headers: string[];
  totals: Record<
    string,
    { previous: string; current: string; difference: string }
  >;
  page: { matching: number };
  lines: {
    status: string;
    employeeNumber: string | null;
    name: string | null;
    matchedBy: string | null;
    amounts: Record<
      string,
      {
        previous: string | null;
        current: string | null;
        difference: string | null;
      }
    >;
  }[];
}

describe.runIf(url && migrationUrl)('previous-payroll comparison', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let companyId: string;
  let session: { cookie: string; csrf: string };
  let runId: string;
  let draftRunId: string;
  let net: Record<string, string>;
  let gross: Record<string, string>;
  const marker = `compare-${randomUUID().slice(0, 8)}`;
  let address = 0;
  const call: ApiCall = (method, path, payload) =>
    app.inject({
      method,
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
      remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
      ...(payload ? { payload } : {}),
    });
  const get = (path: string) =>
    app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie },
    });
  const upload = (run: string, text: string, name = 'old-payroll.csv') =>
    app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/payroll-runs/${run}/comparisons`,
      headers: {
        cookie: session.cookie,
        'x-csrf-token': session.csrf,
        'content-type': 'text/csv',
        'x-import-file-name': encodeURIComponent(name),
      },
      payload: Buffer.from(text),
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
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.251',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Comparison Fixture Clinic',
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
    const { configurationId } = await preparePayrollCompany(call, '2026');
    const ids: string[] = [];
    for (const person of people)
      ids.push(
        (await addPaidEmployee(call, { ...person, startsOn: '2026-01-01' }))
          .employeeId,
      );
    runId = (
      await runPayroll(call, {
        configurationId,
        code: 'CMP-JAN',
        startsOn: '2026-01-01',
        endsOn: '2026-01-31',
        employeeIds: ids,
        finalize: false,
      })
    ).runId;
    const created = await call('POST', '/payroll-periods', {
      code: 'CMP-FEB',
      startsOn: '2026-02-01',
      endsOn: '2026-02-28',
      paymentDate: '2026-02-27',
    });
    expect(created.statusCode, created.body).toBe(201);
    const draft = await call('POST', '/payroll-runs', {
      payrollPeriodId: created.json<{ id: string }>().id,
      statutoryConfigurationId: configurationId,
      employeeIds: ids,
    });
    expect(draft.statusCode, draft.body).toBe(201);
    draftRunId = draft.json<{ id: string }>().id;
    const view = (await call('GET', `/payroll-runs/${runId}`)).json<{
      employees: {
        identity: { employeeNumber: string };
        outcome: { netPay: { amount: string }; grossPay: { amount: string } };
      }[];
    }>();
    net = Object.fromEntries(
      view.employees.map((e) => [
        e.identity.employeeNumber,
        e.outcome.netPay.amount,
      ]),
    );
    gross = Object.fromEntries(
      view.employees.map((e) => [
        e.identity.employeeNumber,
        e.outcome.grossPay.amount,
      ]),
    );
  }, 300_000);

  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  const fileText = () => {
    const money = (amount: string) =>
      `"K ${Number(amount.split('.')[0]).toLocaleString('en')}.${amount.split('.')[1]}"`;
    const off = (amount: string) => {
      const [whole, fraction] = amount.split('.');
      return `${whole}.${String(Number(fraction) === 0 ? 50 : 0).padStart(2, '0')}`;
    };
    return [
      'Fictional Clinic payroll for January 2026',
      '',
      'Man No,Names in Full,Gross Pay,NAPSA Employer,Net Pay',
      `C-001,Mwila Fixture,${money(gross['C-001']!)},1.00,${money(net['C-001']!)}`,
      // Matched by name, in surname-first order, with a different net pay.
      `,Sample Chanda,${gross['C-002']},1.00,${off(net['C-002']!)}`,
      'C-099,Lombe Nobody,3000.00,1.00,2800.00',
      ',TOTAL,99999.00,,',
    ].join('\r\n');
  };

  it('compares an uploaded payroll with the run, exactly, person by person', async () => {
    const response = await upload(runId, fileText());
    expect(response.statusCode, response.body).toBe(201);
    const view = response.json<View>();
    expect(view.headers[0]).toBe('Man No');
    expect(view.state.columns).toEqual({
      employeeNumber: 0,
      name: 1,
      grossPay: 2,
      netPay: 4,
    });
    expect(view.compared).toEqual(['grossPay', 'netPay']);
    expect(view.counts).toEqual({
      same: 1,
      different: 1,
      'only-in-file': 1,
      'only-in-zampayroll': 1,
      unreadable: 0,
    });
    const chanda = view.lines.find((l) => l.employeeNumber === 'C-002')!;
    expect(chanda.matchedBy).toBe('name');
    expect(chanda.status).toBe('different');
    expect(chanda.amounts.netPay!.current).toBe(net['C-002']);
    expect(chanda.amounts.grossPay!.difference).toBe('0.00');
    expect(
      view.lines.find((l) => l.status === 'only-in-zampayroll')!.employeeNumber,
    ).toBe('C-003');

    const attention = (
      await call(
        'GET',
        `/payroll-runs/${runId}/comparisons/${view.id}?status=needs-attention`,
      )
    ).json<View>();
    expect(attention.page.matching).toBe(3);
    const list = (
      await call('GET', `/payroll-runs/${runId}/comparisons`)
    ).json<{
      items: { id: string; counts: Record<string, number> }[];
    }>();
    expect(list.items[0]).toMatchObject({ id: view.id, counts: { same: 1 } });
    const audit = await migrator.query(
      `SELECT 1 FROM app.audit_events WHERE company_id = $1 AND event_type = 'payroll.comparison-uploaded'`,
      [companyId],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('lets the reviewer change the columns, with an optimistic revision', async () => {
    const view = (await upload(runId, fileText())).json<View>();
    const changed = await call(
      'PATCH',
      `/payroll-runs/${runId}/comparisons/${view.id}`,
      {
        expectedRevision: 1,
        columns: { employeeNumber: 0, name: 1, grossPay: 2 },
      } as Record<string, unknown>,
    );
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json<View>().compared).toEqual(['grossPay']);
    expect(changed.json<View>().counts.different).toBe(0);
    const stale = await call(
      'PATCH',
      `/payroll-runs/${runId}/comparisons/${view.id}`,
      {
        expectedRevision: 1,
        columns: {},
      } as Record<string, unknown>,
    );
    expect(stale.statusCode).toBe(409);
    const duplicate = await call(
      'PATCH',
      `/payroll-runs/${runId}/comparisons/${view.id}`,
      {
        expectedRevision: 2,
        columns: { name: 1, grossPay: 1 },
      } as Record<string, unknown>,
    );
    expect(duplicate.statusCode).toBe(400);
  });

  it('downloads the report as Excel and CSV, keeping formula-like text inert', async () => {
    const view = (await upload(runId, fileText())).json<View>();
    const xlsx = await get(
      `/payroll-runs/${runId}/comparisons/${view.id}/report`,
    );
    expect(xlsx.statusCode, xlsx.body).toBe(200);
    expect(xlsx.headers['content-disposition']).toContain(
      'previous-payroll-comparison.xlsx',
    );
    const sheet = strFromU8(
      unzipSync(xlsx.rawPayload)['xl/worksheets/sheet1.xml']!,
    );
    expect(sheet).toContain('Only in your file');
    expect(sheet).toContain('C-099');
    const csv = await get(
      `/payroll-runs/${runId}/comparisons/${view.id}/report?format=csv`,
    );
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.body).toContain('"Different"');
    expect(csv.body).toContain(`"${net['C-002']}"`);
  });

  it('refuses a draft run and anyone without payroll access', async () => {
    const draft = await upload(draftRunId, fileText());
    expect(draft.statusCode).toBe(409);
    expect(draft.json<{ message: string }>().message).toContain('Calculate');
    const view = (await upload(runId, fileText())).json<View>();
    await reassignRole(migrator, companyId, 'owner', 'hr-manager');
    try {
      expect((await upload(runId, fileText())).statusCode).toBe(403);
      expect(
        (await call('GET', `/payroll-runs/${runId}/comparisons/${view.id}`))
          .statusCode,
      ).toBe(403);
    } finally {
      await reassignRole(migrator, companyId, 'hr-manager', 'owner');
    }
    await reassignRole(migrator, companyId, 'owner', 'accountant');
    try {
      // Accountants read payroll but do not prepare it.
      expect(
        (await call('GET', `/payroll-runs/${runId}/comparisons/${view.id}`))
          .statusCode,
      ).toBe(200);
      expect((await upload(runId, fileText())).statusCode).toBe(403);
    } finally {
      await reassignRole(migrator, companyId, 'accountant', 'owner');
    }
  });

  it('clears the uploaded grid after it expires and keeps the counts', async () => {
    const view = (await upload(runId, fileText())).json<View>();
    await migrator.query(
      `UPDATE app.payroll_comparisons SET created_at = created_at - interval '31 days',
         updated_at = updated_at - interval '31 days', expires_at = statement_timestamp() - interval '1 day'
       WHERE id = $1`,
      [view.id],
    );
    await migrator.query('SELECT app.purge_expired_payroll_comparisons()');
    const after = (
      await call('GET', `/payroll-runs/${runId}/comparisons/${view.id}`)
    ).json<View & { expired: boolean }>();
    expect(after.expired).toBe(true);
    expect(after.counts.same).toBe(1);
    expect(after.lines).toEqual([]);
    expect(
      (await get(`/payroll-runs/${runId}/comparisons/${view.id}/report`))
        .statusCode,
    ).toBe(410);
  });
});
