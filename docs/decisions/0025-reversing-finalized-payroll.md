# ADR 0025: Reversing finalized payroll

- Status: Accepted
- Date: 2026-12-09
- Amends: ADR 0006 (payroll run lifecycle)

## Context

Finalized payroll is immutable and is never edited in the database
(CLAUDE.md). Mistakes still happen: the wrong month, the wrong people, a
salary keyed wrongly. Until now the only answer was "a separate correction
workflow, not available yet".

Two kinds of correction are needed:

1. **Payroll that was not filed** and that no later payroll builds on (for
   example finalized by mistake and caught the same day). It should be set
   aside and the month run again.
2. **Payroll that was filed or that later months build on.** Its figures are
   now part of statutory returns and of cumulative PAYE, so it must stay. The
   difference is corrected in a later payroll with one-off amounts (ADR 0024).

## Decision

1. **Reversal is recorded, not deleted.** `payroll_runs` gains
   `reversed_at`, `reversed_by_membership_id` and `reversal_reason`, set
   together and only on a finalized run. The lifecycle trigger is redefined
   so a finalized run accepts exactly that one change, once, by an active
   member, with `row_version + 1`; every other column, the employee snapshots
   and the component lines stay as finalized (their triggers are unchanged).
2. **Separately authorized.** New permission `payroll.reverse`, held only by
   Owners and Administrators, so the Payroll Manager who finalized cannot
   reverse their own payroll. The request needs a reason of at least ten
   characters, an explicit confirmation and the run's current version. It is
   audited as `payroll.run-reversed`.
   **Amended after review (migration 20261231000800):** the lifecycle trigger
   itself requires `payroll.reverse` in the transaction, the reverser to be
   the current member, and the reverser not to be the member who finalized the
   run; `assertPayrollRunReversible` in the domain mirrors it. A company whose
   only finalizer is the Owner needs an Administrator to reverse.
3. **Refused when it would rewrite history.**
   - A filing event with status submitted or accepted exists for the run.
   - A later-finalized, unreversed run includes any of its employees (its
     cumulative PAYE and NAPSA context used this run).
4. **What a reversed run stops doing.** It is left out of tax history for new
   payroll, the year-to-date annual working paper, the "change from last
   month" comparison, setup progress and the employee's own payslips. Its
   payment files, statutory schedules, payslips and filing records are
   refused (409). Its payroll register stays downloadable as the record.
5. **The month can be paid again.** The one-active-run-per-period index
   ignores reversed runs, and one-off pay inputs for the period unfreeze.

## Consequences

- Money already paid from a reversed run is outside ZamPayroll; the screen
  tells the operator to recover it first.
- Filed payroll is corrected only forward, with one-off amounts. Arrears that
  ZRA spreads back over earlier months (S6) remain unsupported.
