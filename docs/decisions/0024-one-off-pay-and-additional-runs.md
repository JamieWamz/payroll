# ADR 0024: One-off pay inputs and additional payroll runs

- Status: Accepted
- Date: 2026-12-09
- Amends: ADR 0006 (payroll run lifecycle), ADR 0018 (proration)

## Context

Employers pay bonuses, overtime, commission and arrears, and take one-off
deductions. Until now only recurring salary and components existed, and a
period had one monthly run, so a bonus after the month's payroll could not
be paid at all.

ZRA's employer guide lists overtime, leave pay, commission, fees and bonuses
among chargeable emoluments ("Employers' Guide",
<https://www.zra.org.zm/wp-content/uploads/2020/07/Employers-Guide.pdf>).
That settles PAYE: they are taxed as ordinary pay through the cumulative
method. Their NAPSA and NHIMA treatment is not settled here (S5, S7), so it
stays configuration, as for every earning code.

## Decision

1. **Pay inputs.** `app.payroll_pay_inputs` holds one amount for one employee
   in one payroll period: a code, payment (earning) or deduction, an exact
   positive amount in ngwee and an optional note. One active input per
   employee, kind and code. Inputs are removed (with who and when), never
   deleted, and nothing about them can change once the period's run is
   finalized (database trigger, error 55000, plus the company payroll lock).
2. **No hard-coded treatment.** An earning code must have a PAYE, NAPSA and
   NHIMA treatment in the pinned, verified statutory configuration, or the
   calculator rejects it. Statutory codes cannot be entered.
3. **In the run.** Preparation adds a period's inputs to each employee's
   compensation after proration, unprorated, and snapshots them
   (`payInputs` in the input snapshot). They change the source fingerprint,
   so a changed input makes a calculated run stale until recalculated. A
   one-off code may not equal a regular allowance or deduction code that
   month (one line per kind and code).
4. **Additional runs.** An off-cycle period inside one calendar month, paid
   in that month, can have a run that pays only one-off amounts:
   - the month's regular payroll must be finalized first for each person;
   - each person in it must have at least one input;
   - PAYE is cumulative over the tax year including the regular run, and
     NAPSA uses the month's earlier contributions against the monthly cap,
     both already part of the calculator's context (ADR 0011);
   - a same-day payment after the regular run is allowed; payroll for a
     later date blocks it as before.
5. **Access.** Viewing needs `payroll.view`; adding and removing need
   `compensation.edit`, and nobody adds one-off pay to their own record. Both are audited (`payroll.pay-input-added`,
   `payroll.pay-input-removed`, with code and kind only).

## Not covered (blocked)

- **Arrears that relate back (S6).** Income Tax Act section 21(4) is said to
  spread some arrears over the months they relate to. Until ZRA confirms the
  rule and method, arrears entered here are taxed in the month paid, like any
  earning; employers with such arrears must not rely on ZamPayroll for them.
- **Negative earnings** (reversing an overpaid allowance through taxable
  income) are not accepted; recover overpayments as a deduction, or reverse
  an unfiled run (ADR 0025).
