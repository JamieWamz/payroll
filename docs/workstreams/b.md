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

## Decisions

## Open questions

## Not done
