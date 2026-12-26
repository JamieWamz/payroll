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
import { pdfText } from './helpers/pdf-text.js';
import { reassignRole } from './helpers/roles.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

/** Fictional identifiers; each is distinct so its absence proves something. */
const people = [
  {
    employeeNumber: 'R-001',
    givenName: 'Chanda',
    familyName: 'Fixture',
    salary: '10000.00',
    accountNumber: '6200000101',
  },
  {
    // Formula-looking name: must stay text in every file.
    employeeNumber: 'R-002',
    givenName: '=Mutale',
    familyName: 'Fixture',
    salary: '45000.00',
    accountNumber: '6200000202',
  },
  {
    // No bank details recorded before finalization.
    employeeNumber: 'R-003',
    givenName: 'Bwalya',
    familyName: 'Fixture',
    salary: '8000.00',
    bankDetails: false,
  },
] as const;
const accountNumbers = ['6200000101', '6200000202'];

/** Parses the quoted CSV the API writes (no embedded newlines). */
function parseCsv(body: string): string[][] {
  return body
    .replace(/\r\n$/, '')
    .split('\r\n')
    .map((line) =>
      line === ''
        ? []
        : [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) =>
            m[1]!.replaceAll('""', '"'),
          ),
    );
}

const cents = (amount: string) => BigInt(amount.replace('.', ''));

describe.runIf(url && migrationUrl)('payroll reports and payment files', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let companyId: string;
  let session: { cookie: string; csrf: string };
  let finalizedRun: string;
  let approvedRun: string;
  let netPay: string;
  const marker = `reports-${randomUUID().slice(0, 8)}`;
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
  const doc = (runId: string, kind: string, format?: string) =>
    get(
      `/payroll-runs/${runId}/documents/${kind}${format ? `?format=${format}` : ''}`,
    );
  async function asRole<T>(role: string, work: () => Promise<T>) {
    await reassignRole(migrator, companyId, 'owner', role);
    try {
      return await work();
    } finally {
      await reassignRole(migrator, companyId, role, 'owner');
    }
  }
  const downloads = async (kind: string) =>
    (
      await migrator.query<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM app.audit_events WHERE company_id = $1 AND event_type = 'payroll.document-downloaded' AND metadata->>'kind' = $2 ORDER BY occurred_at`,
        [companyId, kind],
      )
    ).rows.map((row) => row.metadata);

  beforeAll(async () => {
    const environment = loadEnvironment({
      DATABASE_URL: url,
      NODE_ENV: 'test',
      // This suite downloads every report kind and format in a few seconds
      // from one session; the per-session limit has its own tests
      // (expensive-request-limit.test.ts).
      EXPENSIVE_REQUESTS_PER_MINUTE: '600',
    });
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.252',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Reports Fixture School',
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
    const employeeIds: string[] = [];
    for (const person of people)
      employeeIds.push(
        (await addPaidEmployee(call, { ...person, startsOn: '2026-01-01' }))
          .employeeId,
      );
    finalizedRun = (
      await runPayroll(call, {
        configurationId,
        code: 'REP-JAN',
        startsOn: '2026-01-01',
        endsOn: '2026-01-31',
        employeeIds,
      })
    ).runId;
    approvedRun = (
      await runPayroll(call, {
        configurationId,
        code: 'REP-FEB',
        startsOn: '2026-02-01',
        endsOn: '2026-02-28',
        employeeIds,
        finalize: false,
      })
    ).runId;
    netPay = (await get(`/payroll-runs/${finalizedRun}`)).json<{
      totals: Record<string, { amount: string }>;
    }>().totals['netPay']!.amount;
  }, 300_000);

  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  describe('universal payment schedule', () => {
    it('gives a Payroll Manager the fixed columns, account numbers and a reconciling total', async () => {
      const response = await asRole('payroll-manager', () =>
        doc(finalizedRun, 'payment-schedule'),
      );
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(response.headers['content-disposition']).toBe(
        `attachment; filename="payment-schedule-${finalizedRun}.csv"`,
      );
      const rows = parseCsv(response.body);
      expect(rows[0]).toEqual([
        'Employee number',
        'Employee name',
        'Bank',
        'Branch code',
        'Account number',
        'Amount (ZMW)',
        'Reference',
      ]);
      expect(rows[1]).toEqual([
        'R-001',
        'Chanda Fixture',
        'Fixture Bank',
        '001',
        '6200000101',
        expect.stringMatching(/^\d+\.\d{2}$/),
        expect.stringMatching(/^ZP[0-9A-F]{18}$/),
      ]);
      // Formula-looking text is neutralised.
      expect(rows[2]!.slice(0, 5)).toEqual([
        'R-002',
        "'=Mutale Fixture",
        'Fixture Bank',
        '001',
        '6200000202',
      ]);
      const payable = cents(rows[1]![5]!) + cents(rows[2]![5]!);
      expect(rows[3]).toEqual([
        'Total',
        '2 payments',
        '',
        '',
        '',
        `${payable / 100n}.${String(payable % 100n).padStart(2, '0')}`,
        '',
      ]);
      // R-003 is flagged apart, never given invented details.
      expect(rows[4]).toEqual([]);
      expect(rows[5]![0]).toMatch(/^Missing bank details: /);
      expect(rows[6]).toEqual([
        'R-003',
        'Bwalya Fixture',
        '',
        '',
        '',
        expect.stringMatching(/^\d+\.\d{2}$/),
        expect.stringMatching(/^ZP[0-9A-F]{18}$/),
      ]);
      expect(rows[7]!.slice(0, 2)).toEqual([
        'Total missing details',
        '1 employee',
      ]);
      expect(rows[7]![5]).toBe(rows[6]![5]);
      expect(rows[9]).toEqual([
        'Run net pay',
        '3 employees',
        '',
        '',
        '',
        netPay,
        '',
      ]);
      expect(payable + cents(rows[6]![5]!)).toBe(cents(netPay));
      expect(rows).toHaveLength(10);
    });

    it('gives the same schedule as .xlsx, every cell text', async () => {
      const [csvRows, workbook] = await asRole('payroll-manager', async () => [
        parseCsv((await doc(finalizedRun, 'payment-schedule')).body),
        await doc(finalizedRun, 'payment-schedule', 'xlsx'),
      ]);
      const response = workbook as Awaited<ReturnType<typeof doc>>;
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['content-disposition']).toBe(
        `attachment; filename="payment-schedule-${finalizedRun}.xlsx"`,
      );
      const sheet = strFromU8(
        unzipSync(new Uint8Array(response.rawPayload))[
          'xl/worksheets/sheet1.xml'
        ]!,
      );
      expect(sheet).not.toContain('<f');
      expect(sheet).not.toContain('<v>');
      // Same cells as the CSV, row for row.
      const cells = [...sheet.matchAll(/<row r="(\d+)">(.*?)<\/row>/g)].map(
        ([, , row]) =>
          [...row!.matchAll(/<c r="([A-Z]+)\d+"[^>]*><is><t[^>]*>(.*?)<\/t>/g)]
            .map(([, column, text]) => [
              column!,
              text!.replaceAll('&apos;', "'"),
            ])
            .reduce<string[]>((line, [column, text]) => {
              line[column!.charCodeAt(0) - 65] = text!;
              return line;
            }, []),
      );
      const dense = (row: string[]) =>
        Array.from({ length: row.length }, (_, i) => row[i] ?? '');
      expect(cells.map(dense)).toEqual(
        csvRows.map((row) => {
          const trimmed = [...row];
          while (trimmed.length && trimmed.at(-1) === '') trimmed.pop();
          return trimmed;
        }),
      );
      expect(sheet).toContain('6200000101');
    });

    it('records each download with its format and missing count', async () => {
      const events = await downloads('payment-schedule');
      expect(events).toContainEqual({
        kind: 'payment-schedule',
        format: 'csv',
        employees: 3,
        missing_bank_details: 1,
      });
      expect(events).toContainEqual(
        expect.objectContaining({ format: 'xlsx' }),
      );
      // Metadata never carries account numbers or amounts.
      expect(JSON.stringify(events)).not.toMatch(/6200000|\d+\.\d{2}/);
    });

    it('refuses runs that are not finalized and other formats', async () => {
      for (const format of ['csv', 'xlsx'])
        expect(
          (await doc(approvedRun, 'payment-schedule', format)).statusCode,
        ).toBe(409);
      expect(
        (await doc(finalizedRun, 'payment-schedule', 'pdf')).statusCode,
      ).toBe(400);
      expect((await doc(finalizedRun, 'register', 'xlsx')).statusCode).toBe(
        400,
      );
    });
  });

  describe('employer-cost report', () => {
    interface RunView {
      totals: Record<string, { amount: string }>;
    }
    it('lists gross pay and each employer contribution, reconciling with the run', async () => {
      const response = await asRole('accountant', () =>
        doc(finalizedRun, 'employer-cost'),
      );
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['content-disposition']).toBe(
        `attachment; filename="employer-cost-${finalizedRun}.csv"`,
      );
      const rows = parseCsv(response.body);
      expect(rows[0]).toEqual([
        'Employee number',
        'Employee name',
        'Gross pay (ZMW)',
        'NAPSA employer (ZMW)',
        'NHIMA employer (ZMW)',
        'Total employer cost (ZMW)',
      ]);
      expect(rows.slice(1, 4).map((row) => row.slice(0, 2))).toEqual([
        ['R-001', 'Chanda Fixture'],
        ['R-002', "'=Mutale Fixture"],
        ['R-003', 'Bwalya Fixture'],
      ]);
      // Each employee's total is gross plus their contributions.
      for (const row of rows.slice(1, 4)) {
        const [gross, napsa, nhima, total] = row.slice(2).map(cents);
        expect(gross! + napsa! + nhima!).toBe(total);
      }
      const view = (await get(`/payroll-runs/${finalizedRun}`)).json<RunView>();
      const [, label, gross, napsa, nhima, total] = rows[4]!;
      expect(rows[4]![0]).toBe('Total');
      expect(label).toBe('3 employees');
      expect(gross).toBe(view.totals['grossPay']!.amount);
      expect(cents(napsa!) + cents(nhima!)).toBe(
        cents(view.totals['employerContributions']!.amount),
      );
      expect(total).toBe(view.totals['employerCost']!.amount);
      // Column sums equal the total row: nothing invented or dropped.
      for (const column of [2, 3, 4, 5])
        expect(
          rows.slice(1, 4).reduce((sum, row) => sum + cents(row[column]!), 0n),
        ).toBe(cents(rows[4]![column]!));
      expect(rows[5]).toEqual([]);
      expect(rows[6]![0]).toBe('Note');
      // Plain words for the customer, never our internal question numbers.
      expect(rows[6]![1]).toContain('skills development levy');
      expect(rows[6]![1]).toContain(
        'not yet been confirmed with an accountant',
      );
      expect(rows[6]![1]).not.toMatch(/open question|\bS\d+\b/);
      expect(rows).toHaveLength(7);
    });

    it('gives the same figures as a PDF', async () => {
      const response = await doc(finalizedRun, 'employer-cost', 'pdf');
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('application/pdf');
      expect(response.headers['cache-control']).toBe('no-store');
      const text = pdfText(response.rawPayload);
      const view = (await get(`/payroll-runs/${finalizedRun}`)).json<RunView>();
      expect(text).toContain('EMPLOYER COST · REP-JAN');
      expect(text).toContain(view.totals['employerCost']!.amount);
      expect(text).toContain('R-003');
      const words = text.replace(/\s+/g, ' ');
      expect(words).toContain('skills development levy');
      expect(words).toContain('confirmed with an accountant');
      expect(words).not.toMatch(/open question|\bS10\b/);
    });

    it('is refused for unfinalized runs and other formats, and audited', async () => {
      for (const format of ['csv', 'pdf'])
        expect(
          (await doc(approvedRun, 'employer-cost', format)).statusCode,
        ).toBe(409);
      expect(
        (await doc(finalizedRun, 'employer-cost', 'xlsx')).statusCode,
      ).toBe(400);
      const events = await downloads('employer-cost');
      expect(events).toContainEqual({
        kind: 'employer-cost',
        format: 'csv',
        employees: 3,
      });
      expect(events).toContainEqual({
        kind: 'employer-cost',
        format: 'pdf',
        employees: 3,
      });
    });
  });

  describe('report access (P12)', () => {
    const tpins = ['2000000001', '2000000002', '2000000003'];
    const napsa = people.map((p) => `FIXTURE-NAPSA-${p.employeeNumber}`);
    const nhima = people.map((p) => `FIXTURE-NHIMA-${p.employeeNumber}`);
    const noBankNumbers = (label: string, text: string) => {
      for (const account of accountNumbers)
        expect(text, `${label} prints ${account}`).not.toContain(account);
      expect(text, `${label} prints a bank name`).not.toContain('Fixture Bank');
    };
    let payeTemplate: string;
    let salaryTemplate: string;

    beforeAll(async () => {
      const template = async (settings: Record<string, unknown>) => {
        const saved = await call('POST', '/operations', {
          kind: 'export_template',
          settings: {
            sourceReference: 'Synthetic operator template',
            header: true,
            delimiter: ',',
            ...settings,
          },
        });
        expect(saved.statusCode, saved.body).toBe(201);
        return saved.json<{ id: string }>().id;
      };
      payeTemplate = await template({
        name: 'Fixture PAYE layout',
        purpose: 'paye_return',
        columns: [
          { header: 'TPIN', field: 'employeeTpin' },
          { header: 'Taxable', field: 'taxableIncome' },
          { header: 'PAYE', field: 'paye' },
        ],
      });
      salaryTemplate = await template({
        name: 'Fixture salary layout',
        purpose: 'salary_batch',
        bank: 'Zambia National Commercial Bank',
        columns: [
          { header: 'Account', field: 'accountNumber' },
          { header: 'Amount', field: 'netPay' },
          { header: 'Reference', field: 'reference' },
        ],
      });
    });

    it('gives an Accountant tax numbers but no bank account number in every download', async () => {
      await asRole('accountant', async () => {
        const text = async (
          label: string,
          response: Awaited<ReturnType<typeof get>>,
        ) => {
          expect(response.statusCode, `${label}: ${response.body}`).toBe(200);
          return response.headers['content-type'] === 'application/pdf'
            ? pdfText(response.rawPayload)
            : response.body;
        };
        const run = `/payroll-runs/${finalizedRun}`;
        // Documents that print TPIN, NAPSA and NHIMA numbers.
        for (const [label, path] of [
          ['register PDF', `${run}/documents/register?format=pdf`],
          ['payslips PDF', `${run}/documents/payslips`],
        ]) {
          const body = await text(label!, await get(path!));
          for (const number of [...tpins, ...napsa, ...nhima])
            expect(body, `${label} lacks ${number}`).toContain(number);
          noBankNumbers(label!, body);
        }
        for (const [label, path, numbers] of [
          ['PAYE schedule', `${run}/documents/paye`, tpins],
          ['NAPSA schedule', `${run}/documents/napsa`, napsa],
          ['NHIMA schedule', `${run}/documents/nhima`, nhima],
          ['annual working paper', '/annual-tax?year=2026', tpins],
          [
            'PAYE template export',
            `${run}/template-export/${payeTemplate}`,
            tpins,
          ],
        ] as const) {
          const body = await text(label, await get(path));
          for (const number of numbers)
            expect(body, `${label} lacks ${number}`).toContain(number);
          noBankNumbers(label, body);
        }
        // Everything else an Accountant can read about the run.
        for (const [label, path] of [
          ['register CSV', `${run}/documents/register`],
          ['employer-cost CSV', `${run}/documents/employer-cost`],
          ['employer-cost PDF', `${run}/documents/employer-cost?format=pdf`],
          ['run detail', run],
          ['payroll overview', '/payroll-overview'],
          ['bank instructions', `${run}/banking/instructions`],
          ['filing register', `${run}/filings`],
        ])
          noBankNumbers(label!, await text(label!, await get(path!)));
        // A year of TPINs is a payroll download like any other: audited.
        expect(await downloads('annual-tax')).toContainEqual(
          expect.objectContaining({
            kind: 'annual-tax',
            format: 'csv',
            year: 2026,
          }),
        );
        const reconciliation = await call(
          'POST',
          `${run}/banking/reconcile?format=csv`,
          {
            bank: 'Zambia National Commercial Bank',
            from: '2026-01-01',
            to: '2026-01-31',
            csv: 'transactionId,bookingDate,reference,amount,currency\r\nT-1,2026-01-31,UNMATCHED,-1.00,ZMW\r\n',
          },
        );
        expect(reconciliation.statusCode, reconciliation.body).toBe(200);
        noBankNumbers('reconciliation', reconciliation.body);
      });
    });

    it('refuses an Accountant every payment file', async () => {
      await asRole('accountant', async () => {
        const run = `/payroll-runs/${finalizedRun}`;
        for (const path of [
          `${run}/documents/payments`,
          `${run}/documents/payment-schedule`,
          `${run}/documents/payment-schedule?format=xlsx`,
          `${run}/template-export/${salaryTemplate}`,
        ]) {
          const response = await get(path);
          expect(response.statusCode, path).toBe(403);
          noBankNumbers(path, response.body);
        }
        const preview = await call('POST', '/operations/export-preview', {
          templateId: salaryTemplate,
          rows: [
            { accountNumber: '6200000999', netPay: '1.00', reference: 'X-1' },
          ],
        });
        expect(preview.statusCode).toBe(403);
        const fnb = await call('POST', '/operations/fnb-zambia-preview', {});
        expect(fnb.statusCode).toBe(403);
        // Operator templates without bank fields stay available.
        expect(
          (
            await call('POST', '/operations/export-preview', {
              templateId: payeTemplate,
              rows: [
                {
                  employeeTpin: '2000000001',
                  taxableIncome: '1.00',
                  paye: '0.00',
                },
              ],
            })
          ).statusCode,
        ).toBe(200);
      });
    });

    it('gives a Payroll Manager the payment files, audited', async () => {
      await asRole('payroll-manager', async () => {
        const run = `/payroll-runs/${finalizedRun}`;
        const mapped = await get(`${run}/template-export/${payeTemplate}`);
        expect(mapped.statusCode).toBe(200);
        // The payments CSV still refuses incomplete bank details (R-003).
        const payments = await get(`${run}/documents/payments`);
        expect(payments.statusCode).toBe(400);
        expect(payments.json<{ message: string }>().message).toContain(
          'payment schedule',
        );
        noBankNumbers('payments refusal', payments.body);
      });
      expect(await downloads('template-export')).toContainEqual({
        kind: 'template-export',
        format: 'csv',
        employees: 3,
        bank_details: false,
      });
    });
  });
});
