import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createLoggerOptions } from '../src/config/logger.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { buildXlsx } from './fixtures/import/build-workbooks.js';
import { reassignRole } from './helpers/roles.js';
import { testStatutoryConfiguration } from './helpers/test-statutory-configuration.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const xlsxType =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// A fictional school's old payroll sheet, with its own columns and headings.
const headings = [
  'S/No',
  'Man No',
  'Names',
  'Position',
  'Date Engaged',
  'Basic Salary',
  'Housing Allowance',
  'Overtime',
  'Gross Pay',
  'PAYE',
  'NAPSA',
  'NHIMA',
  'Staff Loan',
  'Net Pay',
  'Bank',
  'Account No',
  'Days Worked',
];
const sheet = buildXlsx({
  sheets: [
    {
      name: 'Payroll',
      rows: [
        headings,
        [
          '1',
          'LY-2',
          'Mutale Zulu',
          'Cook',
          '01/03/2018',
          '4,200.00',
          '',
          '',
          '4,200.00',
          '0.00',
          '210.00',
          '42.00',
          '',
          '3,948.00',
          'Fixture Bank',
          '0012345602',
          '22',
        ],
        [
          '2',
          'LY-1',
          'Chanda Phiri',
          'Teacher',
          '15/01/2020',
          '8,500.00',
          '1,500.00',
          '300.00',
          '10,300.00',
          '1,437.00',
          '515.00',
          '85.00',
          '250.00',
          '8,013.00',
          'Fixture Bank',
          '0012345601',
          '22',
        ],
      ],
    },
  ],
});

/** Cells of a CSV line the app wrote (every cell quoted). */
const cells = (line: string) => line.slice(1, -1).split('","');

describe.runIf(url && migrationUrl)(
  'payroll sheet in the customer’s layout (ADR 0038)',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let pool: Pool;
    const companyIds: string[] = [];
    const userIds: string[] = [];
    const marker = `layout-${randomUUID().slice(0, 8)}`;
    let owner: { companyId: string; cookie: string; csrf: string };

    const call = (
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      payload?: unknown,
    ) =>
      app.inject({
        method,
        url: `/api/companies/${owner.companyId}${path}`,
        headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf },
        ...(payload === undefined ? {} : { payload: payload as object }),
      });
    const ok = async <T>(
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      payload: unknown,
      status: number,
    ) => {
      const response = await call(method, path, payload);
      expect(response.statusCode, response.body).toBe(status);
      return response.json<T>();
    };

    beforeAll(async () => {
      const environment = loadEnvironment({
        DATABASE_URL: url,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
      });
      app = await buildApp({
        environment,
        database: createPostgresDatabase(environment),
        keyring: createDataKeyring(
          `test:${Buffer.alloc(32, 3).toString('base64')}`,
        ),
        logger: {
          ...(createLoggerOptions(environment) || {}),
          stream: new Writable({ write: (_c, _e, done) => done() }),
        },
      });
      pool = new Pool({ connectionString: migrationUrl });
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: await withWorkspaceInvitation({
          companyCode: marker,
          companyName: `Layout ${marker}`,
          displayName: 'Owner',
          email: `${marker}@example.com`,
          password: 'Correct horse battery staple 2026!',
        }),
      });
      expect(response.statusCode, response.body).toBe(201);
      const session = response.json<{
        companies: { id: string }[];
        user: { id: string };
        csrfToken: string;
      }>();
      companyIds.push(session.companies[0]!.id);
      userIds.push(session.user.id);
      owner = {
        companyId: session.companies[0]!.id,
        csrf: session.csrfToken,
        cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      };
    });

    afterAll(async () => {
      await app?.close();
      if (!pool) return;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const table of [
          'company_payroll_layouts',
          'payroll_run_components',
          'payroll_run_employees',
          'payroll_runs',
          'employee_import_column_memory',
          'employee_import_batch_items',
          'employee_import_batches',
          'employee_import_drafts',
          'employee_payroll_details',
          'compensation_components',
          'salaries',
          'employments',
          'employees',
          'payroll_periods',
          'statutory_sources',
          'statutory_configurations',
          'audit_events',
          'role_permissions',
          'membership_roles',
          'email_outbox',
          'notifications',
          'company_invitations',
          'company_memberships',
          'roles',
        ])
          await client.query(
            `DELETE FROM app.${table} WHERE company_id = ANY($1::uuid[])`,
            [companyIds],
          );
        await client.query(
          'DELETE FROM app.audit_events WHERE actor_user_account_id = ANY($1::uuid[])',
          [userIds],
        );
        for (const table of ['sessions', 'password_credentials'])
          await client.query(
            `DELETE FROM app.${table} WHERE user_account_id = ANY($1::uuid[])`,
            [userIds],
          );
        await client.query(
          'DELETE FROM app.companies WHERE id = ANY($1::uuid[])',
          [companyIds],
        );
        await client.query(
          'DELETE FROM app.user_accounts WHERE id = ANY($1::uuid[])',
          [userIds],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
        await pool.end();
      }
    });

    it('keeps the sheet’s layout and fills each payroll in it from the calculation', async () => {
      // Import, keeping the layout.
      const upload = await app.inject({
        method: 'POST',
        url: `/api/companies/${owner.companyId}/employee-imports`,
        headers: {
          cookie: owner.cookie,
          'content-type': xlsxType,
          'x-import-file-name': 'January payroll.xlsx',
          'x-csrf-token': owner.csrf,
        },
        payload: Buffer.from(sheet),
      });
      expect(upload.statusCode, upload.body).toBe(201);
      let draft = upload.json<{
        draftId: string;
        revision: number;
        previewDigest: string;
      }>();
      draft = await ok(
        'PATCH',
        `/employee-imports/${draft.draftId}`,
        { expectedRevision: draft.revision, firstPayrollMonth: '2027-01' },
        200,
      );
      const committed = await ok<{ layoutSaved: boolean }>(
        'POST',
        `/employee-imports/${draft.draftId}/commit`,
        {
          expectedRevision: draft.revision,
          previewDigest: draft.previewDigest,
          confirmed: true,
          saveLayout: true,
        },
        201,
      );
      expect(committed.layoutSaved).toBe(true);
      expect(await ok('GET', '/payroll-layout', undefined, 200)).toMatchObject({
        layout: {
          sourceFileName: 'January payroll.xlsx',
          version: 1,
          inUse: true,
          columns: 17,
          unfilled: ['Overtime', 'Days Worked'],
        },
      });

      // January 2027, with synthetic test rules that classify housing.
      const base = testStatutoryConfiguration('LAYOUT-TEST-2027', '2027');
      const rules = await ok<{ id: string }>(
        'POST',
        '/statutory-configurations',
        {
          ...base,
          parameters: {
            ...base.parameters,
            componentTreatments: {
              ...base.parameters.componentTreatments,
              HOUSING_ALLOWANCE: {
                paye: 'taxable',
                napsa: 'included',
                nhima: 'excluded',
              },
            },
          },
        },
        201,
      );
      await ok(
        'POST',
        `/statutory-configurations/${rules.id}/verify`,
        { expectedRowVersion: 1, evidenceAttestation: true },
        200,
      );
      const period = await ok<{ id: string }>(
        'POST',
        '/payroll-periods',
        {
          code: 'JAN-2027',
          startsOn: '2027-01-01',
          endsOn: '2027-01-31',
          paymentDate: '2027-01-25',
        },
        201,
      );
      const employees = (
        await ok<{ items: { id: string }[] }>(
          'GET',
          '/employees?limit=10',
          undefined,
          200,
        )
      ).items.map((e) => e.id);
      const run = await ok<{ id: string; version: string }>(
        'POST',
        '/payroll-runs',
        {
          payrollPeriodId: period.id,
          statutoryConfigurationId: rules.id,
          employeeIds: employees,
        },
        201,
      );
      // Not before it is calculated.
      expect(
        (await call('GET', `/payroll-runs/${run.id}/documents/layout-sheet`))
          .statusCode,
      ).toBe(409);
      await ok(
        'POST',
        `/payroll-runs/${run.id}/calculate`,
        { expectedVersion: Number(run.version) },
        200,
      );
      const detail = await ok<{
        employees: {
          identity: { employeeNumber: string };
          outcome: Record<string, { amount: string }>;
        }[];
        totals: Record<string, { amount: string }>;
      }>('GET', `/payroll-runs/${run.id}`, undefined, 200);
      const result = (number: string) =>
        detail.employees.find((e) => e.identity.employeeNumber === number)!
          .outcome;

      const csv = await call(
        'GET',
        `/payroll-runs/${run.id}/documents/layout-sheet?format=csv`,
      );
      expect(csv.statusCode, csv.body).toBe(200);
      const lines = csv.body.split('\r\n');
      expect(cells(lines[0]!)).toEqual(headings);
      // People in employee-number order, filled from the calculation.
      const first = cells(lines[1]!);
      const a = result('LY-1');
      expect(first).toEqual([
        '1',
        'LY-1',
        'Chanda Phiri',
        'Teacher',
        '2020-01-15',
        '8500.00',
        '1500.00',
        '',
        a['grossPay']!.amount,
        a['paye']!.amount,
        a['napsa']!.amount,
        a['nhima']!.amount,
        '250.00',
        a['netPay']!.amount,
        'Fixture Bank',
        '0012345601',
        '',
      ]);
      expect(a['grossPay']!.amount).toBe('10000.00');
      const second = cells(lines[2]!);
      expect(second.slice(0, 3)).toEqual(['2', 'LY-2', 'Mutale Zulu']);
      expect(second[6]).toBe('');
      expect(second[12]).toBe('');
      const totals = cells(lines[3]!);
      expect(totals[0]).toBe('Total');
      expect(totals[5]).toBe('12700.00');
      expect(totals[8]).toBe(detail.totals['grossPay']!.amount);
      expect(totals[13]).toBe(detail.totals['netPay']!.amount);
      expect(lines.slice(4)).toEqual([
        '',
        '"Columns ZamPayroll leaves empty: Overtime, Days Worked."',
        '',
      ]);

      const xlsx = await call(
        'GET',
        `/payroll-runs/${run.id}/documents/layout-sheet`,
      );
      expect(xlsx.statusCode).toBe(200);
      expect(xlsx.headers['content-type']).toContain('spreadsheetml');
      expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK');

      // ADR 0019: an Accountant gets the sheet without bank details.
      await reassignRole(pool, owner.companyId, 'owner', 'accountant');
      try {
        const reader = await call(
          'GET',
          `/payroll-runs/${run.id}/documents/layout-sheet?format=csv`,
        );
        expect(reader.statusCode, reader.body).toBe(200);
        const readerLines = reader.body.split('\r\n');
        expect(cells(readerLines[1]!).slice(14, 16)).toEqual(['', '']);
        expect(readerLines).toContain(
          '"Bank details are left out: only Owners, Administrators and Payroll Managers download them."',
        );
        // …and can't stop using the layout.
        expect(
          (await call('POST', '/payroll-layout/stop', { expectedVersion: 1 }))
            .statusCode,
        ).toBe(403);
      } finally {
        await reassignRole(pool, owner.companyId, 'accountant', 'owner');
      }

      // Stop using it: nothing is deleted, the download is gone.
      await ok('POST', '/payroll-layout/stop', { expectedVersion: 1 }, 200);
      expect(await ok('GET', '/payroll-layout', undefined, 200)).toMatchObject({
        layout: { inUse: false, version: 2 },
      });
      expect(
        (await call('GET', `/payroll-runs/${run.id}/documents/layout-sheet`))
          .statusCode,
      ).toBe(404);
      const audit = await pool.query<{ event: string }>(
        `SELECT event_type AS event FROM app.audit_events
         WHERE company_id = $1 AND event_type LIKE 'payroll.layout-%' ORDER BY occurred_at`,
        [owner.companyId],
      );
      expect(audit.rows.map((r) => r.event)).toEqual([
        'payroll.layout-saved',
        'payroll.layout-stopped',
      ]);
    });
  },
);
