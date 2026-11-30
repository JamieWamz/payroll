# ADR 0018: Partial-month proration

- Status: Accepted
- Date: 2026-11-30

## Context

Monthly payroll rejected anyone whose employment, salary or allowances did not
cover the whole calendar month. Starters, leavers and mid-month pay changes
therefore blocked the run, which was the largest product gap. Splitting a
monthly amount by days is a company pay policy, not a statutory rule, but the
statutory treatment of a part month (for example whether the NAPSA ceiling is
reduced) is not verified.

## Decision

- A company payroll policy holds the proration method: `calendar-days`
  (default) or `working-days` (Monday to Friday). Public holidays are not
  modelled until a verified holiday list exists. It is stored in
  `app.company_payroll_policies` (one row per company; no row means the
  default; reading it without `company.view` refuses rather than silently
  using the default), read with `company.view` and changed with
  `compensation.edit` via
  `GET/PUT /api/companies/:companyId/payroll-policy` (CSRF, optimistic
  version, audited as `payroll.policy-updated`). A separate table is used
  because `company_payroll_settings` is a registration document replaced
  whole by a `company.edit` form; a pay policy belongs with the people who set
  pay. The control is on the Payroll page (Settings needs `company.edit`,
  which Payroll Managers lack) and is read-only without `compensation.edit`.
- Periods stay full calendar months. Within one, preparation clips every
  salary, allowance and deduction interval to the month and the employment,
  counts covered days with the method, and allocates per code:
  `Σ(monthly amount × covered days) ÷ basis days`, in bigint minor units,
  rounded half-up once per code (`modules/payroll/domain/proration.ts`).
  Deductions are prorated like earnings. Intervals of one code must not
  overlap (checked in the domain as well as by the database triggers). Under
  working days a weekend start is the same as the following Monday. One
  interval covering every basis day keeps its monthly amount exactly, so
  full-month results are unchanged (golden tests prove it).
- Every employed day must have a salary; gaps are rejected with their dates.
  An employee whose employment covers no basis days (for example a weekend
  only, under working days) is refused with a reason, never paid zero.
- An archived employee can be paid when their employment ended no later than
  the end of the month (a leaver's final pay). More than one employment in a
  month is still rejected.
- The calculator stays pure and unchanged: it receives the allocated amounts,
  one per code. NAPSA and NHIMA caps and PAYE bands are applied as monthly
  values, exactly as for a full month (open questions in the workstream
  notes).
- The method, basis days, calendar days, covered employment days, every
  interval with its covered dates and days, and every allocated amount are
  pinned into the run's input snapshot (`proration`). The snapshot is part of
  the review fingerprint, so changing the method after calculation makes
  approval stale. Payslip PDFs and the explain-net-pay drawer show
  "Prorated: 18 of 30 calendar days" from that record only.
- A person who joined after January this tax year is not asked for payroll
  runs for their own months before joining, but must have reviewed opening
  balances recorded (taxable income and PAYE from earlier employment this
  tax year, or zero if none), dated at the end of the month before they
  joined. An earlier date would leave months unstated and is refused; a
  later date is accepted for a takeover, where the balance also covers this
  employer's months paid outside ZamPayroll. Without them calculation is
  refused; nothing is
  assumed about earlier employers (open question S-new-2). Rehires with
  earlier payroll this year keep the ordinary rule.

## Consequences

- Starters, leavers and pay changes on any day can be paid in the monthly run.
- Snapshots created before this change have no `proration` block; readers
  treat it as optional. Deployment step: runs calculated or approved but not
  finalized before deployment must be recalculated before approval or
  finalization, because their fingerprint now includes the block.
- Part-month NAPSA/NHIMA ceilings, PAYE for new starters with earlier
  employers, and public holidays remain open questions; changing them needs
  verified evidence and, for ceilings, a configuration switch.
