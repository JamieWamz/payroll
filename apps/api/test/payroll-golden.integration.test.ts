import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { openSnapshotIdentity } from '../src/shared/security/sensitive-fields.js';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import type { ApiCall } from './helpers/payroll-fixture.js';
import { testStatutoryConfiguration } from './helpers/test-statutory-configuration.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const testKeyring = createDataKeyring(
  `test:${Buffer.alloc(32, 7).toString('base64')}`,
);
const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const goldenFile = new URL('./golden/reference-payroll.json', import.meta.url);

/**
 * Characterization of preparation and calculation through the HTTP API for a
 * fictional reference payroll (January to March 2026, TEST rules). The stored
 * input snapshots, results and run totals are committed in
 * golden/reference-payroll.json, with database identifiers replaced by
 * placeholders. Regenerate deliberately with UPDATE_GOLDEN=1 and review.
 */
interface EmployeeSpec {
  number: string;
  givenName: string;
  salary: string;
  components?: {
    code: string;
    kind: 'allowance' | 'deduction';
    amount: string;
  }[];
  opening?: { asOf: string; taxable: string; paye: string };
}

export const referenceEmployees: EmployeeSpec[] = [
  { number: 'G-001', givenName: 'Basic', salary: '4000.00' },
  {
    number: 'G-002',
    givenName: 'Allowance',
    salary: '12000.00',
    components: [
      { code: 'HOUSING', kind: 'allowance', amount: '1500.00' },
      { code: 'TRANSPORT', kind: 'allowance', amount: '800.00' },
      { code: 'MEAL', kind: 'allowance', amount: '300.00' },
      { code: 'STAFF_LOAN', kind: 'deduction', amount: '200.00' },
      { code: 'UNION_DUES', kind: 'deduction', amount: '50.00' },
    ],
  },
  {
    number: 'G-003',
    givenName: 'Ceiling',
    salary: '45000.00',
    components: [{ code: 'HOUSING', kind: 'allowance', amount: '5000.00' }],
  },
  {
    number: 'G-004',
    givenName: 'Refund',
    salary: '6000.00',
    opening: { asOf: '2026-02-28', taxable: '40000.00', paye: '12000.00' },
  },
  {
    number: 'G-005',
    givenName: 'Takeover',
    salary: '10000.00',
    components: [
      { code: 'TRANSPORT', kind: 'allowance', amount: '800.00' },
      { code: 'STAFF_LOAN', kind: 'deduction', amount: '250.00' },
    ],
    opening: { asOf: '2026-02-28', taxable: '20000.00', paye: '2000.00' },
  },
];

const months = [
  {
    code: 'GOLD-JAN',
    startsOn: '2026-01-01',
    endsOn: '2026-01-31',
    who: ['G-001', 'G-002', 'G-003'],
  },
  {
    code: 'GOLD-FEB',
    startsOn: '2026-02-01',
    endsOn: '2026-02-28',
    who: ['G-001', 'G-002', 'G-003'],
  },
  {
    code: 'GOLD-MAR',
    startsOn: '2026-03-01',
    endsOn: '2026-03-31',
    who: ['G-001', 'G-002', 'G-003', 'G-004', 'G-005'],
  },
];

const uuidPattern =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;

/** Replace generated identifiers and sort keys so the file is stable. */
export function normalize(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(uuidPattern, '<id>');
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, nested]) => [key, normalize(nested)]),
    );
  return value;
}

describe.runIf(url && migrationUrl)('golden reference payroll', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let companyId: string;
  let session: { cookie: string; csrf: string };
  const marker = `golden-${randomUUID().slice(0, 8)}`;
  let address = 0;
  const call: ApiCall = (method, path, payload) =>
    app.inject({
      method,
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
      remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
      ...(payload ? { payload } : {}),
    });
  const ok = async (
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    payload: Record<string, unknown> | undefined,
    status: number,
  ) => {
    const response = await call(method, path, payload);
    expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(
      status,
    );
    return response;
  };
  const ids: Record<string, string> = {};
  const runs: Record<string, string> = {};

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
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.254',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Golden Reference School',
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
    const parameters = {
      ...rules.parameters,
      componentTreatments: {
        ...rules.parameters.componentTreatments,
        HOUSING: { paye: 'taxable', napsa: 'included', nhima: 'excluded' },
        TRANSPORT: { paye: 'taxable', napsa: 'included', nhima: 'excluded' },
        MEAL: { paye: 'exempt', napsa: 'excluded', nhima: 'excluded' },
      },
    };
    const configurationId = (
      await ok(
        'POST',
        '/statutory-configurations',
        { ...rules, parameters },
        201,
      )
    ).json<{ id: string }>().id;
    await ok(
      'POST',
      `/statutory-configurations/${configurationId}/verify`,
      { expectedRowVersion: 1, evidenceAttestation: true },
      200,
    );

    for (const spec of referenceEmployees) {
      const created = (
        await ok(
          'POST',
          '/employees',
          {
            employeeNumber: spec.number,
            givenName: spec.givenName,
            familyName: 'Fixture',
            employment: { positionTitle: 'Teacher', startsOn: '2026-01-01' },
          },
          201,
        )
      ).json<{ id: string; employment: { id: string } }>();
      ids[spec.number] = created.id;
      const employment = `/employments/${created.employment.id}`;
      await ok(
        'POST',
        `${employment}/salaries`,
        { amount: spec.salary, startsOn: '2026-01-01' },
        201,
      );
      for (const c of spec.components ?? [])
        await ok(
          'POST',
          `${employment}/components`,
          {
            code: c.code,
            name: c.code,
            kind: c.kind,
            amount: c.amount,
            startsOn: '2026-01-01',
          },
          201,
        );
      await ok(
        'PUT',
        `/employees/${created.id}/payroll-details`,
        {
          expectedVersion: 0,
          details: {
            tpin: `20000${spec.number.replace(/\D/g, '').padStart(5, '0')}`,
            napsaNumber: `NAPSA-${spec.number}`,
            nhimaNumber: `NHIMA-${spec.number}`,
            bankName: 'Fixture Bank',
            accountName: `${spec.givenName} Fixture`,
            accountNumber: '0012345678',
            branchCode: '001',
            ...(spec.opening
              ? {
                  openingAsOf: spec.opening.asOf,
                  openingTaxableIncome: spec.opening.taxable,
                  openingPaye: spec.opening.paye,
                }
              : {}),
          },
        },
        200,
      );
    }

    for (const month of months) {
      const periodId = (
        await ok(
          'POST',
          '/payroll-periods',
          {
            code: month.code,
            startsOn: month.startsOn,
            endsOn: month.endsOn,
            paymentDate: month.endsOn,
          },
          201,
        )
      ).json<{ id: string }>().id;
      const runId = (
        await ok(
          'POST',
          '/payroll-runs',
          {
            payrollPeriodId: periodId,
            statutoryConfigurationId: configurationId,
            employeeIds: month.who.map((n) => ids[n]!),
          },
          201,
        )
      ).json<{ id: string }>().id;
      runs[month.code] = runId;
      await ok(
        'POST',
        `/payroll-runs/${runId}/calculate`,
        { expectedVersion: 1 },
        200,
      );
      await ok(
        'POST',
        `/payroll-runs/${runId}/approve`,
        { expectedVersion: 2, confirmed: true },
        200,
      );
      await ok(
        'POST',
        `/payroll-runs/${runId}/finalize`,
        { expectedVersion: 3, confirmed: true },
        200,
      );
    }
  }, 300_000);

  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  it('keeps preparation inputs, results and totals identical', async () => {
    const actual: Record<string, unknown> = {};
    for (const month of months) {
      const rows = (
        await migrator.query<{
          employeeNumber: string;
          input: unknown;
          outcome: unknown;
        }>(
          `SELECT e.employee_number AS "employeeNumber", re.input_snapshot AS input, re.result_snapshot AS outcome
           FROM app.payroll_run_employees re
           JOIN app.employees e ON e.company_id = re.company_id AND e.id = re.employee_id
           WHERE re.company_id = $1 AND re.payroll_run_id = $2
           ORDER BY e.employee_number`,
          [companyId, runs[month.code]],
        )
      ).rows;
      const view = await ok(
        'GET',
        `/payroll-runs/${runs[month.code]}`,
        undefined,
        200,
      );
      actual[month.code] = {
        totals: view.json<{ totals: unknown }>().totals,
        employees: Object.fromEntries(
          rows.map((row) => [
            row.employeeNumber,
            {
              // ADR 0029: identifiers are sealed in the snapshot.
              input: openSnapshotIdentity(
                testKeyring,
                row.input as { identity: { details: object } },
              ),
              outcome: row.outcome,
            },
          ]),
        ),
      };
    }
    const normalized = normalize(actual);
    if (process.env.UPDATE_GOLDEN === '1')
      writeFileSync(goldenFile, `${JSON.stringify(normalized, null, 2)}\n`);
    const expected: unknown = JSON.parse(readFileSync(goldenFile, 'utf8'));
    expect(normalized).toEqual(expected);
  });
});
