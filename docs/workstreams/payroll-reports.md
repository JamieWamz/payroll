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

## 3. Report access (P12)

Owner decision: Accountants see TPIN, NAPSA and NHIMA numbers in report
downloads but never bank account numbers; only Payroll Managers and above
export payment files. Recorded as ADR 0019.

### How it is enforced

- **Payment files need `payments.export`,** declared on the route so the
  route guard refuses before anything is parsed: the payment schedule, the
  payments CSV (`documents/payments`, now its own route; static paths win
  over `documents/:kind`) and the FNB review file (was `payroll.view`).
- **Operator templates** decide by their columns: a layout mapping
  `accountNumber`, `bankCode` or `branchCode` is a payment file and needs
  `payments.export` as well as the route's permission (checked in the
  handler, 403, before any snapshot is read); PAYE layouts stay with
  `reports.view`. The same rule applies to the template preview with
  operator-typed rows, for consistency. Template exports are now audited
  (`kind=template-export`, `bank_details=true|false`); they were not before.
- **Everything else gets no bank details at all.** `finalizedEntries()` now
  blanks bank name, account name, account number, branch and bank code
  unless a caller asks for them, and only payment-file routes ask. No current
  document other than payment files printed them, so nothing visible
  changes; the default protects the next document someone adds.
- **Run detail JSON.** `GET /payroll-runs/:runId` and the payroll overview
  returned each employee's whole identity snapshot, including NRC, TPIN and
  bank details, to anyone with `payroll.view`, unaudited. The web app only
  uses name and number. It now returns name, number and position only. This
  is outside the brief's file list (`routes/payroll-runs.ts`) but it is the
  one place an Accountant could still read account numbers.
- **Screens.** Reports shows the payment schedule and payment instructions
  only with `payments.export`. Minimal one-condition changes, outside the
  brief's file list, so Accountants don't meet buttons that always fail:
  the Payment instructions button on the payroll run (`Payroll.tsx`) and the
  bank page (`Banking.tsx`), and the salary-layout export form and FNB form
  (`exports.tsx`). No new CSS or components.

### Who can download what

"Tax numbers" means employee TPIN, NAPSA and NHIMA numbers. Every route is
under `/api/companies/:companyId`. Roles: O Owner, A Administrator, PM
Payroll Manager, Acc Accountant.

| Download                                    | Route                                                  | Permission                                                             | Roles         | Tax numbers        | Bank numbers             |
| ------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------- | ------------- | ------------------ | ------------------------ |
| Payroll register CSV                        | `GET payroll-runs/:id/documents/register`              | `reports.view`                                                         | O, A, PM, Acc | No                 | No                       |
| Payroll register PDF                        | `GET …/documents/register?format=pdf`                  | `reports.view`                                                         | O, A, PM, Acc | Yes                | No                       |
| Payslips PDF (all, or one `employeeId`)     | `GET …/documents/payslips`                             | `reports.view`                                                         | O, A, PM, Acc | Yes                | No                       |
| PAYE / NAPSA / NHIMA schedules (CSV)        | `GET …/documents/paye`, `napsa`, `nhima`               | `reports.view`                                                         | O, A, PM, Acc | The authority's    | No                       |
| Employer-cost report (CSV, PDF)             | `GET …/documents/employer-cost`                        | `reports.view`                                                         | O, A, PM, Acc | No                 | No                       |
| Annual tax working paper (CSV)              | `GET annual-tax?year=`                                 | `reports.view`                                                         | O, A, PM, Acc | TPIN               | No                       |
| Operator template export, PAYE layout       | `GET …/template-export/:templateId`                    | `reports.view`                                                         | O, A, PM, Acc | If mapped          | No                       |
| Operator template export, bank layout       | same                                                   | `reports.view` + `payments.export`                                     | O, A, PM      | If mapped          | Yes                      |
| Template preview (rows typed by operator)   | `POST operations/export-preview`                       | `payroll.view` (+ `payments.export` for bank layout)                   | as above      | Only what is typed | Only what is typed       |
| Filing schedule (Generate)                  | `POST …/filings/:authority`                            | `payroll.finalize`                                                     | O, A, PM      | The authority's    | No                       |
| Payment instructions CSV                    | `GET …/documents/payments`                             | `payments.export`                                                      | O, A, PM      | No                 | Yes                      |
| Payment schedule (CSV, `.xlsx`)             | `GET …/documents/payment-schedule`                     | `payments.export`                                                      | O, A, PM      | No                 | Yes                      |
| FNB review file                             | `POST operations/fnb-zambia-preview`                   | `payments.export`                                                      | O, A, PM      | No                 | Yes (typed by operator)  |
| Expected payments (JSON)                    | `GET …/banking/instructions`                           | `reports.view`                                                         | O, A, PM, Acc | No                 | No (references, amounts) |
| Statement reconciliation (JSON, CSV)        | `POST …/banking/reconcile`                             | `reports.view`                                                         | O, A, PM, Acc | No                 | No                       |
| Bank request brief, statement template      | `GET banking/request-brief`, `statement-template`      | `reports.view`                                                         | O, A, PM, Acc | No                 | No                       |
| Run detail, payroll overview (JSON)         | `GET payroll-runs/:id`, `payroll-overview`             | `payroll.view`                                                         | O, A, PM, Acc | No (was: yes)      | No (was: yes)            |
| Own payslip PDF                             | `GET me/payslips/:id/pdf`                              | `self.payslips.view`                                                   | any linked    | Own                | No                       |
| Employee import report / template           | `GET employee-imports/:id/report`, `employee-import/…` | `employee.view`                                                        | O, A, HR, PM  | No                 | No                       |
| Employee payroll details (JSON, not a file) | `GET employees/:id/payroll-details`                    | `compensation.view`, masked without `employee.sensitive.view`, audited | O, A, HR, PM  | Yes                | Yes                      |

### Tests

`test/payroll-reports.integration.test.ts`, through HTTP as the runtime
role, roles swapped with `reassignRole`:

- An Accountant downloads every document above that `reports.view` gives:
  the PDFs (read back with a small test-only PDF text reader,
  `test/helpers/pdf-text.ts`, because PDFKit stores glyph ids, not text) and
  the PAYE, NAPSA, NHIMA, annual and PAYE-template files contain every
  fixture TPIN, NAPSA and NHIMA number; none of them, nor the register CSV,
  run detail, overview, expected payments, filing register or
  reconciliation, contains either fixture account number or the bank name.
- An Accountant gets 403 for the payments CSV, the schedule (CSV and
  `.xlsx`), a bank-layout template export and preview, and the FNB file;
  a PAYE-layout preview still works.
- A Payroll Manager gets the schedule with account numbers (section 2
  tests) and can export PAYE templates (audited).
- Mutation check: with the run-detail change reverted, the Accountant test
  fails on `run detail prints 6200000101`.
- `route-access-matrix.integration.test.ts` covers the two new routes
  automatically and passes.
- `Reports.test.tsx`: payment buttons hidden without `payments.export`,
  shown with it.

## 4. Employer-cost report

`GET /payroll-runs/:runId/documents/employer-cost?format=csv|pdf`
(`reports.view`, finalized runs only, `no-store`, audited as
`payroll.document-downloaded` with `kind=employer-cost`). Code in
`modules/payroll/application/reports.ts`; button on Reports for everyone
with `reports.view`.

Per employee: employee number, name, gross pay, one column per employer
contribution, and total employer cost; then a **Total** row and a note. No
tax numbers, no bank details.

### Decisions

- **Contribution columns come from the snapshots.** Every
  `employerContributions` code present in the run becomes a column, in the
  order first seen (today `NAPSA-EMPLOYER` then `NHIMA-EMPLOYER`, labelled
  "NAPSA employer" and "NHIMA employer"). Nothing is hardcoded, so whatever
  the pinned verified configuration produced is shown and nothing is
  dropped; an employee without a given code shows `0.00`, which is what the
  snapshot says.
- **Totals reconcile with the run.** Total employer cost is gross pay plus
  every employer contribution, the same definition as the run's
  `employerCost` total; tests check the total row equals the run's gross,
  contributions and employer cost, and that each column sums to its total.
- **S10 stays open.** The CSV note row and the PDF footer say the report
  shows exactly the employer contributions in the finalized payroll, and
  that other employer costs (such as any skills development levy) are left
  out until an accountant answers S10.
- **PDF** is A4 landscape with the employer's name, the run code, fixed
  widths for number and name and equal widths for the amount columns, rows
  sized to their wrapped height, new pages as needed.

## 5. Proration note (S13, S14)

Owner decision: keep the current behaviour and say so. `ProrationSetting.tsx`
shows a plain-language note, in both the editable and read-only views, that
the partial-month rules are under review with an accountant and that, until
then, NAPSA ceilings (full monthly ceiling for part-month pay) and new-starter
PAYE (cumulative from January with the opening balances recorded) follow the
current method, naming open questions S13 and S14. It uses the existing
`notice` class, with `role="note"`. No calculation changed. Test:
`ProrationSetting.test.tsx` checks the note for editors and read-only viewers.

## Verification

- Full stages before every code commit: format, lint, typecheck, API suite
  (553 passed, 1 skipped at the last run), web suite (133), build.
- e2e: `payroll.spec.ts`, `employee-payslip.spec.ts` and
  `workforce-access.spec.ts` pass with these changes. No new e2e spec: the
  integration tests download every file through HTTP as the runtime role,
  which covers more than a browser spec cheaply could.
- The migration's down section was run on this workstream's own database
  and the migration reapplied.
- The `.xlsx` output was loaded with openpyxl (with warnings as errors) to
  check it is a valid workbook; it has not been opened in Excel itself.

## Open questions

- P-new-R1: an HR Manager still sees employees' bank details on the employee
  profile (`employee.sensitive.view`, audited). P12 covered report
  downloads only. Should bank details on the profile also need
  `payments.export`?
- P-new-R2: the payment schedule lists employees with zero net pay
  (`0.00`) among the payments, because that is what the payroll says. Should
  they be left out of the payable list instead?
- P-new-R3: amounts in the `.xlsx` schedule are text (exact two-place
  decimals, as the brief asked and to keep floats out). Excel shows them as
  "numbers stored as text" and will not sum them without conversion. Is that
  acceptable, or do operators want number cells?
- P-new-R4: "employee (number and name)" is two adjacent columns rather than
  one combined cell. Confirm.
- P-new-R5: previews of operator templates with typed-in rows also need
  `payments.export` when the layout maps bank fields, for consistency with
  the export from finalized payroll, although no stored data is revealed.
  Confirm, or relax to the route's `payroll.view`.
- S10 (unchanged): other employer costs in the employer-cost report.

## Not done, and risks

- Files changed outside the brief's list, each minimal: `routes/payroll-runs.ts`
  (run JSON no longer returns NRC, tax and bank details), `routes/operations.ts`
  (FNB file and bank-layout previews need `payments.export`), `Payroll.tsx`,
  `Banking.tsx` and `exports.tsx` (hide buttons that would now always
  fail), `test/authentication-routes.integration.test.ts` (Owner permission
  count read from `rbac.ts` instead of a hardcoded 28) and
  `test/helpers/payroll-fixture.ts` (optional distinct account numbers or no
  bank details).
- `SECURITY.md` does not list document access, so it is unchanged; the rule
  lives in ADR 0019 and `docs/payroll-workflows.md`.
- Behaviour changes to watch in review: Accountants lose the payments CSV,
  bank-layout templates and the FNB form; the template export now returns
  404 for an unknown template before checking that the run is finalized;
  `documents/payments` no longer accepts `employeeId`.
- The employer-cost PDF doesn't repeat its column headings on later pages.
