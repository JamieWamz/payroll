// Performance baseline for ZamPayroll (docs/performance.md).
//
//   set -a; . ./.env; set +a
//   node --import tsx scripts/perf/baseline.mjs --yes-seed-this-database [--sizes 300,2000] [--skip-import]
//
// Seeds fictional companies into the database in TEST_DATABASE_URL (your own
// local database, never a shared one) the way an operator and a user would:
// an operator invitation (the same function as `npm run access:workspace`),
// then only the HTTP API, in-process through Fastify's inject, with the real
// PostgreSQL adapter, row-level security and the default 5 s statement
// timeout. Statutory rules are the synthetic TEST fixture used by the
// integration tests, never real rates. Timings exclude network and TLS.
//
// Prints a JSON result and a Markdown table. Writes no personal data: every
// name and identifier is generated.
import { cpus, totalmem } from 'node:os';

import pg from 'pg';

import { buildApp } from '../../apps/api/src/app.ts';
import { loadEnvironment } from '../../apps/api/src/config/environment.ts';
import { createPostgresDatabase } from '../../apps/api/src/infrastructure/database.ts';
import { importLimits } from '../../apps/api/src/modules/workforce/import/limits.ts';
import { messyPayrollWorkbook } from '../../apps/api/test/fixtures/import/build-workbooks.ts';

import { createSeeder, expectStatus, round, stats, timed } from './seed.mjs';

const args = process.argv.slice(2);
if (!args.includes('--yes-seed-this-database')) {
  console.error(
    'This adds fictional companies to the database in TEST_DATABASE_URL.\n' +
      'Use only your own local database, then pass --yes-seed-this-database.',
  );
  process.exit(2);
}
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const sizes = option('--sizes', '300,2000').split(',').map(Number);
const skipImport = args.includes('--skip-import');
const concurrency = Number(option('--concurrency', '4'));

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
if (!url || !migrationUrl) {
  console.error(
    'TEST_DATABASE_URL and TEST_DATABASE_MIGRATION_URL are required.',
  );
  process.exit(2);
}

const environment = loadEnvironment({
  DATABASE_URL: url,
  // Two-step sign-in off and no email poller, as in the integration tests.
  NODE_ENV: 'test',
});
const app = await buildApp({
  environment,
  database: createPostgresDatabase(environment),
});
const operatorPool = new pg.Pool({ connectionString: migrationUrl, max: 1 });
const { registerCompany, prepareRules, seedByImport } = createSeeder(
  app,
  operatorPool,
);

async function addEmployee(call, i) {
  const number = `PF-${String(i + 1).padStart(5, '0')}`;
  const created = expectStatus(
    await call('POST', '/employees', {
      employeeNumber: number,
      givenName: `Given${i}`,
      familyName: `Family${i % 397}`,
      employment: { positionTitle: 'Clerk', startsOn: '2026-01-01' },
    }),
    201,
    'employee',
  ).json();
  const employment = `/employments/${created.employment.id}`;
  expectStatus(
    await call('POST', `${employment}/salaries`, {
      amount: `${4000 + (i % 50) * 250}.00`,
      startsOn: '2026-01-01',
    }),
    201,
    'salary',
  );
  expectStatus(
    await call('POST', `${employment}/components`, {
      code: 'HOUSING',
      name: 'Housing allowance',
      kind: 'allowance',
      amount: '1500.00',
      startsOn: '2026-01-01',
    }),
    201,
    'component',
  );
  expectStatus(
    await call('PUT', `/employees/${created.id}/payroll-details`, {
      expectedVersion: 0,
      details: {
        tpin: `3${String(i).padStart(9, '0')}`,
        napsaNumber: `PERF-NAPSA-${i}`,
        nhimaNumber: `PERF-NHIMA-${i}`,
        bankName: 'Perf Fixture Bank',
        accountName: `Given${i} Family${i % 397}`,
        accountNumber: String(9000000000 + i),
        branchCode: '001',
      },
    }),
    200,
    'payroll details',
  );
  return created.id;
}

async function inBatches(count, worker, callers) {
  const results = new Array(count);
  let next = 0;
  await Promise.all(
    callers.map(async (caller) => {
      while (next < count) {
        const i = next++;
        results[i] = await worker(caller, i);
      }
    }),
  );
  return results;
}

async function measureList(call, size) {
  const pages = {
    first: '?limit=50&offset=0',
    middle: `?limit=50&offset=${Math.floor(size / 2)}`,
    last: `?limit=50&offset=${Math.max(0, size - 50)}`,
    'limit 100, sort by number': '?limit=100&offset=0&sort=number',
    search: '?limit=50&search=family39',
  };
  const out = {};
  for (const [name, query] of Object.entries(pages)) {
    const samples = [];
    for (let r = 0; r < 12; r++) {
      const { ms, value } = await timed(() =>
        call('GET', `/employees${query}`),
      );
      expectStatus(value, 200, `list ${name}`);
      if (r >= 2) samples.push(ms); // two warm-up requests
    }
    out[name] = stats(samples);
  }
  return out;
}

async function measurePayroll(call, rulesId, employeeIds) {
  const result = {};
  const period = expectStatus(
    await call('POST', '/payroll-periods', {
      code: 'JAN-2026',
      startsOn: '2026-01-01',
      endsOn: '2026-01-31',
      paymentDate: '2026-01-31',
    }),
    201,
    'period',
  ).json().id;
  const create = await timed(() =>
    call('POST', '/payroll-runs', {
      payrollPeriodId: period,
      statutoryConfigurationId: rulesId,
      employeeIds,
    }),
  );
  result.createRunMs = round(create.ms);
  if (create.value.statusCode !== 201) {
    result.createRunStatus = create.value.statusCode;
    result.createRunError = create.value.json().message;
    return result;
  }
  const runId = create.value.json().id;
  const steps = [
    ['calculateMs', 'calculate', { expectedVersion: 1 }],
    ['approveMs', 'approve', { expectedVersion: 2, confirmed: true }],
    ['finalizeMs', 'finalize', { expectedVersion: 3, confirmed: true }],
  ];
  for (const [key, step, payload] of steps) {
    const { ms, value } = await timed(() =>
      call('POST', `/payroll-runs/${runId}/${step}`, payload),
    );
    result[key] = round(ms);
    if (value.statusCode !== 200) {
      result[`${step}Status`] = value.statusCode;
      result[`${step}Error`] = value.json().message;
      return result;
    }
  }
  const document = async (key, path) => {
    const samples = [];
    let bytes = 0;
    for (let r = 0; r < 3; r++) {
      const { ms, value } = await timed(() => call('GET', path));
      expectStatus(value, 200, key);
      bytes = value.rawPayload.length;
      samples.push(ms);
    }
    result[key] = { ...stats(samples), bytes };
  };
  await document(
    'payslipPdfOneEmployee',
    `/payroll-runs/${runId}/documents/payslips?employeeId=${employeeIds[0]}`,
  );
  await document(
    'registerPdf',
    `/payroll-runs/${runId}/documents/register?format=pdf`,
  );
  await document(
    'registerCsv',
    `/payroll-runs/${runId}/documents/register?format=csv`,
  );
  await document(
    'payslipsPdfWholeRun',
    `/payroll-runs/${runId}/documents/payslips`,
  );
  return result;
}

async function measureImport(rows) {
  const { call } = await registerCompany(`import${rows}`);
  await prepareRules(call);
  const workbook = messyPayrollWorkbook(rows);
  const upload = await timed(() =>
    call('POST', '/employee-imports', Buffer.from(workbook), {
      'content-type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'x-import-file-name': encodeURIComponent(`perf-${rows}.xlsx`),
    }),
  );
  const result = {
    rows,
    workbookBytes: workbook.length,
    uploadAndPreviewMs: round(upload.ms),
  };
  if (upload.value.statusCode !== 201) {
    result.uploadStatus = upload.value.statusCode;
    result.uploadError = upload.value.json().message;
    return result;
  }
  let draft = upload.value.json();
  const patched = await timed(() =>
    call('PATCH', `/employee-imports/${draft.draftId}`, {
      expectedRevision: draft.revision,
      firstPayrollMonth: '2025-01',
      opening: {
        enabled: true,
        blanksAsZero: { openingTaxableIncome: true, openingPaye: true },
      },
    }),
  );
  result.updatePreviewMs = round(patched.ms);
  if (patched.value.statusCode !== 200) {
    result.patchStatus = patched.value.statusCode;
    result.patchError = patched.value.json().message;
    return result;
  }
  draft = patched.value.json();
  result.counts = draft.preview.counts;
  result.blockers = draft.preview.blockers.map((b) => b.code);
  const commit = await timed(() =>
    call('POST', `/employee-imports/${draft.draftId}/commit`, {
      expectedRevision: draft.revision,
      previewDigest: draft.previewDigest,
      confirmed: true,
    }),
  );
  result.commitMs = round(commit.ms);
  result.commitStatus = commit.value.statusCode;
  if (commit.value.statusCode >= 300)
    result.commitError = commit.value.json().message;
  return result;
}

const report = {
  machine: {
    cpus: `${cpus().length} x ${cpus()[0]?.model ?? 'unknown'}`,
    memoryGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    statementTimeoutMs: environment.DATABASE_STATEMENT_TIMEOUT_MS,
    poolMax: environment.DATABASE_POOL_MAX,
    seedConcurrency: concurrency,
  },
  limits: {
    payrollRunEmployees: 1000,
    employeeListPageMax: 100,
    import: {
      uploadBytes: importLimits.uploadBytes,
      storedRowsPerSheet: importLimits.storedRowsPerSheet,
      employeesPerImport: importLimits.employeesPerImport,
      workerTimeoutMs: importLimits.workerTimeoutMs,
      concurrentParses: importLimits.concurrentParses,
    },
  },
  companies: [],
  imports: [],
};

try {
  for (const size of sizes) {
    console.error(`Seeding ${size} employees...`);
    const { call, extraSession } = await registerCompany(String(size));
    const rulesId = await prepareRules(call);
    // Bulk data goes in the way a customer would load it: the import wizard,
    // 250 employees per workbook (its limit).
    const seed = await timed(() => seedByImport(call, size));
    const employeeIds = seed.value.ids;
    if (employeeIds.length !== size)
      throw new Error(
        `expected ${size} employees, found ${employeeIds.length}`,
      );
    // Hand entry: a few employees through the ordinary forms' API calls
    // (create, salary, allowance, payroll details), one sign-in per worker.
    const callers = [];
    for (let w = 0; w < concurrency; w++) callers.push(await extraSession());
    const manual = await timed(() =>
      inBatches(20, (caller, i) => addEmployee(caller, size + i), callers),
    );
    const entry = {
      employees: size,
      seedByImportSeconds: round(seed.ms / 1000),
      seedImportBatches: seed.value.batches.map((b) => ({
        uploadAndPreviewMs: b.uploadAndPreviewMs,
        updatePreviewMs: b.updatePreviewMs,
        commitMs: b.commitMs,
      })),
      handEntry20EmployeesSeconds: round(manual.ms / 1000),
      handEntryRequestsPerSecond: round(80 / (manual.ms / 1000)),
    };
    console.error('Measuring list pagination...');
    entry.list = await measureList(call, size);
    console.error('Measuring payroll...');
    const runIds = employeeIds.slice(0, report.limits.payrollRunEmployees);
    entry.payrollEmployees = runIds.length;
    entry.payroll = await measurePayroll(call, rulesId, runIds);
    report.companies.push(entry);
  }
  if (!skipImport)
    for (const rows of [importLimits.employeesPerImport, 300]) {
      console.error(`Measuring import of ${rows} rows...`);
      report.imports.push(await measureImport(rows));
    }
} finally {
  await app.close();
  await operatorPool.end();
}

console.log(JSON.stringify(report, null, 2));
