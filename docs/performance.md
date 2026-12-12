# Performance baseline

The first measured baseline: a 300-employee company and a 2,000-employee
company, measured on 2026-11-30 with `scripts/perf/baseline.mjs`. All data is
fictional. Use it to spot regressions and to decide what to optimise. It is
not a capacity promise for production hardware.

## How it was measured

```sh
set -a; . ./.env; set +a
node --import tsx scripts/perf/baseline.mjs --yes-seed-this-database --sizes 300,2000
```

The script prints JSON. It seeds into the database in `TEST_DATABASE_URL` (use
your own local database only) the way a customer would:

1. An operator invitation (the function behind `npm run access:workspace`)
   and registration.
2. Employer identifiers and the synthetic TEST statutory rules from the
   integration tests, never real rates.
3. Employees through the **import wizard** in 250-row workbooks (its limit),
   with name, NRC, position, start date, basic pay, TPIN, NAPSA, NHIMA and bank
   details.
4. 20 more employees through the ordinary API calls a person makes when
   entering employees one by one: create, salary, allowance, payroll details.

Everything goes through the HTTP API in-process (Fastify `inject`) with the
real PostgreSQL adapter, row-level security, CSRF, session checks and the
default 5 s statement timeout. Timings therefore leave out network, TLS and
Nginx. Two-step sign-in is off (`NODE_ENV=test`) because it adds nothing to
these requests once signed in.

Sample sizes are small: 10 timed requests per list query after 2 warm-ups,
3 per document, and 1 per payroll step. Treat single numbers as ±30 %.

### Machine

| Item       | Value                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| CPU        | 4 × Intel Core i5-7200U @ 2.50 GHz (a 2016 laptop)                                                                     |
| Memory     | 7.3 GB, of which about 3 GB was free                                                                                   |
| Disk       | laptop SSD; PostgreSQL commits wait on fsync (`WalSync`)                                                               |
| Software   | Node 24.18.0; PostgreSQL 18.4 in Docker (Compose `postgres`), same host                                                |
| API config | pool max 10, statement timeout 5 s                                                                                     |
| Load       | other engineers' work shared the machine; heavy tasks were serialized, but the database server and editors were shared |

## Results

### Loading employees

| Step                                   | 300 company      | 2,000 company    |
| -------------------------------------- | ---------------- | ---------------- |
| Import wizard, all batches             | 5.4 s (2)        | 29.1 s (8)       |
| One 250-row batch: upload and preview  | 1.2–1.9 s        | 1.1–1.4 s        |
| One batch: update preview              | 0.3–0.4 s        | 0.3–0.7 s        |
| One batch: commit                      | 0.3–1.0 s        | 0.8–1.1 s        |
| Hand entry, 20 employees (80 requests) | 3.7 s (21 req/s) | 13.3 s (6 req/s) |

The hand-entry rate depends on database commit latency and contention, not
on company size (see bottleneck 1). The 6 req/s run coincided with heavier
load on the shared machine.

### Employee list (`GET /employees`, median / p95 in ms)

| Page                       | 300     | 2,000     |
| -------------------------- | ------- | --------- |
| First 50                   | 67 / 68 | 386 / 591 |
| Middle 50 (`offset` = n/2) | 66 / 70 | 94 / 693  |
| Last 50                    | 41 / 67 | 67 / 69   |
| 100 sorted by number       | 39 / 52 | 66 / 68   |
| Search (substring)         | 39 / 40 | 54 / 107  |

The list stays under 100 ms at the median except for the first page in the
2,000 run. That page was also slow at p95 for the middle page, which points to
shared-machine noise rather than data size. Its sort and `OFFSET` over 2,000
rows are cheap for PostgreSQL. Re-measure before acting on it.

### Payroll run (one January 2026 run)

| Step                      | 300 employees   | 1,000 employees (2,000 company) |
| ------------------------- | --------------- | ------------------------------- |
| Create run                | 0.6 s           | 1.7 s                           |
| Calculate                 | 4.0 s           | 13.7 s                          |
| Approve                   | 1.9 s           | 7.2 s                           |
| Finalize                  | 1.7 s           | 7.1 s                           |
| **Total**                 | **8.2 s**       | **29.7 s**                      |
| Payslip PDF, one employee | 0.57 s, 64 KB   | 0.99 s, 64 KB                   |
| Register PDF              | 0.88 s, 0.57 MB | 2.4 s, 1.7 MB                   |
| Register CSV              | 0.41 s, 35 KB   | 0.74 s, 117 KB                  |
| Payslips PDF, whole run   | 0.86 s, 0.57 MB | 2.1 s, 1.7 MB                   |

The 2,000-employee company could not be paid in one run: a run takes at most
1,000 employees, and the MVP allows one run per period. Only the first 1,000
were run. The time grows roughly linearly, at about 13–14 ms per employee to
calculate and 7 ms per employee to approve or to finalize.

### Spreadsheet import (messy fixture workbook)

| Workbook              | Upload and preview | Update preview | Commit                                                            |
| --------------------- | ------------------ | -------------- | ----------------------------------------------------------------- |
| 250 employees (25 KB) | 1.7 s              | 0.8 s          | 1.5 s, 250 created                                                |
| 300 employees (30 KB) | 1.3 s              | 0.6 s          | refused (409): blockers `sheet-too-long` and `too-many-employees` |

This is the test fixture `messyPayrollWorkbook`: mixed name orders and date
formats, money with `K` prefixes, a totals row, formulas and a hidden sheet.
The cleaning report listed 831 automatic changes for 250 rows.

## Limits found

| Limit                       | Value                    | Where                                                     | Effect                                                                                               |
| --------------------------- | ------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Employees per import commit | 250                      | `modules/workforce/import/limits.ts` `employeesPerImport` | A 300-row sheet previews but cannot be committed; 2,000 employees need 8 workbooks.                  |
| Stored rows per sheet       | 300                      | `limits.ts` `storedRowsPerSheet`                          | Longer sheets are flagged `sheet-too-long`.                                                          |
| Upload size                 | 5 MB                     | `limits.ts` `uploadBytes`                                 | Far above what 250 rows need (25–30 KB).                                                             |
| Parse time / concurrency    | 5 s per parse, 2 at once | `limits.ts`                                               | Parsing 250 rows took well under the timeout.                                                        |
| Employees per payroll run   | 1,000, now 5,000         | `modules/payroll/application/run-limits.ts`               | Was 1,000 when measured. Raised to 5,000 with batched steps (ADR 0021); see "Payroll runs at scale". |
| Employee list page          | 100                      | `routes/company-workforce.ts`                             | Fine; offsets up to 1,000,000.                                                                       |
| Statement timeout           | 5 s per statement        | `DATABASE_STATEMENT_TIMEOUT_MS`                           | Not reached: payroll steps are many short statements in one transaction.                             |

## Bottlenecks and recommendations

Nothing here was optimised: the payroll and authorization code is outside
this workstream, and the numbers are acceptable for the current target (SMEs
of a few hundred employees). These are proposals, roughly in order of value.

1. **Writes to one company run one at a time, and each request commits
   twice.** While employees were being entered concurrently, every request
   waited on the company-wide `pg_advisory_xact_lock` (the overlap-rule
   backstop) and then on the commit fsync. Every authorized request also
   updates its own `sessions` row (`last_seen_at`) and runs the authorization
   transaction twice (the route guard, then the handler). The result is about
   6–21 requests per second per company, whatever the concurrency.
   - Update `last_seen_at` only when it is more than about 60 s old.
   - Let the handler reuse the guard's authorization result instead of
     resolving it again.
   - Keep the import wizard as the path for bulk loading (250 employees in
     about 1 s per commit).
2. **Payroll steps make several queries per employee (N+1).** Done on
   2026-12-08 (ADR 0021, "Payroll runs at scale" below).
   - `prepareInputs` runs about 5 queries per employee: employment, salary,
     components, payroll details, and year-to-date history.
   - Calculate then runs 2 updates plus one insert per breakdown line (about 7) for each employee.
   - Approve and finalize run `prepareInputs` again, deliberately, to prove
     the inputs have not changed.
   - So 1,000 employees cost about 15,000 round trips in one transaction for
     calculate, and about 5,000 each for approve and finalize. That matches the
     13.7 s and 7 s measured.
   - Run creation also reads and inserts one employee at a time.
   - Proposal, in the payroll workstream with its golden tests as the safety
     net: load each input kind once per run with `WHERE employee_id = ANY($1)`,
     group in memory, and write snapshots and component lines with multi-row
     `INSERT … SELECT FROM unnest(...)`. Expect calculate at 1,000 employees to
     drop from about 14 s to a few seconds.
   - A smaller fix: the calculate loop looks up each employee with
     `employees.find`, which is O(n²). It is cheap at 1,000 employees, but a
     `Map` would remove it.
3. **The 1,000-employee run cap combined with one run per period** blocks
   larger customers outright. The cap is now 5,000 (owner decision P13);
   above that, pay groups remain the open question. Before raising the cap, fix item 2, because
   calculate would take about 30 s at 2,000 employees in a single transaction
   that holds the company payroll lock. Alternatively, allow several runs per
   period (pay groups). This is a product decision (P-new-D3).
4. **Documents scale linearly and are generated on request.** The register
   PDF for 1,000 employees takes 2.4 s (1.7 MB). That is acceptable now.
   If it grows, cache the finalized run's documents, which are immutable
   anyway.
5. **Import**: the measured times are well inside the limits. Raising
   `employeesPerImport` to cover a 300-row sheet would put more work into
   one commit transaction (about 1 s per 250 rows today). This is the import
   workstream's decision (Agent A).

## Payroll runs at scale (2026-12-08)

Owner decision P13 raised the per-run limit from 1,000 to 5,000 employees
with batched steps (ADR 0021). Measured with:

```sh
set -a; . ./.env; set +a
node --expose-gc --import tsx scripts/perf/payroll-run-scale.mjs \
  --yes-seed-this-database --sizes 300,2000,5000 [--profile] [--check]
```

The script seeds a fictional company per size through the import wizard,
runs one January 2026 payroll for everyone (create, calculate, approve,
finalize), then the run view, the register PDF and CSV, the whole-run
payslips PDF, the payment schedule CSV, one payslip and the payroll
overview. It checks that the stored component lines equal every result
snapshot's breakdown. `--profile` counts statements and their time per
step; `--check` fails when a step is over its ceiling (in the script, with
the reasoning). Same machine as above, and busier: other agents' test
suites, builds and browser tests ran between and around these runs, and
about 0.8 GB of memory was free. Each employee has a basic salary only (six
component lines). Single runs: treat numbers as ±30 %.

| Step                    | 2,000, before | 300            | 5,000          |
| ----------------------- | ------------- | -------------- | -------------- |
| Create run              | 3.5 s         | 0.41 s         | 4.5 s          |
| Calculate               | 40.4 s        | 1.09 s         | 22.5 s         |
| Approve                 | 16.0 s        | 0.41 s         | 6.3 s          |
| Finalize                | 12.4 s        | 0.36 s         | 6.3 s          |
| Run view (JSON)         | 1.7 s         | 0.20 s, 0.8 MB | 2.7 s, 14 MB   |
| Register PDF            | 6.6 s         | 2.8 s, 0.6 MB  | 13.0 s, 8.3 MB |
| Register CSV            | 1.7 s         | 0.14 s         | 2.9 s, 0.6 MB  |
| Payslips PDF, whole run | 4.7 s         | 0.78 s         | 11.5 s, 8.3 MB |
| Payment schedule CSV    | failed (seed) | 0.13 s         | 2.4 s, 0.7 MB  |
| One payslip PDF         | 1.3 s         | 0.25 s         | 3.0 s          |
| Payroll overview        | not measured  | see below      | 2.3 s, 14 MB   |
| Statements, calculate   | 26,024        | not profiled   | 104            |
| Peak API memory (RSS)   | 0.48 GB       | 0.36 GB        | 0.73 GB        |

"2,000, before" is the code before batching, with the limit lifted locally.
The 2,000 run on the final code did not complete (the overview failed, see
below); an intermediate batched build measured calculate 20 s, approve
2.7 s and finalize 2.5 s at 2,000. **A 2,000-employee measurement on the final code is still
owed**; run `scripts/perf/payroll-run-scale.mjs` at 2,000 and record it here.

Where the time goes now, at 5,000:

- **Calculate (22.5 s, 104 statements).** Run employee snapshot updates
  10.8 s (ten statements of about 1.1 s: the run employee row triggers,
  about 2 ms per employee), component upserts 6.9 s (30,000 lines), Node CPU
  5.6 s (calculator, JSON, freezing snapshots). No statement comes near the
  5 s timeout.
- **Approve and finalize (6.3 s each).** Almost all Node CPU: preparation's
  checks, the review fingerprint of stored and fresh inputs, and the run
  view returned. Database time is 1.4 s.
- **Create (4.5 s).** Run employee inserts through the same row triggers.
- **Documents.** CPU-bound in Node, linear in employees: the register and
  payslips PDFs take 11–13 s at 5,000 and grow the API's memory by about
  130 MB while they are built. Risk, not changed: two or three such
  downloads at once on a small host would use several hundred MB. Caching
  the finalized run's documents (they are immutable) is the next step if
  this matters.
- **Run view and overview (14 MB each).** Every employee's identity,
  outcome and proration are returned, also after each step and in the
  payroll overview (open question in `docs/archive/workstreams/payroll-run-scale.md`).

### Payroll overview timed out for a newly imported company

The overview's "missing salaries" count was a correlated `NOT EXISTS`. For a
company whose rows autoanalyze had not seen yet, PostgreSQL estimated one row
per company and visited every employment and salary of the company for each
employee: 6.5 s at 300 employees, so the request failed on the 5 s statement
timeout with a 500. It now compares two uncorrelated sets, each read once
(0.8 ms on the same data). `payroll-overview.integration.test.ts` runs a
fresh 250-employee company under a 1 s statement timeout; it fails with the
old query.

## Re-running

The script adds companies named `Perf Fixture …` with employees numbered
`PF-…` every time it runs; it never deletes anything. Run it against a
disposable database, then compare the JSON with the tables above.
