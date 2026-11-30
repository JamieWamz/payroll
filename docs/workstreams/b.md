# Workstream B: payroll engine (proration, reports, stronger tests)

Branch `feat/payroll-proration`. Migration prefix `20261210000000`–`20261210999999`.

## 1. Characterization (golden tests)

- `apps/api/test/payroll-calculator-golden.test.ts` pins the pure calculator
  for ten fictional cases under the synthetic TEST configuration
  (`test/helpers/test-statutory-configuration.ts`): basic only, first-band
  boundary, allowances and deductions (one exempt allowance), NAPSA cap hit,
  PAYE refund after over-deduction, mid-tax-year opening balances, a second
  payment in the month consuming the NAPSA cap, odd cents, a contribution of
  exactly half a ngwee, and no pay. Expected values:
  `apps/api/test/golden/calculator-reference.json`. Runs without a database.
- `apps/api/test/payroll-golden.integration.test.ts` builds the same kind of
  reference payroll through the HTTP API (five fictional employees, January to
  March 2026, two of them taken over in March with opening balances, one of
  which gets a PAYE refund) and pins every stored input snapshot, result
  snapshot and run total: `apps/api/test/golden/reference-payroll.json`.
  Generated identifiers are replaced by `<id>` and keys are sorted.
- Both regenerate only with `UPDATE_GOLDEN=1`; review the diff before
  committing a regenerated file.
- Component treatments for the fictional codes HOUSING, TRANSPORT and MEAL are
  added in the tests. They are classifications, not rates; every rate and cap
  comes from the TEST configuration.
- Proof they bite (each mutation made temporarily, then reverted):
  - rounding `+ 5_000n` changed to `+ 4_999n` in `applyRate`: the calculator
    golden fails (the half-ngwee case was added because no other case hit an
    exact half);
  - contribution caps ignored in `calculateContribution`: calculator golden fails;
  - PAYE already deducted no longer carried forward in `preparation.ts`: the
    integration golden fails (March calculation rejects negative net pay).

## 2. Property-based calculator tests

- `apps/api/test/payroll-calculator-properties.test.ts`: 1,600 generated
  cases (four fixed seeds × 400; `PROPERTY_SEED=n` replays one seed). Failures
  name the seed and case index.
- Decision: a seeded generator (mulberry32, about 20 lines) instead of
  `fast-check`. It needs no new dependency or lock-file change, is fully
  deterministic in CI, and the cases we need (amounts biased to band edges,
  refunds, cap hits, excess prior contributions) are easy to generate
  directly. Shrinking is the main thing lost; the case dump is small enough.
- Properties: only two explicit rejection reasons (negative net, prior
  contribution above the monthly target); net = gross − PAYE − NAPSA − NHIMA −
  other deductions and never negative; contributions never negative and,
  with prior contributions, never above the configured caps; an independent
  oracle (written from ADR 0011, rates read from the TEST configuration) for
  PAYE, NAPSA and NHIMA; breakdown lines reconcile to every total; every
  money value is a ZMW bigint at scale 2 with no fractional numbers;
  deterministic for equal inputs; a K1 rise in basic never lowers net pay.
- Mutation proof (each applied temporarily to
  `zambian-monthly-calculator.ts`, then reverted with `git checkout`):
  net omitting NHIMA → net property fails; caps ignored → cap, oracle and
  rejection properties fail; rounding `+4_999n` → oracle fails; employer
  NHIMA line dropped from the breakdown → reconciliation fails; prior
  contribution guard removed → cap and rejection properties fail;
  negative-net guard removed → net property fails. Determinism was not
  mutation-tested (no plausible pure-code mutation without adding state).

## 3. Partial-month proration

See ADR 0018 and `docs/payroll-workflows.md`. Code:
`modules/payroll/domain/proration.ts` (pure), `application/preparation.ts`,
`routes/payroll-policy.ts`, `routes/payroll-runs.ts` (run creation accepts
overlapping employment; policy row share-locked during
calculate/approve/finalize), migration `20261210000000_payroll_proration_policy.sql`.
Tests: `test/payroll-proration.test.ts` (unit),
`test/payroll-proration.integration.test.ts` (HTTP: policy route, refusals,
working days then calendar days, stale approval, snapshot and register).
The reference golden gained only the `proration` block in each input
snapshot; outcomes, totals and the rest of each input are identical
(checked by script before regenerating).

## Decisions

- Proration setting in its own table, not `company_payroll_settings`: that
  row is a free-form document replaced whole by the Settings form with
  `company.edit`; a new key would be reset by every save and the wrong
  permission would own it.
- Permission `compensation.edit` to change it (Payroll Manager, Administrator,
  Owner): it changes what people are paid, like a salary. `company.view` to
  read it. Correction after review: the control first went into Settings,
  which the Payroll Manager cannot open (the page needs `company.edit`), so
  it now lives on the Payroll page (`ProrationSetting.tsx`), read-only
  without `compensation.edit`. Reading the policy without `company.view`
  fails loudly instead of defaulting.
- Rounding once per code (sum of amount × days, then half-up division), not
  per interval: one well-defined place, and a full month is exact.
- `proration` is recorded for every employee, including full months, so the
  method is always pinned and part of the fingerprint. Side effect: runs
  calculated but not finalized before deploy need one recalculation.
- Salary must cover every employed day (gap refused); allowances and
  deductions are prorated by their own dates.
- Archived employees are payable when the employment ended by the period
  end (leaver's final pay).
- New starters this tax year (lead decision after review): their own months
  before joining are not required as payroll runs, but reviewed opening
  balances must be recorded (zero is an explicit statement). Without them
  calculation is refused. An earlier version of this branch assumed zero;
  that was reverted (S-new-2).
- Allocation refusals name their rule (overlap, negative amount, invalid
  date, mixed kind, …), and `prorate()` rejects overlapping intervals of one
  code itself as well as relying on the database triggers.
- Property-test favoured amounts (band edges, NAPSA ceiling earnings) are
  derived from the TEST configuration, not hardcoded.
- Fixed a real bug on the way: the explain-net-pay drawer filtered
  `kind === 'deduction'` but the API emits `other_deduction`, so loans and
  similar deductions were missing from the explanation.

## Open questions

- S-new-1: For an employee paid for part of a month, is the NAPSA monthly
  ceiling prorated, and is NHIMA affected? Current behaviour: full monthly
  ceiling, NHIMA on the allocated base. No switch added (would need a
  verified rule to switch to).
- S-new-2: For a new starter mid-tax-year, how should PAYE treat earlier
  employment: cumulative year-to-date bands with previous-employer figures
  as opening balances (current: required, zero allowed as an explicit
  statement), or bands from the joining month only?
- S-new-3: Public holidays in the working-days method: which official list,
  and do they count as working days for pay?
- P-new-1: Rehires within the same tax year still need opening balances or
  history for the months away; should months without employment be skipped?
- P-new-2: Should a company be able to prorate allowances or deductions
  differently from salary (for example fixed transport paid in full, or a
  STAFF_LOAN repayment taken in full)? Today every code, deductions
  included, is prorated by the same method; documented in
  `docs/payroll-workflows.md`.

## Not done

- Step 4 (employer-cost report and universal payment schedule): not started
  on this branch, by the lead's instruction to stop after proration. A
  draft that passed its own tests locally (employer-cost CSV/PDF, payment
  schedule CSV/.xlsx via a minimal `fflate` SpreadsheetML writer, Reports
  buttons, 10 tests) was removed from the worktree and kept outside the
  repository as a patch for whoever picks it up; it was never run through
  the full suite or reviewed.
- Rehires within the same tax year (P-new-1) and per-code proration rules
  (P-new-2) are not handled.
- No e2e spec exercises proration in the browser; it is covered by the API
  integration test and the web unit test for the explain drawer.
