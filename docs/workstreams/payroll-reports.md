# Workstream R: payroll reports and report access (P12)

Branch `feature/payroll-reports`. Migration prefix
`20261220000000`–`20261220999999`. Finishes step 4 of
[workstream B](b.md) and applies the owner's P12, S13 and S14 decisions.

## 1. Review of the draft patch

The draft (`b-reports-draft.patch`, kept outside the repository) added an
employer-cost report (CSV, PDF), a payment schedule (CSV, `.xlsx`), a minimal
SpreadsheetML writer on `fflate`, Reports buttons and tests. It was written
against an older base and never reviewed. Read in full before applying
anything.

**Kept**

- Money stays in bigint minor units end to end: amounts are summed as
  `bigint` and only formatted with `formatMoney(money(...))` at the edge.
  No `Number`, no floats, no rounding.
- Data comes only from `finalizedEntries`, i.e. the run's immutable input
  and result snapshots, and only for finalized runs (409 otherwise).
  Nothing is recalculated.
- Audit uses the typed `payroll.document-downloaded` event with flat scalar
  metadata (`kind`, `format`, `employees`), appended in the same transaction
  that reads the data.
- The wrong-format check moved before the transaction, so a refused format
  is never audited as a download.
- Responses keep `cache-control: no-store`, `content-disposition:
attachment` with a filename built only from the route's enum and the
  validated run UUID, and an explicit content type. `nosniff` comes from the
  global security headers (checked in the new tests).
- The `.xlsx` writer: one sheet, inline strings only (no shared strings, no
  `<f>` elements, so nothing is evaluated), XML-escaped text (`& < > "`),
  characters XML 1.0 cannot hold are dropped, fixed zip timestamp so output
  is deterministic, no external relationships. No new dependency.

**Changed, and why**

- **Payment schedule columns.** The draft had nine columns (account name and
  payment date as well). The brief fixes them: employee number, employee
  name, bank, branch, account, amount, reference. "Employee (number and
  name)" is kept as two adjacent columns so the file can be sorted and
  looked up without splitting a combined cell; nothing else is added.
- **Missing bank details.** The draft wrote blank bank cells in the same
  list as everyone else, which makes an incomplete row look payable. Now they
  are listed in a separate, labelled section below the total (see decisions).
- **Permission.** The draft used `reports.view`, so Accountants could
  download account numbers. The schedule (and the older payments CSV) now
  need the new `payments.export` permission (P12).
- **`.xlsx` money.** The draft wrote net pay as a number cell. The brief asks
  for a two-place decimal string, and the repository rule is no floats; a
  number cell is a binary double once Excel reads it. Amounts are now text
  cells holding the exact decimal string, validated against
  `^\d+\.\d{2}$`. Operators who want to sum in Excel can convert the column;
  the file already carries an exact total.
- **Spreadsheet injection.** Inline strings cannot run as formulas in
  Excel, but a value copied out or re-saved as CSV could. Text cells
  starting with `=`, `+`, `-`, `@` (after optional whitespace), tab or
  carriage return are now prefixed with `'` in the workbook too, through one
  shared function that the CSV writer also uses.
- **Employer contribution columns.** The draft hardcoded `NAPSA-EMPLOYER`
  and `NHIMA-EMPLOYER`. Columns now come from the contribution codes present
  in the snapshots, so whatever the pinned configuration produced is shown
  and nothing is dropped; an employee without a given code shows `0.00`.
- **Sorting.** `localeCompare` depends on the runtime's ICU data; employee
  numbers are now ordered by plain code-unit comparison so files are
  byte-identical everywhere.
- **Tests.** The fixture gave every employee the account number
  `0000000000`, which cannot prove an account number is absent. Fixture
  employees now get distinct fictional account numbers.
- **Reports buttons.** Payment-export buttons are shown only with
  `payments.export`.

## 2. Universal payment schedule and `payments.export`

`GET /payroll-runs/:runId/documents/payment-schedule?format=csv|xlsx`, code in
`modules/payroll/application/reports.ts` and `spreadsheet.ts`. Permission
`payments.export`, added by migration
`20261220000000_payments_export_permission.sql` and granted to Owner,
Administrator and Payroll Manager; `rbac.ts` mirrors it.

Columns, in order: employee number, employee name, bank, branch code,
account number, amount (ZMW, net pay as a two-place decimal string),
reference. Then a **Total** row (bold in `.xlsx`) with the number of payments
and their sum.

### Decisions

- **Reference:** the existing `paymentReference()`: `ZP` plus the first 18
  hex characters, upper case, of SHA-256 over
  `companyId:periodId:employeeId` (20 characters). Deterministic for a
  company, pay period and employee, and the same value the payments CSV, the
  operator templates and statement reconciliation already use, so a
  statement can be reconciled against any of these files. The brief's
  example (period code plus employee number) was not used: it would be a
  second reference for the same payment, reconciliation would not recognise
  it, and period codes and employee numbers are free text that banks may
  reject or truncate.
- **Missing bank details: a separate section, not a refusal.** Bank details
  are read from the finalized snapshot, which can never change. Refusing
  would therefore block the schedule for that run permanently, including
  everyone who can be paid. Employees without a bank name, branch code or
  account number are listed after the total under a heading that says they
  are not included and must be paid separately once their details are
  confirmed. Whatever details they do have are shown; nothing is filled in.
  When anyone is missing, a **Total missing details** row and a **Run net
  pay** row follow, so payable + missing = the run's net pay. The audit
  event records how many were missing (`missing_bank_details`).
- **Amounts as text in `.xlsx`.** See the review above: exact decimal
  strings, never binary numbers.
- **Bank-neutral.** No bank-specific layout, header or encoding. The FNB
  review file is unchanged apart from its permission.
- The older payments CSV (`documents/payments`) keeps its behaviour (refuse
  if any employee lacks bank details) and now points to the schedule in its
  refusal message.
