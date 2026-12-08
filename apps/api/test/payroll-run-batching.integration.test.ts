import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import {
  createPostgresDatabase,
  type Database,
  type TenantTransaction,
} from '../src/infrastructure/database.js';
import { payrollBatchSize } from '../src/modules/payroll/application/preparation.js';
import { buildXlsx } from './fixtures/import/build-workbooks.js';
import {
  preparePayrollCompany,
  type ApiCall,
} from './helpers/payroll-fixture.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

/** Counts the statements the API sends inside its transactions. */
function countingDatabase(database: Database) {
  let statements = 0;
  const wrap = (tx: TenantTransaction): TenantTransaction => ({
    query(text, values) {
      statements += 1;
      return tx.query(text, values);
    },
  });
  return {
    database: {
      checkHealth: () => database.checkHealth(),
      close: () => database.close(),
      withSystemTransaction: (operation) =>
        database.withSystemTransaction((tx) => operation(wrap(tx))),
      withTenantTransaction: (companyId, operation) =>
        database.withTenantTransaction(companyId, (tx) => operation(wrap(tx))),
    } satisfies Database,
    async count(action: () => Promise<unknown>) {
      const before = statements;
      await action();
      return statements - before;
    },
  };
}

const xlsx =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** A clean fictional workbook of `count` employees. */
function workbook(marker: string, count: number) {
  const rows: (string | number)[][] = [
    [
      'Man No.',
      'Names',
      'NRC No',
      'Designation',
      'Date Engaged',
      'Basic Pay',
      'TPIN',
      'Bank',
      'Account Name',
      'A/C No',
      'NAPSA No',
      'NHIMA No',
    ],
  ];
  for (let i = 0; i < count; i++)
    rows.push([
      `B-${String(i + 1).padStart(4, '0')}`,
      `Given${i} Batch${marker}`,
      `${String(600000 + i).slice(-6)}/${String(10 + (i % 80)).padStart(2, '0')}/1`,
      'Clerk',
      '1 Mar 2020',
      String(3500 + (i % 40) * 375),
      `4${String(i).padStart(9, '0')}`,
      'Fixture Bank',
      `Given${i} Batch${marker}`,
      String(8000000000 + i),
      `BATCH-NAPSA-${i}`,
      `BATCH-NHIMA-${i}`,
    ]);
  return buildXlsx({ sheets: [{ name: 'Staff', rows }] });
}

/**
 * Keeps payroll steps batched: the statements a step sends must not grow
 * with the number of employees in the run (docs/performance.md). Two
 * fictional companies of 10 and 50 employees run January payroll; every
 * step must send the same number of statements, give or take two. Also
 * checks that the multi-row writes store exactly the calculated lines,
 * including after a recalculation.
 */
describe.runIf(url && migrationUrl)('payroll run batching', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let counter: ReturnType<typeof countingDatabase>;
  let migrator: Pool;
  let address = 0;

  beforeAll(async () => {
    const environment = loadEnvironment({
      DATABASE_URL: url,
      NODE_ENV: 'test',
    });
    counter = countingDatabase(createPostgresDatabase(environment));
    app = await buildApp({ environment, database: counter.database });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
  });

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
  });

  async function payrollCompany(size: number) {
    const marker = `batch-${size}-${randomUUID().slice(0, 8)}`;
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: `Batching Fixture ${size}`,
        displayName: 'Fixture Owner',
        email: `${marker}@example.com`,
        password: 'Correct horse battery staple 2026!',
      }),
    });
    expect(registered.statusCode, registered.body).toBe(201);
    const companyId = registered.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
    const headers = {
      cookie: registered.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      'x-csrf-token': registered.json<{ csrfToken: string }>().csrfToken,
    };
    const raw = (
      method: 'GET' | 'POST' | 'PUT' | 'PATCH',
      path: string,
      payload?: Record<string, unknown> | Buffer,
      extra: Record<string, string> = {},
    ) =>
      app.inject({
        method,
        url: `/api/companies/${companyId}${path}`,
        headers: { ...headers, ...extra },
        remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
        ...(payload ? { payload } : {}),
      });
    const call: ApiCall = (method, path, payload) => raw(method, path, payload);
    const ok = async (
      method: 'GET' | 'POST' | 'PUT' | 'PATCH',
      path: string,
      payload: Record<string, unknown> | Buffer | undefined,
      status: number,
      extra?: Record<string, string>,
    ) => {
      const response = await raw(method, path, payload, extra);
      expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(
        status,
      );
      return response;
    };
    const { configurationId } = await preparePayrollCompany(call, '2026');
    let draft = (
      await ok(
        'POST',
        '/employee-imports',
        Buffer.from(workbook(marker, size)),
        201,
        { 'content-type': xlsx, 'x-import-file-name': 'batching.xlsx' },
      )
    ).json<{ draftId: string; revision: number }>();
    draft = (
      await ok(
        'PATCH',
        `/employee-imports/${draft.draftId}`,
        {
          expectedRevision: draft.revision,
          firstPayrollMonth: '2026-01',
          opening: {
            enabled: false,
            blanksAsZero: { openingTaxableIncome: true, openingPaye: true },
          },
        },
        200,
      )
    ).json();
    await ok(
      'POST',
      `/employee-imports/${draft.draftId}/commit`,
      {
        expectedRevision: draft.revision,
        previewDigest: (draft as unknown as { previewDigest: string })
          .previewDigest,
        confirmed: true,
      },
      201,
    );
    const candidates = (
      await ok('GET', '/payroll-run-candidates', undefined, 200)
    ).json<{ items: { id: string }[]; overLimit: boolean }>();
    expect(candidates.items).toHaveLength(size);
    expect(candidates.overLimit).toBe(false);
    const periodId = (
      await ok(
        'POST',
        '/payroll-periods',
        {
          code: 'JAN-2026',
          startsOn: '2026-01-01',
          endsOn: '2026-01-31',
          paymentDate: '2026-01-31',
        },
        201,
      )
    ).json<{ id: string }>().id;

    const counts: Record<string, number> = {};
    let runId = '';
    counts.create = await counter.count(async () => {
      runId = (
        await ok(
          'POST',
          '/payroll-runs',
          {
            payrollPeriodId: periodId,
            statutoryConfigurationId: configurationId,
            employeeIds: candidates.items.map((e) => e.id),
          },
          201,
        )
      ).json<{ id: string }>().id;
    });
    const steps = [
      ['calculate', 1],
      ['recalculate', 2],
      ['approve', 3],
      ['finalize', 4],
    ] as const;
    for (const [step, expectedVersion] of steps)
      counts[step] = await counter.count(() =>
        ok(
          'POST',
          `/payroll-runs/${runId}/${step === 'recalculate' ? 'calculate' : step}`,
          {
            expectedVersion,
            ...(step === 'approve' || step === 'finalize'
              ? { confirmed: true }
              : {}),
          },
          200,
        ),
      );
    return { runId, counts };
  }

  it('sends the same statements per step for 10 and 50 employees', async () => {
    expect(50).toBeLessThanOrEqual(payrollBatchSize);
    const small = await payrollCompany(10);
    const large = await payrollCompany(50);
    for (const step of Object.keys(small.counts))
      expect(
        large.counts[step]! - small.counts[step]!,
        `${step}: ${small.counts[step]} statements for 10, ${large.counts[step]} for 50`,
      ).toBeLessThanOrEqual(2);
    // Far fewer statements than employees, at any size.
    for (const count of Object.values(large.counts))
      expect(count).toBeLessThan(50);

    // The multi-row writes stored exactly the calculated lines, once each,
    // after a recalculation that zeroed and replaced them.
    for (const runId of [small.runId, large.runId]) {
      const stored = (
        await migrator.query<{ line: string }>(
          `SELECT re.employee_id || ':' || c.kind || ':' || c.code || ':' || c.amount_minor_units AS line
           FROM app.payroll_run_components c
           JOIN app.payroll_run_employees re ON re.company_id = c.company_id AND re.id = c.payroll_run_employee_id
           WHERE c.payroll_run_id = $1`,
          [runId],
        )
      ).rows.map((r) => r.line);
      const expected = (
        await migrator.query<{ line: string }>(
          `SELECT re.employee_id || ':' || (line->>'kind') || ':' || (line->>'code') || ':' || (line->'amount'->>'minorUnits') AS line
           FROM app.payroll_run_employees re, jsonb_array_elements(re.result_snapshot->'breakdown') AS line
           WHERE re.payroll_run_id = $1`,
          [runId],
        )
      ).rows.map((r) => r.line);
      expect(stored.length).toBeGreaterThan(0);
      expect(stored.toSorted()).toEqual(expected.toSorted());
    }
  });
});
