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

## Decisions

## Open questions

## Not done
