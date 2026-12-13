import { randomUUID } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  approveSubmission,
  markBankTested,
  rejectSubmission,
} from '../src/modules/banking/application/bank-format-library.js';
import {
  addPaidEmployee,
  preparePayrollCompany,
  runPayroll,
  type ApiCall,
} from './helpers/payroll-fixture.js';
import { reassignRole } from './helpers/roles.js';
import { setTrustedTenant } from './helpers/tenant-context.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

// Fictional people, banks and accounts only.
const debitAccount = '0091000777';
const template =
  'Beneficiary Name,Account Number,Branch Code,Amount,Currency,Narration,Value Date,Debit Account\r\n';
const b64 = (text: string | Uint8Array) => Buffer.from(text).toString('base64');
const cents = (amount: string) => BigInt(amount.replace('.', ''));

interface Session {
  companyId: string;
  cookie: string;
  csrf: string;
}

describe.runIf(url && migrationUrl)('bank payment templates', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let a: Session;
  let b: Session;
  let finalizedRun: string;
  let approvedRun: string;
  let netPay: string;
  let customDefinition: Record<string, unknown>;
  let configurationId: string;
  let submissionId: string;
  const marker = `bank-${randomUUID().slice(0, 8)}`;
  // Letters only: shared names may not hold long numbers.
  const productName = `Example bulk salary CSV ${marker.replace(/\d/g, (d) => 'abcdefghij'[Number(d)]!)}`;
  let address = 0;
  const request = (
    who: Session,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH',
    path: string,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url: `/api/companies/${who.companyId}${path}`,
      headers: { cookie: who.cookie, 'x-csrf-token': who.csrf },
      remoteAddress: `198.51.100.${(address++ % 250) + 1}`,
      ...(payload !== undefined ? { payload: payload as object } : {}),
    });
  const callFor =
    (who: Session): ApiCall =>
    (method, path, payload) =>
      request(who, method as 'POST', path, payload);
  async function register(code: string): Promise<Session> {
    const registered = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.253',
      payload: await withWorkspaceInvitation({
        companyCode: code,
        companyName: `Bank Fixture ${code}`,
        displayName: 'Fixture Owner',
        email: `${code}@example.com`,
        password: 'Correct horse battery staple 2026!',
      }),
    });
    expect(registered.statusCode, registered.body).toBe(201);
    return {
      companyId: registered.json<{ companies: { id: string }[] }>()
        .companies[0]!.id,
      cookie: registered.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      csrf: registered.json<{ csrfToken: string }>().csrfToken,
    };
  }
  async function asRole<T>(who: Session, role: string, work: () => Promise<T>) {
    await reassignRole(migrator, who.companyId, 'owner', role);
    try {
      return await work();
    } finally {
      await reassignRole(migrator, who.companyId, role, 'owner');
    }
  }
  const preview = (who: Session, runId: string, config: string) =>
    request(
      who,
      'GET',
      `/payroll-runs/${runId}/bank-payment-preview?configurationId=${config}`,
    );
  const download = (
    who: Session,
    runId: string,
    config: string,
    acknowledged = true,
  ) =>
    request(who, 'POST', `/payroll-runs/${runId}/bank-payment-file`, {
      configurationId: config,
      acknowledged,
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
    a = await register(`${marker}-a`);
    b = await register(`${marker}-b`);
    const call = callFor(a);
    const { configurationId: statutory } = await preparePayrollCompany(
      call,
      '2026',
    );
    const ids: string[] = [];
    for (const person of [
      {
        employeeNumber: 'B-001',
        givenName: 'Chanda',
        familyName: 'Fixture',
        salary: '10000.00',
        accountNumber: '0012300101',
      },
      // Same account as B-001: must be flagged, never silently merged.
      {
        employeeNumber: 'B-002',
        givenName: 'Mutale',
        familyName: 'Fixture',
        salary: '12000.00',
        accountNumber: '0012300101',
      },
      {
        employeeNumber: 'B-003',
        givenName: 'Bwalya',
        familyName: 'Fixture',
        salary: '8000.00',
        bankDetails: false,
      },
      // Formula-looking account name: excluded, never altered.
      {
        employeeNumber: 'B-004',
        givenName: '=Mwila',
        familyName: 'Fixture',
        salary: '9000.00',
        accountNumber: '0012300404',
      },
    ])
      ids.push(
        (await addPaidEmployee(call, { ...person, startsOn: '2026-01-01' }))
          .employeeId,
      );
    finalizedRun = (
      await runPayroll(call, {
        configurationId: statutory,
        code: 'BANK-JAN',
        startsOn: '2026-01-01',
        endsOn: '2026-01-31',
        employeeIds: ids,
      })
    ).runId;
    approvedRun = (
      await runPayroll(call, {
        configurationId: statutory,
        code: 'BANK-FEB',
        startsOn: '2026-02-01',
        endsOn: '2026-02-28',
        employeeIds: ids,
        finalize: false,
      })
    ).runId;
    netPay = (await request(a, 'GET', `/payroll-runs/${finalizedRun}`)).json<{
      totals: Record<string, { amount: string }>;
    }>().totals['netPay']!.amount;
  }, 300_000);

  afterAll(async () => {
    // The library is global: remove what this run approved into it, and the
    // fixture rows that depend on it, so other companies never see it.
    if (migrator && a && b) {
      const companies = [a.companyId, b.companyId];
      await migrator.query(
        'DELETE FROM app.bank_payment_exports WHERE company_id = ANY($1::uuid[])',
        [companies],
      );
      await migrator.query(
        'DELETE FROM app.bank_payment_configurations WHERE company_id = ANY($1::uuid[])',
        [companies],
      );
      await migrator.query(
        'DELETE FROM app.bank_format_submissions WHERE company_id = ANY($1::uuid[])',
        [companies],
      );
      await migrator.query(
        'DELETE FROM app.bank_formats WHERE format_key = $1',
        [`${marker}-salary-csv`],
      );
    }
    await migrator?.end();
    await app?.close();
  });

  it('lists the banks and the approved library, with the generic layout for any bank', async () => {
    const response = await request(a, 'GET', '/bank-payments');
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json<{
      banks: string[];
      formats: { productName: string; bankName: string; status: string }[];
      configurations: unknown[];
    }>();
    expect(body.banks).toContain('Zambia National Commercial Bank');
    expect(body.formats).toContainEqual(
      expect.objectContaining({
        productName: 'ZamPayroll standard salary CSV',
        bankName: 'Any bank',
        status: 'structurally_validated',
      }),
    );
    expect(body.configurations).toEqual([]);
  });

  it('analyses an uploaded template in memory and refuses non-CSV files', async () => {
    const analysed = await request(a, 'POST', '/bank-payments/analyse', {
      fileName: 'bank.csv',
      contentBase64: b64(template),
    });
    expect(analysed.statusCode, analysed.body).toBe(200);
    const analysis = analysed.json<{
      columns: { suggestion: { field?: string } }[];
      definition: Record<string, unknown> & {
        columns: Record<string, unknown>[];
      };
    }>();
    expect(analysis.columns.map((c) => c.suggestion.field)).toEqual([
      'beneficiaryName',
      'accountNumber',
      'branchCode',
      'amount',
      'currency',
      'reference',
      'paymentDate',
      undefined,
    ]);
    // The customer turns the last column into a company value.
    customDefinition = {
      ...analysis.definition,
      columns: analysis.definition.columns.map((column, index) =>
        index === 7
          ? {
              ...column,
              source: {
                kind: 'company',
                key: 'debitAccount',
                label: 'Debit account',
              },
              required: true,
            }
          : column,
      ),
    };
    expect(
      (
        await request(a, 'POST', '/bank-payments/analyse', {
          fileName: 'bank.xlsx',
          contentBase64: b64(template),
        })
      ).statusCode,
    ).toBe(400);
    const zip = await request(a, 'POST', '/bank-payments/analyse', {
      fileName: 'bank.csv',
      contentBase64: b64(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])),
    });
    expect(zip.statusCode).toBe(400);
    expect(zip.json<{ message: string }>().message).toMatch(/Excel or Word/);
    const noCsrf = await app.inject({
      method: 'POST',
      url: `/api/companies/${a.companyId}/bank-payments/analyse`,
      headers: { cookie: a.cookie },
      payload: { fileName: 'bank.csv', contentBase64: b64(template) },
    });
    expect(noCsrf.statusCode).toBe(403);
  });

  it('validates before saving: mandatory fields and company values', async () => {
    const missing = await request(a, 'POST', '/bank-payments/validate', {
      definition: customDefinition,
      companyValues: {},
    });
    expect(
      missing.json<{ valid: boolean; issues: { message: string }[] }>(),
    ).toMatchObject({ valid: false });
    const noReference = {
      ...customDefinition,
      columns: (
        customDefinition['columns'] as { source: { field?: string } }[]
      ).map((c) =>
        c.source.field === 'reference'
          ? { ...c, source: { kind: 'blank' }, required: false }
          : c,
      ),
    };
    const refused = await request(a, 'POST', '/bank-payments/configurations', {
      name: 'No reference',
      bankName: 'Zambia National Commercial Bank',
      source: { kind: 'custom', definition: noReference },
      companyValues: { debitAccount },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json<{ message: string }>().message).toMatch(
      /Payment reference/,
    );
    const valid = await request(a, 'POST', '/bank-payments/validate', {
      definition: customDefinition,
      companyValues: { debitAccount },
    });
    expect(valid.json<{ valid: boolean }>().valid).toBe(true);
  });

  it('saves a company template, and submits only its structure for library review', async () => {
    const saved = await request(a, 'POST', '/bank-payments/configurations', {
      name: 'Salary upload',
      bankName: 'Zambia National Commercial Bank',
      source: {
        kind: 'custom',
        definition: customDefinition,
        submitToLibrary: { productName },
      },
      companyValues: { debitAccount },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    ({ id: configurationId, submissionId } = saved.json<{
      id: string;
      submissionId: string;
    }>());
    expect(saved.json()).toMatchObject({
      version: 1,
      status: 'structurally_validated',
    });
    const stored = await migrator.query<{
      definition: unknown;
      reviewStatus: string;
    }>(
      `SELECT definition, review_status AS "reviewStatus" FROM app.bank_format_submissions WHERE id = $1`,
      [submissionId],
    );
    expect(stored.rows[0]!.reviewStatus).toBe('pending');
    expect(JSON.stringify(stored.rows[0]!.definition)).not.toContain(
      debitAccount,
    );
    // Submitted is not approved: no other company can see it yet.
    const other = (await request(b, 'GET', '/bank-payments')).json<{
      formats: { productName: string }[];
    }>();
    expect(other.formats.map((f) => f.productName)).not.toContain(productName);
  });

  it('refuses to export a payroll that is not finalized', async () => {
    const response = await preview(a, approvedRun, configurationId);
    expect(response.statusCode).toBe(409);
    expect((await download(a, approvedRun, configurationId)).statusCode).toBe(
      409,
    );
  });

  it('previews counts, exclusions with reasons, warnings and an exact reconciliation', async () => {
    const response = await preview(a, finalizedRun, configurationId);
    expect(response.statusCode, response.body).toBe(200);
    const summary = response.json<{
      employees: number;
      paymentCount: number;
      excludedCount: number;
      total: string;
      currency: string;
      excluded: { employeeNumber: string; amount: string; reasons: string[] }[];
      warnings: string[];
      errors: string[];
      configuration: { version: number; status: string };
      reconciliation: {
        status: string;
        approvedNetPay: string;
        fileTotal: string;
        excludedTotal: string;
      };
      canDownload: boolean;
      requiresAcknowledgement: boolean;
    }>();
    expect(summary).toMatchObject({
      employees: 4,
      paymentCount: 2,
      excludedCount: 2,
      currency: 'ZMW',
      errors: [],
      canDownload: true,
      requiresAcknowledgement: true,
    });
    expect(summary.configuration).toMatchObject({
      version: 1,
      status: 'structurally_validated',
    });
    const reasons = Object.fromEntries(
      summary.excluded.map((e) => [e.employeeNumber, e.reasons.join(' ')]),
    );
    expect(reasons['B-003']).toMatch(/No bank account number/);
    expect(reasons['B-004']).toMatch(/formula/);
    expect(summary.warnings.join()).toMatch(
      /B-001, B-002 are paid into the same account \(ending 0101\)/,
    );
    expect(summary.warnings.join()).not.toContain('0012300101');
    expect(summary.reconciliation.status).toBe('balanced_with_exclusions');
    expect(summary.reconciliation.approvedNetPay).toBe(netPay);
    expect(
      cents(summary.reconciliation.fileTotal) +
        cents(summary.reconciliation.excludedTotal),
    ).toBe(cents(netPay));
    expect(summary.total).toBe(summary.reconciliation.fileTotal);
  });

  it('downloads only after acknowledgement, with exact amounts and leading zeros, and records the export', async () => {
    expect(
      (await download(a, finalizedRun, configurationId, false)).statusCode,
    ).toBe(409);
    const response = await download(a, finalizedRun, configurationId);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    const rows = parse(response.body) as string[][];
    expect(rows[0]).toEqual([
      'Beneficiary Name',
      'Account Number',
      'Branch Code',
      'Amount',
      'Currency',
      'Narration',
      'Value Date',
      'Debit Account',
    ]);
    expect(rows.slice(1).map((r) => r[1])).toEqual([
      '0012300101',
      '0012300101',
    ]);
    expect(
      rows
        .slice(1)
        .every(
          (r) =>
            r[4] === 'ZMW' && r[7] === debitAccount && r[6] === '2026-01-31',
        ),
    ).toBe(true);
    const fileTotal = rows.slice(1).reduce((t, r) => t + cents(r[3]!), 0n);
    expect(fileTotal.toString()).toBe(
      cents(response.headers['x-payment-total'] as string).toString(),
    );
    expect(response.body).not.toContain('Mwila');
    const exported = await migrator.query<{
      total: string;
      payments: number;
      excluded: number;
      version: number;
    }>(
      `SELECT total_minor::text AS total, payment_count AS payments, excluded_count AS excluded, configuration_version AS version
         FROM app.bank_payment_exports WHERE company_id = $1 AND configuration_id = $2`,
      [a.companyId, configurationId],
    );
    expect(exported.rows).toEqual([
      { total: fileTotal.toString(), payments: 2, excluded: 2, version: 1 },
    ]);
    const audit = await migrator.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM app.audit_events WHERE company_id = $1 AND event_type = 'payroll.document-downloaded' AND metadata->>'kind' = 'bank-payment-file'`,
      [a.companyId],
    );
    expect(audit.rows.map((r) => r.metadata)).toEqual([
      expect.objectContaining({
        employees: 2,
        excluded: 2,
        template_version: 1,
      }),
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain('0012300101');
  });

  it('records a bank test only after a file was exported with the template', async () => {
    const fresh = await request(a, 'POST', '/bank-payments/configurations', {
      name: 'Untested',
      bankName: 'Zambia National Commercial Bank',
      source: { kind: 'custom', definition: customDefinition },
      companyValues: { debitAccount },
    });
    expect(fresh.statusCode, fresh.body).toBe(201);
    const early = await request(
      a,
      'POST',
      `/bank-payments/configurations/${fresh.json<{ id: string }>().id}/bank-tested`,
      { reference: 'BANK-ACK-1' },
    );
    expect(early.statusCode).toBe(409);
    const tested = await request(
      a,
      'POST',
      `/bank-payments/configurations/${configurationId}/bank-tested`,
      { reference: 'BANK-ACK-1' },
    );
    expect(tested.statusCode, tested.body).toBe(204);
    const row = await migrator.query(
      `SELECT status FROM app.bank_payment_configurations WHERE id = $1`,
      [configurationId],
    );
    expect(row.rows[0]).toEqual({ status: 'bank_tested' });
  });

  it('keeps old versions for history and refuses new files with a replaced version', async () => {
    const next = await request(a, 'POST', '/bank-payments/configurations', {
      name: 'Salary upload',
      bankName: 'Zambia National Commercial Bank',
      source: { kind: 'custom', definition: customDefinition },
      companyValues: { debitAccount: '0091000888' },
      supersedesId: configurationId,
    });
    expect(next.statusCode, next.body).toBe(201);
    expect(next.json()).toMatchObject({ version: 2 });
    const old = await preview(a, finalizedRun, configurationId);
    expect(
      old.json<{ canDownload: boolean; errors: string[] }>(),
    ).toMatchObject({ canDownload: false });
    expect((await download(a, finalizedRun, configurationId)).statusCode).toBe(
      409,
    );
    const history = await migrator.query(
      `SELECT count(*)::int AS n FROM app.bank_payment_exports WHERE configuration_id = $1`,
      [configurationId],
    );
    expect(history.rows[0]).toEqual({ n: 1 });
    await expect(
      migrator.query(
        `UPDATE app.bank_payment_configurations SET definition = '{}'::jsonb WHERE id = $1`,
        [configurationId],
      ),
    ).rejects.toThrow(/never changes/);
  });

  it('needs payments.export for every bank template route', async () => {
    await asRole(a, 'accountant', async () => {
      expect((await request(a, 'GET', '/bank-payments')).statusCode).toBe(403);
      expect((await preview(a, finalizedRun, configurationId)).statusCode).toBe(
        403,
      );
      expect(
        (await download(a, finalizedRun, configurationId)).statusCode,
      ).toBe(403);
      expect(
        (
          await request(a, 'POST', '/bank-payments/analyse', {
            fileName: 'bank.csv',
            contentBase64: b64(template),
          })
        ).statusCode,
      ).toBe(403);
    });
    // Directly in the database: without payments.export nothing is visible.
    const runtime = new Pool({ connectionString: url, max: 1 });
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await setTrustedTenant(client, a.companyId, [
        'company.view',
        'reports.view',
      ]);
      expect(
        (await client.query('SELECT id FROM app.bank_payment_configurations'))
          .rowCount,
      ).toBe(0);
      await client.query('ROLLBACK');
    } finally {
      client.release();
      await runtime.end();
    }
  });

  it('never shows one company another company’s templates, files or submissions', async () => {
    const list = (await request(b, 'GET', '/bank-payments')).json<{
      configurations: unknown[];
      submissions: unknown[];
    }>();
    expect(list.configurations).toEqual([]);
    expect(list.submissions).toEqual([]);
    expect((await preview(b, finalizedRun, configurationId)).statusCode).toBe(
      404,
    );
    expect(
      (
        await request(
          b,
          'POST',
          `/bank-payments/configurations/${configurationId}/retire`,
          {},
        )
      ).statusCode,
    ).toBe(404);
    // Company B is not a member of A.
    const crossed = await app.inject({
      method: 'GET',
      url: `/api/companies/${a.companyId}/bank-payments`,
      headers: { cookie: b.cookie },
    });
    expect(crossed.statusCode).toBe(403);
  });

  it('makes an approved submission reusable by another company, without the first company’s values', async () => {
    const approved = await approveSubmission(migrator, {
      submissionId,
      formatKey: `${marker}-salary-csv`,
      operator: 'Fixture Operator',
    });
    expect(approved.version).toBe(1);
    const library = await migrator.query<{
      definition: unknown;
      origin: string;
      status: string;
    }>(
      `SELECT definition, origin, status FROM app.bank_formats WHERE id = $1`,
      [approved.formatId],
    );
    expect(library.rows[0]).toMatchObject({
      origin: 'customer_submission',
      status: 'structurally_validated',
    });
    expect(JSON.stringify(library.rows[0])).not.toMatch(
      new RegExp(`${debitAccount}|${a.companyId}`),
    );
    const seen = (await request(a, 'GET', '/bank-payments')).json<{
      submissions: { reviewStatus: string }[];
    }>();
    expect(seen.submissions[0]).toMatchObject({ reviewStatus: 'approved' });
    // Company B picks the bank, sees the format and adopts it: no upload.
    const formats = (await request(b, 'GET', '/bank-payments')).json<{
      formats: {
        id: string;
        bankName: string;
        definition: { columns: { source: { kind: string; key?: string } }[] };
      }[];
    }>().formats;
    const format = formats.find((f) => f.id === approved.formatId);
    expect(format?.bankName).toBe('Zambia National Commercial Bank');
    expect(
      format?.definition.columns
        .filter((c) => c.source.kind === 'company')
        .map((c) => c.source.key),
    ).toEqual(['debitAccount']);
    const wrongBank = await request(
      b,
      'POST',
      '/bank-payments/configurations',
      {
        name: 'Ours',
        bankName: 'Indo-Zambia Bank',
        source: { kind: 'library', formatId: approved.formatId },
        companyValues: { debitAccount: '0092000111' },
      },
    );
    expect(wrongBank.statusCode).toBe(400);
    const adopted = await request(b, 'POST', '/bank-payments/configurations', {
      name: 'Ours',
      bankName: 'Zambia National Commercial Bank',
      source: { kind: 'library', formatId: approved.formatId },
      companyValues: { debitAccount: '0092000111' },
    });
    expect(adopted.statusCode, adopted.body).toBe(201);
    const bConfigs = (await request(b, 'GET', '/bank-payments')).json<{
      configurations: {
        formatId: string;
        companyValues: Record<string, string>;
      }[];
    }>().configurations;
    expect(bConfigs).toEqual([
      expect.objectContaining({
        formatId: approved.formatId,
        companyValues: { debitAccount: '0092000111' },
      }),
    ]);
    // Reviewed once; evidence is needed for "bank tested".
    await expect(
      rejectSubmission(migrator, {
        submissionId,
        reason: 'Second review',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow();
    await expect(
      markBankTested(migrator, {
        formatId: approved.formatId,
        evidence: 'ok',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow(/evidence/);
    await expect(
      migrator.query(
        `UPDATE app.bank_formats SET definition = '{}'::jsonb WHERE id = $1`,
        [approved.formatId],
      ),
    ).rejects.toThrow(/never changes/);
  });

  it('refuses to share a layout that carries company details, and saves nothing', async () => {
    const leaking = {
      ...customDefinition,
      columns: (
        customDefinition['columns'] as { source: { kind: string } }[]
      ).map((c) =>
        c.source.kind === 'company'
          ? {
              ...c,
              source: {
                kind: 'company',
                key: 'debitAccount',
                label: `Debit account ${debitAccount}`,
              },
            }
          : c,
      ),
    };
    const count = async () =>
      (
        await migrator.query<{ n: number }>(
          `SELECT (SELECT count(*) FROM app.bank_format_submissions WHERE company_id = $1)
              + (SELECT count(*) FROM app.bank_payment_configurations WHERE company_id = $1) AS n`,
          [a.companyId],
        )
      ).rows[0]!.n;
    const before = await count();
    const refused = await request(a, 'POST', '/bank-payments/configurations', {
      name: 'Leaky',
      bankName: 'Zambia National Commercial Bank',
      source: {
        kind: 'custom',
        definition: leaking,
        submitToLibrary: { productName: 'Leaky CSV' },
      },
      companyValues: { debitAccount },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json<{ message: string }>().message).toMatch(
      /Put the value in the field/,
    );
    expect(await count()).toBe(before);
  });

  it('gives the runtime role no way to publish to the library or approve a submission', async () => {
    const runtime = new Pool({ connectionString: url, max: 1 });
    const client = await runtime.connect();
    try {
      for (const sql of [
        `INSERT INTO app.bank_formats (id, format_key, version, bank_name, product_name, origin, status, definition, approved_by)
         VALUES (gen_random_uuid(), 'sneaky', 1, 'Any bank', 'Sneaky', 'zampayroll', 'structurally_validated', '{}'::jsonb, 'Nobody')`,
        `UPDATE app.bank_formats SET status = 'bank_tested'`,
        `UPDATE app.bank_format_submissions SET review_status = 'approved'`,
        `DELETE FROM app.bank_payment_configurations`,
      ]) {
        await client.query('BEGIN');
        await setTrustedTenant(client, a.companyId);
        await expect(client.query(sql)).rejects.toThrow(/permission denied/);
        await client.query('ROLLBACK');
      }
    } finally {
      client.release();
      await runtime.end();
    }
  });

  it('refuses at approval a submission carrying company details, even one that bypassed the API', async () => {
    const membership = (
      await migrator.query<{ id: string }>(
        `SELECT id FROM app.company_memberships WHERE company_id = $1 LIMIT 1`,
        [a.companyId],
      )
    ).rows[0]!.id;
    const crafted = randomUUID();
    const definition = {
      ...customDefinition,
      columns: [
        ...(customDefinition['columns'] as object[]),
        {
          header: 'Payer',
          source: { kind: 'fixed', value: 'payroll@fixture.example' },
          required: false,
          characters: 'any',
        },
      ],
    };
    await migrator.query(
      `INSERT INTO app.bank_format_submissions (id, company_id, submitted_by_membership_id, bank_name, product_name, definition)
       VALUES ($1, $2, $3, 'Zambia National Commercial Bank', 'Crafted CSV', $4::jsonb)`,
      [crafted, a.companyId, membership, JSON.stringify(definition)],
    );
    await expect(
      approveSubmission(migrator, {
        submissionId: crafted,
        formatKey: `${marker}-crafted`,
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow(/fixed text contains/);
    const state = await migrator.query(
      `SELECT review_status AS status, (SELECT count(*)::int FROM app.bank_formats WHERE format_key = $2) AS formats
         FROM app.bank_format_submissions WHERE id = $1`,
      [crafted, `${marker}-crafted`],
    );
    expect(state.rows[0]).toEqual({ status: 'pending', formats: 0 });
  });

  it('keeps company values and account numbers out of audit events, export records and the library', async () => {
    const secrets = [
      debitAccount,
      '0091000888',
      '0092000111',
      '0012300101',
      '0012300404',
    ];
    const rows = await migrator.query<{ text: string }>(
      `SELECT (SELECT coalesce(jsonb_agg(to_jsonb(e)), '[]') FROM app.audit_events e WHERE e.company_id = ANY($1::uuid[]))::text
           || (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]') FROM app.bank_payment_exports x WHERE x.company_id = ANY($1::uuid[]))::text
           || (SELECT coalesce(jsonb_agg(to_jsonb(f)), '[]') FROM app.bank_formats f)::text
           || (SELECT coalesce(jsonb_agg(s.definition), '[]') FROM app.bank_format_submissions s WHERE s.company_id = ANY($1::uuid[]))::text AS text`,
      [[a.companyId, b.companyId]],
    );
    for (const value of secrets)
      expect(rows.rows[0]!.text).not.toContain(value);
  });
});
