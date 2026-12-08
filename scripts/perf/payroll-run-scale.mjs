// Payroll run scale test (docs/performance.md, "Payroll runs at scale").
//
//   set -a; . ./.env; set +a
//   node --import tsx scripts/perf/payroll-run-scale.mjs --yes-seed-this-database \
//     [--sizes 300,2000,5000] [--profile] [--check] [--stop-after calculate]
//
// For each size, seeds a fictional company through the import wizard (250
// employees per workbook), then runs one January 2026 payroll for everyone:
// create, calculate, approve, finalize, the run view, and the documents
// (register PDF and CSV, whole-run payslips PDF, payment schedule CSV, one
// payslip). Everything goes through the HTTP API in-process (Fastify
// inject) with the real PostgreSQL adapter, row-level security, CSRF and the
// default 5 s statement timeout, so timings leave out network, TLS and Nginx.
//
// --profile  counts the database statements of each step and the time spent
//            in each kind, and times the review fingerprint separately.
// --check    exits with status 1 when a step is over its ceiling (below).
//
// Seeds into the database in TEST_DATABASE_URL: use your own local database
// only. It never deletes anything. Writes no personal data.
import { cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';

import pg from 'pg';

import { buildApp } from '../../apps/api/src/app.ts';
import { loadEnvironment } from '../../apps/api/src/config/environment.ts';
import { createPostgresDatabase } from '../../apps/api/src/infrastructure/database.ts';
import {
  decode,
  fingerprint,
} from '../../apps/api/src/modules/payroll/application/preparation.ts';
import { maximumEmployeesPerPayrollRun } from '../../apps/api/src/modules/payroll/application/run-limits.ts';

import { createSeeder, expectStatus, round, timed } from './seed.mjs';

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
const sizes = option('--sizes', '300,2000,5000').split(',').map(Number);
const profile = args.includes('--profile');
const check = args.includes('--check');
// Leave the run at this step (create, calculate or approve), for diagnosis.
const stopAfter = option('--stop-after', null);

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
if (!url || !migrationUrl) {
  console.error(
    'TEST_DATABASE_URL and TEST_DATABASE_MIGRATION_URL are required.',
  );
  process.exit(2);
}

/**
 * Ceilings in seconds for a whole step, on the 2016 laptop described in
 * docs/performance.md, with other work sharing the machine. Measured on
 * 2026-12-08 at 5,000 employees: create 4.5 s, calculate 22.5 s, approve and
 * finalize 6.3 s, register PDF 13 s, payslips PDF 11.5 s. The ceilings leave
 * 1.1-3 times that for noise, yet sit far below what one statement per
 * employee cost (2026-11-30 baseline: 14 ms per employee to calculate, 7 ms
 * to approve or finalize; 70 s and 35 s at 5,000). Calculation at 5,000 must
 * also stay well under Nginx's proxy timeout (60 s by default, 120 s as
 * configured).
 */
const ceilingSeconds = (employees) => {
  const per1000 = { create: 1, calculate: 6, approve: 4, finalize: 4 };
  const scaled = Object.fromEntries(
    Object.entries(per1000).map(([step, s]) => [
      step,
      Math.max(3, (s * employees) / 1000),
    ]),
  );
  return {
    ...scaled,
    // Documents are generated per request and were never part of the
    // batching; their ceilings only catch a gross regression.
    registerPdf: Math.max(5, (3 * employees) / 1000),
    payslipsPdf: Math.max(5, (3 * employees) / 1000),
  };
};

const environment = loadEnvironment({
  DATABASE_URL: url,
  // Two-step sign-in off and no email poller, as in the integration tests.
  NODE_ENV: 'test',
});

/** Wraps the adapter to count statements and their time per phase. */
function profiledDatabase(database) {
  let phase = null;
  let statements = new Map();
  const record = (text, ms) => {
    const key = text.replace(/\s+/g, ' ').trim().slice(0, 110);
    const entry = statements.get(key) ?? { count: 0, ms: 0 };
    entry.count += 1;
    entry.ms += ms;
    statements.set(key, entry);
  };
  const wrap = (tx) => ({
    async query(text, values) {
      if (phase === null) return tx.query(text, values);
      const started = performance.now();
      try {
        return await tx.query(text, values);
      } finally {
        record(text, performance.now() - started);
      }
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
    },
    start(name) {
      phase = name;
      statements = new Map();
    },
    stop() {
      phase = null;
      const entries = [...statements.entries()];
      const total = entries.reduce((s, [, e]) => s + e.count, 0);
      const ms = entries.reduce((s, [, e]) => s + e.ms, 0);
      return {
        // BEGIN, COMMIT and the tenant context are issued by the adapter
        // itself and not counted here: add three per transaction.
        statements: total,
        databaseMs: round(ms),
        top: entries
          .sort(([, a], [, b]) => b.ms - a.ms)
          .slice(0, 8)
          .map(([sql, e]) => ({ sql, count: e.count, ms: round(e.ms) })),
      };
    },
  };
}

const baseDatabase = createPostgresDatabase(environment);
const profiler = profile ? profiledDatabase(baseDatabase) : null;
const app = await buildApp({
  environment,
  database: profiler ? profiler.database : baseDatabase,
  // PERF_LOG_LEVEL=error shows why a request failed (no request bodies).
  logger: process.env.PERF_LOG_LEVEL
    ? { level: process.env.PERF_LOG_LEVEL }
    : false,
});
const operatorPool = new pg.Pool({ connectionString: migrationUrl, max: 1 });
const { registerCompany, prepareRules, seedByImport } = createSeeder(
  app,
  operatorPool,
);

/** Runs one step, with wall time, Node CPU time, peak RSS and a profile. */
async function step(name, fn) {
  global.gc?.();
  const rssBefore = process.memoryUsage().rss;
  let peak = rssBefore;
  const sampler = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 25);
  const cpu = process.cpuUsage();
  profiler?.start(name);
  try {
    const { ms, value } = await timed(fn);
    const used = process.cpuUsage(cpu);
    peak = Math.max(peak, process.memoryUsage().rss);
    return {
      value,
      measured: {
        ms: round(ms),
        nodeCpuMs: round((used.user + used.system) / 1000),
        peakRssMb: Math.round(peak / 1024 ** 2),
        rssGrowthMb: Math.round((peak - rssBefore) / 1024 ** 2),
        ...(profiler ? { profile: profiler.stop() } : {}),
      },
    };
  } finally {
    clearInterval(sampler);
    profiler?.stop();
  }
}

async function measureRun(call, rulesId, employeeIds) {
  const out = { employees: employeeIds.length, steps: {} };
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
  const record = (name, measured, response) => {
    out.steps[name] = {
      ...measured,
      status: response.statusCode,
      ...(response.rawPayload ? { bytes: response.rawPayload.length } : {}),
    };
    console.error(`${name}: ${JSON.stringify(out.steps[name])}`);
    if (response.statusCode >= 300)
      throw new Error(
        `${name}: ${response.statusCode}: ${response.body.slice(0, 300)}`,
      );
  };
  const create = await step('create', () =>
    call('POST', '/payroll-runs', {
      payrollPeriodId: period,
      statutoryConfigurationId: rulesId,
      employeeIds,
    }),
  );
  record('create', create.measured, create.value);
  const runId = create.value.json().id;
  out.runId = runId;
  if (stopAfter === 'create') return out;
  for (const [name, version] of [
    ['calculate', 1],
    ['approve', 2],
    ['finalize', 3],
  ]) {
    const result = await step(name, () =>
      call('POST', `/payroll-runs/${runId}/${name}`, {
        expectedVersion: version,
        ...(name === 'calculate' ? {} : { confirmed: true }),
      }),
    );
    record(name, result.measured, result.value);
    if (stopAfter === name) return out;
  }
  // The chunked writes must store exactly the calculated lines: compare the
  // normalized component rows with every result snapshot's breakdown.
  const differences = (
    await operatorPool.query(
      `WITH stored AS (
         SELECT payroll_run_employee_id AS id, kind, code, amount_minor_units AS amount
         FROM app.payroll_run_components WHERE payroll_run_id = $1),
       calculated AS (
         SELECT re.id, line->>'kind' AS kind, line->>'code' AS code, (line->'amount'->>'minorUnits')::bigint AS amount
         FROM app.payroll_run_employees re, jsonb_array_elements(re.result_snapshot->'breakdown') AS line
         WHERE re.payroll_run_id = $1)
       SELECT (SELECT count(*) FROM (SELECT * FROM stored EXCEPT ALL SELECT * FROM calculated) a)
            + (SELECT count(*) FROM (SELECT * FROM calculated EXCEPT ALL SELECT * FROM stored) b) AS n,
              (SELECT count(*) FROM stored) AS lines`,
      [runId],
    )
  ).rows[0];
  if (Number(differences.n) !== 0)
    throw new Error(`${differences.n} component lines differ from snapshots`);
  out.componentLines = Number(differences.lines);
  if (profile) {
    // The review fingerprint over every input snapshot, which approve and
    // finalize compute twice (fresh inputs and stored snapshots).
    const raw = (
      await operatorPool.query(
        'SELECT input_snapshot FROM app.payroll_run_employees WHERE payroll_run_id = $1',
        [runId],
      )
    ).rows.map((r) => r.input_snapshot);
    out.inputSnapshotBytes = Math.round(
      raw.reduce((s, r) => s + JSON.stringify(r).length, 0) / raw.length,
    );
    const rows = raw.map((r) => decode(r));
    const started = performance.now();
    fingerprint(rows);
    out.fingerprintMs = round(performance.now() - started);
  }
  const documents = [
    ['runView', ''],
    ['registerPdf', '/documents/register?format=pdf'],
    ['registerCsv', '/documents/register?format=csv'],
    ['payslipsPdf', '/documents/payslips'],
    ['paymentsCsv', '/documents/payments?format=csv'],
    ['payslipOneEmployee', `/documents/payslips?employeeId=${employeeIds[0]}`],
  ];
  for (const [name, path] of documents) {
    const result = await step(name, () =>
      call('GET', `/payroll-runs/${runId}${path}`),
    );
    record(name, result.measured, result.value);
  }
  // The overview page embeds the latest run's full view.
  const overview = await step('overview', () =>
    call('GET', '/payroll-overview'),
  );
  record('overview', overview.measured, overview.value);
  return out;
}

const report = {
  machine: {
    cpus: `${cpus().length} x ${cpus()[0]?.model ?? 'unknown'}`,
    memoryGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
    node: process.version,
    statementTimeoutMs: environment.DATABASE_STATEMENT_TIMEOUT_MS,
    poolMax: environment.DATABASE_POOL_MAX,
  },
  limits: { payrollRunEmployees: maximumEmployeesPerPayrollRun },
  runs: [],
  overCeiling: [],
};

try {
  for (const size of sizes) {
    if (size > maximumEmployeesPerPayrollRun)
      throw new Error(
        `${size} is over the per-run limit of ${maximumEmployeesPerPayrollRun}`,
      );
    console.error(`Seeding ${size} employees...`);
    const { call } = await registerCompany(`scale${size}`);
    const rulesId = await prepareRules(call);
    const seed = await timed(() => seedByImport(call, size));
    if (seed.value.ids.length !== size)
      throw new Error(
        `expected ${size} employees, got ${seed.value.ids.length}`,
      );
    console.error(`Running payroll for ${size}...`);
    const run = await measureRun(call, rulesId, seed.value.ids);
    run.seedSeconds = round(seed.ms / 1000);
    report.runs.push(run);
    const ceilings = ceilingSeconds(size);
    for (const [name, seconds] of Object.entries(ceilings)) {
      const ms = run.steps[name]?.ms;
      if (ms !== undefined && ms > seconds * 1000)
        report.overCeiling.push({ employees: size, step: name, ms, seconds });
    }
  }
} finally {
  await app.close();
  await operatorPool.end();
}

console.log(JSON.stringify(report, null, 2));
console.error(
  [
    '| Step | ' + report.runs.map((r) => `${r.employees}`).join(' | ') + ' |',
    '| --- |' + report.runs.map(() => ' --- |').join(''),
    ...Object.keys(report.runs[0]?.steps ?? {}).map(
      (name) =>
        `| ${name} | ` +
        report.runs
          .map((r) => {
            const s = r.steps[name];
            return `${(s.ms / 1000).toFixed(2)} s, ${s.peakRssMb} MB${s.bytes ? `, ${Math.round(s.bytes / 1024)} KB` : ''}`;
          })
          .join(' | ') +
        ' |',
    ),
  ].join('\n'),
);
if (check && report.overCeiling.length) {
  console.error('Over ceiling:', JSON.stringify(report.overCeiling));
  process.exit(1);
}
