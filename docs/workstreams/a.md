# Workstream A: import fixtures and scale

Branch `feat/import-fixtures`. Scope: the employee import wizard (ADR 0015)
at realistic scale and on messy real-world workbooks. The wizard itself was
not rebuilt.

## What was added

- `apps/api/test/fixtures/import/payroll-workbooks.ts`: deterministic,
  fictional workbooks built with the existing `buildXlsx` helper (fflate, no
  new dependency).
  - `scaleWorkbook(count, offset)`: one clean row per employee, mixing text
    dates, date cells, `K12,500.00` and number-formatted amounts. Employee
    numbers `FX-0001…`, NRCs `999xxx/yy/1`, TPINs `999xxxxxxx`.
  - `edgeCaseWorkbook()` plus `edgeCases`: each case states the outcome the
    preview must show (create, skip or needs-fixing with a field), the
    cleaned values, the listed change rules and the message text.
- `scripts/fixtures/generate-workbooks.mts` writes the 300, 2,000 and
  edge-case workbooks to the git-ignored `fixtures-output/import/` for manual
  testing: `npx tsx scripts/fixtures/generate-workbooks.mts`.
- `apps/api/test/employee-import-fixtures.integration.test.ts` runs them
  through the real upload, PATCH (review, inline fixes, skips), commit and
  undo routes.

## Gaps found and fixed

| Gap                                                                                                                                                                        | Fix                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `12,500/-` (whole-kwacha notation) was rejected with the misleading "Amounts can't be negative here."                                                                      | `/-` suffix is read as a whole amount and listed as a `money-format` change.                                                                                                     |
| NRC typed without slashes (`999012111`, `999012-11-1`, or a number cell) was kept as typed with only a warning, so it would never match the same NRC written with slashes. | Nine digits in 6/2/1 groups get their slashes back, listed as `identifier-separators`. Other lengths still warn and are never reshaped (8 digits may be a dropped leading zero). |
| A blank TPIN in a mapped TPIN column passed silently, although the PAYE operator template (`modules/operations/contracts.ts`) requires a 10-digit TPIN.                    | Row warning "TPIN is missing…" (not blocking).                                                                                                                                   |
| A skipped totals row carried an "Employee number is missing." error.                                                                                                       | Totals rows are excluded from that check.                                                                                                                                        |
| A 300-employee workbook could not be imported (limit 250 employees, 300 stored rows).                                                                                      | Limits raised to 300 employees, 350 stored rows, 300 decisions, with measurements below.                                                                                         |
| Over-limit messages said only "Import at most N at a time."                                                                                                                | Messages now say to split the sheet into files of up to 300 and import them one after another.                                                                                   |

Checked and already correct (now covered by the fixture test): `K12,500.00`,
`12 500`, `ZMW 12,500`; `1 March 2026`, `01/03/2026` (day first), plain Excel
serial numbers; zero, negative, bracketed, over-precise and comma-decimal
salaries are errors with no value carried; duplicate employee numbers
(including a lower-case copy) and duplicate NRCs within the file; a match
against an existing employee defaults to Skip; blank rows ignored; title row
and blank row above the header skipped; mixed-case and synonym headers
(`Emp No`, `Basic Pay`, `date joined`) mapped; unknown columns left unmapped;
trailing and doubled spaces removed and listed; inline fixes (typed values)
and skips through PATCH; impossible and unreadable dates are errors.

Inline per-row fixes already existed in the review step (PATCH `fixes`), so
no UI change was needed beyond the "300 employees" upload hint.

## Mid-month starters

The import stores the real start date: a row starting 15/03/2026 with first
payroll month March 2026 gets employment `starts_on = 2026-03-15` and salary
`starts_on = 2026-03-15` (salary starts on the later of the first payroll
day and the start date). Earlier starters keep their real employment start
date; their salary starts on the 1st of the first payroll month. The review
warns that the first month is paid for the days worked (partial-month
setting) and that a new starter this tax year needs opening balances; the
lead reworded it at integration, after the proration workstream landed.

## Measurements

Machine: 4 cores, about 3 GB free, other agents running; API in-process via
`app.inject`, PostgreSQL 18 in Docker. Times in milliseconds from two runs
(15:21 and 21:10); the spread is load from other agents, not the code.

| Step                                                     | 300 employees, run 1 | 300 employees, run 2 |
| -------------------------------------------------------- | -------------------- | -------------------- |
| Workbook size                                            | 23.6 KB              | 23.6 KB              |
| Upload (parse in worker + draft + first preview)         | 1,268                | 2,036                |
| Review (PATCH first payroll month, full preview)         | 395                  | 775                  |
| Commit (all writes, audit, batch items, one transaction) | 1,215                | 1,836                |
| Review again with 300 existing matches                   | 1,392                | 1,077                |
| Undo                                                     | 1,196                | 3,481                |

2,000 employees (136 KB workbook): a single upload took 2,928 and 2,127 ms
and is refused (see below). Imported as seven files of up to 300 in a row
(run 2, `IMPORT_SCALE_2000=1`): uploads 1,721–2,693 ms, reviews
952–1,396 ms, commits 1,940–3,992 ms each, 42.5 s in total for all 2,000.
Later files, checked against up to 1,800 existing employees, were not
noticeably slower than the first.

To reproduce: `IMPORT_SCALE_2000=1 IMPORT_TIMINGS_FILE=/path/timings.json
npm run test --workspace @zampayroll/api -- --maxWorkers=1
test/employee-import-fixtures.integration.test.ts` (with `.env` loaded).

Pure parse and prepare without the database (tsx, cold): parsing 2,000 rows
took 127 ms; cleaning and previewing a 2,000-row grid took 813 ms; the
draft grid would be 0.44 MB (the column limit is 8 MB) but the preview JSON
sent back after every edit would be 1.47 MB (0.22 MB at 300).

### 2,000 rows: the limit is kept

A 2,000-row `.xlsx` uploads, but the preview is blocked with "This sheet has
more than 350 rows, and one import can hold at most 300 employees. Split the
sheet into files of up to 300 employees and import them one after
another." A 2,000-row CSV is refused at upload with "This file has more than
350 rows. One import can hold at most 300 employees: split it into smaller
files." Reasons for not raising the
limit to 2,000:

- Every review edit returns the whole preview: about 1.5 MB per fix at
  2,000 rows, too heavy on a phone connection (the ADR's target device).
- The commit is one transaction with an advisory lock per company; at the
  measured 4–13 ms per employee it would hold the lock for roughly 8 to 26
  seconds.
- Reviewing 2,000 rows one screen at a time is not a 30-minute migration;
  splitting by department or site is easier to check.

The split path (seven files in a row) is measured above.

## Decisions

- Raised `employeesPerImport` 250 → 300 and `storedRowsPerSheet` 300 → 350
  (and `decisions` to match). Reason: the roadmap's reference customer size
  is 300 employees, and at 300 every step took 0.4–3.5 s here under load.
  Worker memory and time limits are unchanged; parsing 2,000 rows fits well
  within them because only 350 rows are stored.
- Undo statement timeout (lead decision after review, keeping the 300
  limit): undo is the single statement `app.revert_employee_import()`, and a
  300-employee undo measured 1,196 ms and 3,481 ms, about 1.5 s short of the
  5 s `DATABASE_STATEMENT_TIMEOUT_MS` default. The undo transaction alone now
  sets a 30 s statement timeout (`importLimits.undoStatementTimeoutMs`,
  transaction-local `set_config`). The fixture test runs with a one-connection
  pool and checks that the same backend shows the default timeout after the
  undo.
- Kept the legacy CSV endpoint (`POST /employee-import`) and its 250-row
  limit unchanged.

## Open questions

- P-new: should the 2,000-employee path become a first-class "import in
  parts" flow (one upload, committed in pages), or is splitting files
  acceptable for the first larger customers?
- P-new: should a blank NRC or NAPSA number also warn at import, like TPIN?

## Not done

- No N+1 rewrite of commit: 300 creates take about 1.2 s, so batching the
  inserts was not worth the risk to the undo bookkeeping.

## Verification (21:30, after the 19:00 cutoff, so no new items)

format:check, lint and typecheck pass. API: 474 tests pass, 1 skipped (the
opt-in 2,000-row run). Web: 66 pass. Build passes, within bundle budgets.
`tests/e2e/employee-import.spec.ts` passes. The opt-in 2,000-row run passed
separately (4 of 4).

Not done because of the cutoff: the brief's optional e2e coverage of the
edge-case workbook, and updating the mid-month warning text once proration
lands.
