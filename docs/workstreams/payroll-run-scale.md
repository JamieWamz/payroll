# Workstream S: payroll runs up to 5,000 employees

Branch `feature/payroll-run-scale`. Owner decision P13: raise the per-run
employee limit from 1,000 to 5,000, with batched processing and performance
tests at 2,000 and 5,000 employees.

## 1. Measured before any change (2,000 employees)

`scripts/perf/payroll-run-scale.mjs --sizes 2000 --profile` against the code
at `3b662e5`, with only the run limit lifted locally to allow 2,000. The
machine is the one in `docs/performance.md` (4 × i5-7200U, 7.3 GB), and it
was busier than on 2026-11-30: two other agents' test suites and builds were
queued on the same lock, and about 0.8 GB of memory was free. One fictional
company, 2,000 employees imported through the wizard, one January 2026 run.
Each employee has a basic salary only, so six component lines.

| Step      | Time   | Statements | Database wait | Node CPU |
| --------- | ------ | ---------- | ------------- | -------- |
| Create    | 3.5 s  | 4,009      | 3.4 s         | 0.9 s    |
| Calculate | 40.4 s | 26,024     | 37.5 s        | 8.6 s    |
| Approve   | 16.0 s | 10,026     | 12.7 s        | 5.9 s    |
| Finalize  | 12.4 s | 10,026     | 8.9 s         | 5.8 s    |

(Database wait and Node CPU overlap, so they do not add up to the time.)

Where the time went:

- **Per-employee round trips.** Every per-employee statement cost
  0.5–0.9 ms even when it returned one row or none. Creation sent two per
  employee (employment check, insert). Preparation sent five per employee
  (employment, salaries, components, payroll details, tax history), and it
  runs in calculate, approve and finalize alike: about 6.5 s of each step.
- **Tax history read.** Its `employee_id` filter has no leading index, so
  every per-employee read scanned the company's run-employee rows, including
  the 2,000 of the run itself: 4.5 s in calculate and 2.6–6.3 s in approve
  and finalize, although a January run has no history at all.
- **Component line inserts.** One upsert per line: 12,000 statements and
  15.9 s, the largest single cost. Each fires two row triggers (lifecycle and
  cancellation guard), which look up the run and the run employee by primary
  key.
- **Zeroing earlier lines** before a recalculation: one statement per
  employee, 6.3 s, even when there were no earlier lines.
- **Snapshot updates.** One statement per employee: 4.5 s.
- **Fingerprinting and JSON.** Node CPU is 3–4 ms per employee per step:
  the calculator, deep-freezing each snapshot, encoding and decoding JSON
  snapshots (`decode` round-trips through `JSON.stringify`), and the review
  fingerprint on approve and finalize (stored and fresh inputs). After each
  step the whole run is loaded and serialized again for the response.
- **Domain checks** compared the run's employee list with `includes` (O(n²))
  and serialized the statutory configuration twice per employee.
- **Documents** are CPU-bound in Node, not in the database: register PDF
  6.6 s, whole-run payslips PDF 4.7 s, register CSV 1.7 s, run view 1.7 s
  (each loads and decodes every snapshot once, about 0.2 s of database time).

The fixed per-request cost (session, membership, permissions, audit) is
about 10 statements and is not a factor.

## 2. What changed (ADR 0021)

- **Set-based reads.** Preparation loads employments, salaries, components,
  payroll details and tax history once per chunk of 500 employees
  (`payrollBatchSize`), groups them in memory and runs the same checks per
  employee in selection order, so the first problem reported is unchanged.
  The tax-history read now selects only the result snapshot (the input
  snapshot was read and never used).
- **Multi-row writes.** Creation inserts run employees with one
  `INSERT … SELECT FROM unnest(…)` per chunk. Calculation updates snapshots,
  zeroes earlier lines and upserts the new lines with one statement each per
  chunk (`storeCalculation`). A calculation can never collapse two lines with
  the same kind and code: that now fails loudly instead of the last one
  silently winning (it cannot happen with the current calculator).
- **Stale statistics.** Right after a bulk import, autoanalyze has not yet
  run, so the planner estimated one row per company and joined every
  employee of the company against every selected employment (2 s per chunk
  at 2,000). Reads that join from the selected ids now drive from
  `unnest($1)`: one index probe per employee whatever the statistics say
  (102 ms → 4.6 ms for 300 employees on the same data).
- **Component triggers.** The two component row triggers cost 0.33 ms per
  line and a recalculation fires them three times per line. They are now
  statement-level checks over the transition table (migration
  `20261223000000`), with the same rules, errors and constraint names in the
  same order. A first version that joined from the transition table was
  slower than the row triggers (the planner re-filtered `id = ANY(array)`
  per written row); the final one first finds the runs and run employees
  that break a rule (normally none) and only then looks at the written rows.
  1,800-line upsert: 1.48 s → 0.24 s. Identity changes still fail per row,
  through the original functions behind a `WHEN` clause.
  `payroll-run.integration.test.ts` proves that a multi-row statement with
  one bad row is rejected whole, on insert, upsert and update, for cancelled,
  finalized and uncalculated cases.
- **Run employee triggers stay per row.** They fire once per employee (not
  per line) and cost about 0.65 ms per employee in calculation, about 3 s at
  5,000. Converting them would also need the reopen check
  (`components_cleared`) rewritten; not worth the risk now.
- **Less JSON work.** `loadRun` decodes snapshots only when a caller reads
  the entries (approve and finalize never do), and the run view decodes each
  outcome once and only the identity and proration parts of each input
  (the rest is the pinned statutory configuration). The domain checks use a
  `Set` for selected employees and serialize the run's statutory snapshot
  once per batch instead of once per employee.
- **Limit.** `maximumEmployeesPerPayrollRun = 5_000` in
  `modules/payroll/application/run-limits.ts`, used by the route.

## 3. Other caps checked for a 5,000-employee run

| Cap                                         | Value                 | At 5,000                                                        | Action                                   |
| ------------------------------------------- | --------------------- | --------------------------------------------------------------- | ---------------------------------------- |
| Fastify `bodyLimit`                         | 1 MB                  | Create request is about 195 KB (5,000 UUIDs)                    | None                                     |
| Nginx `client_max_body_size` (web and host) | 1 MB                  | Same                                                            | Comment added                            |
| Nginx `proxy_read_timeout` (web and host)   | 60 s default          | Steps measured below; slower hosts need room                    | Raised to 120 s for the API and the host |
| Statement timeout                           | 5 s                   | Largest single statement (one chunk) well under 1 s             | None                                     |
| Pool                                        | 10 connections        | One step holds one connection for its duration                  | None; see open questions                 |
| Advisory lock wait                          | statement timeout 5 s | A second payroll request for the same company waits on the lock | Pre-existing; see open questions         |
| Web run form                                | first 100 only        | Preselected only the first page of 100 active employees         | New `GET …/payroll-run-candidates`       |
| Web run table                               | all rows              | Renders every employee of the run (5,000 rows)                  | Left; see open questions                 |

The run form used to preselect only the 100 employees on its first page and
said "People to pay: 100 of 100 active" for a 2,000-employee company. It now
loads every active employee once from `GET
/companies/:companyId/payroll-run-candidates` (`payroll.create`; id, number
and name only; RLS-scoped; at most the run limit, with `overLimit` when more
are active) and pages the list in the browser, 100 at a time.

## Open questions (for the lead to consolidate)

- **P-new-S1** The run view (`GET …/payroll-runs/:runId`, also returned by
  calculate, approve and finalize) is about 2.8 KB per employee: about 14 MB
  at 5,000, and the payroll overview embeds the latest run's whole view to
  show its totals and head count. Should the run view be paginated or
  summarised (totals plus a paged employee list)? It needs API and screen
  changes, which another agent owns.
- **P-new-S2** A step holds one pooled connection and the company payroll
  lock for its whole duration (well under a minute at 5,000). Concurrent
  payroll requests for the same company wait on the lock and fail after the
  5 s statement timeout with a 500 rather than a clear 409. Return a "payroll
  is busy" 409 instead (`lock_timeout` plus error mapping)?
- **P-new-S3** Above 5,000 active employees a company cannot pay everyone,
  because a period has one run. Pay groups (several runs per period) remain
  the route beyond that (open question P-new-D3).
