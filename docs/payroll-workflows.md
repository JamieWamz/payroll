# Payroll workspace operations

The API remains authoritative. Money uses bigint minor units in the calculator,
serialized decimal strings in responses, immutable input/result snapshots and
normalized component lines in PostgreSQL. Frontend totals come from the API.

## Prepare and finalize monthly payroll

1. Save the business's TPIN, NAPSA and NHIMA registrations in **Settings**.
2. Add employees in **People**. Open each profile to maintain employment,
   effective-dated salary, fixed allowances/deductions and statutory identifiers.
   Bank instructions are needed for payment-instruction exports, not cash payroll.
3. If taking over during a tax year, record reviewed cumulative taxable income and
   PAYE through the month before the first payroll. Explicitly record zero amounts
   when that is correct. Do not overlap opening balances with finalized history.
4. Create a period in **Payroll periods** and sourced rules in **Statutory rules**.
   Every allowance people get is listed there with no treatment chosen: choose
   its PAYE, NAPSA and NHIMA treatment from the official sources (payroll
   refuses to calculate until each has one, naming it). To change verified
   rules from a month, for example to add an allowance mid-year, use **New
   version from these rules**, retire the current version, then verify the new
   one from that month ([ADR 0039](decisions/0039-replacing-verified-statutory-rules.md));
   retiring waits until payroll using it is finalized or cancelled.
   Retiring asks for confirmation, because a retired version can't be made
   active again. **Review evidence** lays out a version's PAYE bands, NAPSA and
   NHIMA rates and limits, and each earning's treatment, and says when and (to
   people with team access) by whom it was verified. A version the page can't
   lay out completely is shown exactly as stored.
   Review official evidence, treatment of each allowance, rates, caps, effective
   dates and rounding before recording verification. Use **Use 2026 rates** to prefill a dated draft, then save and
   verify it after reviewing the evidence and company component treatments. Invalid monthly parameter structures are rejected on creation.
5. Choose **Payroll → Prepare payroll**, the full monthly period, verified rules
   and employees (starters and leavers are prorated, see below). Everyone active
   is selected by default. One run takes at most 5,000 employees, and a period has
   one run, so a company above 5,000 active employees cannot yet pay everyone in a
   month (the form says so). Calculate, inspect per-person breakdowns and resolve
   exceptions. Each step (calculate, approve, finalize) is one all-or-nothing
   transaction; at 5,000 employees calculation takes well under a minute on the
   reference machine (`docs/performance.md`).
6. Finalize after confirming review. Source changes invalidate the review and
   require recalculation. Missing employee or employer statutory identifiers block
   finalization. Company mutations share a transaction lock with finalization.
7. Finalizing tells everyone with a login, in the app and by email, that their
   payslip is ready ([ADR 0028](decisions/0028-payslip-notices.md)); the email
   has no pay figures. **Payslip notices** on the run shows who was told and
   sends again where email failed or once someone has joined.
8. Generate payslips, payroll registers, statutory working schedules and payment
   instructions from the finalized record. Subsequent employee edits do not alter
   those documents. PDF fonts are bundled with the API, including its Docker image.

Draft and calculated payroll can be cancelled with a reason. Evidence is retained
and frozen, and another run can use that period. Finalized records cannot be
cancelled, recalculated or overwritten.

**Correcting finalized payroll** ([ADR 0025](decisions/0025-reversing-finalized-payroll.md)):

- If it was **not filed** and no later payroll builds on it, an Owner or
  Administrator can open it and use **Reverse finalized payroll**, at the end
  of the page, with a reason.
  Nothing is deleted: the run is kept and marked reversed, its register stays
  downloadable, and it can no longer be paid, filed or sent as payslips. Run the
  month again for the corrected amounts. Recover any money already paid first.
- If it was **filed**, or a later month was calculated on top of it, it stays.
  Correct the difference in the next payroll (or an additional payroll) with
  one-off amounts: arrears as a payment, an overpayment as a deduction.
  Cumulative PAYE then settles the tax.

This orchestration supports regular, full calendar months paid during that month,
and additional payrolls (below). Gratuity previews are not posted by the payroll
orchestrator. Missing cumulative history is still rejected.

### Bonuses, overtime and other one-off amounts

On a run that is not finalized, **One-off amounts** adds a payment (for example
BONUS or OVERTIME) or a deduction for one person in this payroll only, paid in
full ([ADR 0024](decisions/0024-one-off-pay-and-additional-runs.md)). A payment
code needs its PAYE, NAPSA and NHIMA treatment in the verified statutory rules;
calculate again after any change. Amounts freeze when the run is finalized.

To pay a bonus after the month's payroll is finalized, add an **Off-cycle**
period inside that month in **Payroll periods**, then **Run payroll** and choose
it as an additional payroll. Pick who gets an amount, add the amounts, and
calculate: PAYE is cumulative with the regular run and NAPSA respects the monthly
cap. Arrears that ZRA spreads back over earlier months (S6) are not supported.

## Compare with your previous payroll

Open a calculated, approved or finalized run and use **Compare with your
previous payroll** ([ADR 0023](decisions/0023-previous-payroll-comparison.md)).
Upload the payroll your old system produced for the same month (Excel, CSV,
Word or PDF). Each person is matched by employee number, or by a unique name,
and gross pay, PAYE, NAPSA, NHIMA, net pay and basic salary are compared to
the ngwee. The list starts with the people to check; **Download Excel report**
or **Download CSV** gives every line with totals. Change the columns if a
heading was not recognised. Only Payroll Managers, Administrators and Owners
upload; anyone who can see payroll can view and download. The uploaded file is
cleared after 30 days.

## Partial months: starters, leavers and pay changes

People who start or leave during the month, and salaries, allowances or
deductions that change on any day, are prorated
([ADR 0018](decisions/0018-partial-month-proration.md)).

- **Settings → Partial-month pay** chooses the method: calendar days (default,
  for example 12 of 31 days) or working days (Monday to Friday; public
  holidays are not taken into account). Changing it needs permission to edit
  pay (Payroll Manager, Administrator, Owner) and is audited; others with
  payroll access see it read-only. Payroll already calculated must be
  recalculated before approval.
- Under working days, someone who starts on the Monday after a month that
  begins on a weekend is paid in full: the weekend days are not working days,
  so they cover every basis day (for example 2 February 2026, a Monday, in a
  month that starts on Sunday). Starting on a Saturday or Sunday is the same
  as starting on the following Monday.
- Each amount is the monthly amount × days covered ÷ days in the month, worked
  out per code in ngwee and rounded half-up once. A salary change on the 16th
  pays the old salary for the first part and the new one for the rest.
- Deductions are prorated the same way as earnings: a K300 staff loan
  repayment for someone employed 20 of 30 days becomes K200. If a repayment
  should be taken in full, give it a separate interval covering the days
  employed, or adjust the amount (open product question P-new-2).
- Every employed day needs a salary; a gap is refused with its dates. Someone
  with no days to pay under the chosen method is refused with a reason rather
  than paid zero. An archived leaver can still receive their final month.
- Statutory caps and PAYE bands are applied as for a full month; part-month
  ceilings are not verified.
- The method, day counts and each line's covered dates are kept with the
  finalized payroll. Payslips and **Explain this net pay** show
  "Prorated: 18 of 30 calendar days".
- Someone who joined after January this tax year needs reviewed opening
  balances in their profile, dated at the end of the month before they
  joined: taxable income and PAYE from earlier employment this tax year, or
  zero if none. Zero is an explicit statement; nothing is assumed. A balance
  dated earlier (for example 31 January for a June joiner) is refused,
  because the months in between would be unstated. A later date is accepted
  when this employer's own first months were paid outside ZamPayroll. Their
  own months before joining are not required as payroll runs.
- **When deploying this change:** payroll that is calculated or approved but
  not finalized must be recalculated before approval or finalization,
  because each review now records the proration method. Approval and
  finalization report that the proration setting changed.

| Route (under `/api/companies/:companyId`) | Permission          | Purpose                             |
| ----------------------------------------- | ------------------- | ----------------------------------- |
| `GET /payroll-policy`                     | `company.view`      | Current method and version          |
| `PUT /payroll-policy`                     | `compensation.edit` | Change the method (CSRF, versioned) |

## Documents and filing

**Reports** provides PDF payslips and employee-detail registers, CSV payroll
registers, PAYE/NAPSA/NHIMA working schedules, payment instructions and annual
employee tax reconciliation. Annual output includes finalized payroll only,
excludes imported opening balances and states its coverage. It is P9 preparation
support, not an official P9 form. General payment instructions are not certified
bank upload files. Saved operator templates can export finalized payroll directly through Bank batches / PAYE export templates. The FNB-specific review generator also remains available.

**Employer cost** (CSV or PDF) lists, per employee, gross pay, each employer
contribution the finalized payroll holds (today NAPSA employer and NHIMA
employer, as calculated under the run's pinned, verified rules) and total
employer cost, with a total row that matches the run's employer cost. It
shows only what the finalized snapshots contain; other employer costs, such as
any skills development levy, are left out until an accountant answers open
question S10, and the report says so.

**Payment schedule** (CSV or Excel `.xlsx`) is a bank-neutral list of who to
pay. Columns, in order: employee number, employee name, bank, branch code,
account number, amount (net pay, two-place decimal text) and reference, then
a total row. The reference is the same 20-character payment reference the
payment instructions, operator templates and statement reconciliation use
(`ZP` plus 18 characters derived from company, pay period and employee), so it
never changes between downloads. Employees whose finalized payroll has no
complete bank, branch and account are listed in a separate **Missing bank
details** section after the total, with their own total and the run's net
pay, and are never filled in; pay them separately once their details are
confirmed. In the `.xlsx` every cell is text, so account numbers keep leading
zeros and nothing is a formula; text starting with `=`, `+`, `-` or `@` gets a
leading `'` in both formats. It is a review list, not a bank upload file; no
bank-specific layout is produced.

**Who can download what (ADR 0019).** Bank account numbers appear only in
payment files, and only Owners, Administrators and Payroll Managers
(`payments.export`) can download those: the payment schedule, payment
instructions, the FNB review file and operator templates that map an
account, bank or branch code. Everyone with `reports.view` (including
Accountants) gets registers, payslips, the PAYE, NAPSA and NHIMA schedules,
the employer-cost report, the annual working paper and PAYE-layout templates,
with TPIN, NAPSA and NHIMA numbers but without bank details. Every download is
recorded in the audit log. The full table is in
[the workstream notes](archive/workstreams/payroll-reports.md#who-can-download-what).

**ZRA returns** contains the statutory filing register for ZRA, NAPSA and NHIMA.
Generating a schedule records **Generated** and returns its actual contents.
It does not contact an authority. **Submitted**, **Accepted** and **Rejected**
require a manually supplied external reference and operator attestation.
Acceptance/rejection requires a preceding submission. Concurrent changes are
checked against the latest filing event. Events retain actor membership, time,
notes and reference, and runtime roles cannot rewrite or delete them.

No direct ZRA or bank API endpoint, credentials, upload certification or submission
contract has been supplied. No environment-variable switch can activate an
undocumented integration. Obtain the provider's approved API/upload specification,
authentication method, sandbox access and credentials before implementing a live
adapter. The current supported path is review/export and external submission.

## Local validation

Use the existing `.env` configuration and migrated PostgreSQL runtime/migration
roles. Keep credentials out of command logs. See the README's localhost overrides
for this machine's ports (database 55433, API 3100, web 5173).

- `npm run db:migrate`
- `npm run format:check`
- `npm run lint`
- `npm run typecheck`
- `npm run test --workspace @zampayroll/api -- --maxWorkers=1`
- `npm run test --workspace @zampayroll/web -- --maxWorkers=1`
- `npm run build`
- `npx playwright install chromium`
- `npm run test:e2e`

Database tests require `TEST_DATABASE_URL` and `TEST_DATABASE_MIGRATION_URL`.
The browser test requires the running application, `TEST_DATABASE_MIGRATION_URL`
for cleanup, and optionally `E2E_BASE_URL` (default `http://127.0.0.1:5173`). It
creates a separate synthetic company with historical test rules and cleans up its
records. It never installs verified rates into an existing business. Browser
screenshots, trace and generated PDF evidence are under ignored `test-results/`.

## Guided setup and employee imports

New company registration has two steps: account details, then business details.
The company opens on **Setup**. The five steps cover employer registrations,
employees and salaries, monthly periods, reviewed rules and the first finalized
payroll. Progress is derived from database records and survives reloads; there is
no client-side checkbox that can mark missing records complete. The people step
checks open employment and salary records, and the rules step checks coverage of
a saved regular period. Calculation still validates exact dates, selected employees,
statutory identifiers and cumulative balances.

**People → Import employees** opens the import wizard
([ADR 0015](decisions/0015-employee-import-wizard.md),
[ADR 0022](decisions/0022-word-and-pdf-employee-imports.md)). It accepts an
`.xlsx` workbook, a CSV file, a Word document (`.docx`) with the staff list
in a table, or a PDF with text, of up to 5 MB and 300 employees (350 sheet rows,
leaving room for title, heading and totals rows). A larger sheet is blocked
with a message to split it into files of up to 300 employees and import them
one after another. Legacy `.xls` files,
`.xlsm` files and password-protected workbooks are refused, with instructions
to save as `.xlsx`; likewise `.doc` and `.docm` (save as `.docx`) and
password-protected PDFs.

- **Word:** each table in the document is offered like a sheet ("Table 1",
  "Table 2"), and merged headings work as in Excel.
- **PDF:** the table is rebuilt from where the text sits on each page, so
  the review says to check every row against the PDF. A scanned PDF has no
  text and is refused; export a text PDF or an Excel copy instead. Up to 30
  pages.

The wizard has six steps:

1. **Upload.** The API parses the file in a resource-limited worker. Formulas
   are read as their last saved values, and nothing in the file is executed.
2. **Sheet.** The API suggests the employee sheet and its heading row, skipping
   title rows and blank rows.
3. **Columns.** Each column gets a suggested field with example values.
   Matching is fuzzy (for example, Basic, Basic Pay or Salary map to salary,
   and Man No or Emp No map to employee number). Column choices are remembered
   for the company's next import.
   - NRC columns fill the NRC field. The NRC becomes the employee number only
     if the user chooses that, or chooses automatic `EMP-001` numbering.
   - Allowances and deductions that are the same every month (housing,
     transport, lunch, staff loan, union dues, insurance…) can become each
     person's **monthly pay items** ([ADR 0038](decisions/0038-import-pay-items-and-payroll-layout.md)):
     choose "Monthly allowance" or "Monthly deduction", and check the name and
     code. They start with the salary. A blank or 0 means the person doesn't
     get the item; amounts are never rounded. Choices are remembered.
   - Columns that change every month (overtime, bonus, commission, arrears,
     advances) aren't imported: add them as one-off amounts in each payroll.
     Gross, net, totals, balances and PAYE/NAPSA/NHIMA amounts aren't imported
     either; a gross column is used to check, to the ngwee, that basic salary
     plus the imported allowances adds up to it.
4. **Payroll start.** The user picks the first payroll month in ZamPayroll.
   It starts on this month (Zambian calendar), because most businesses set up
   before payday. New salaries start on the 1st of that month, or on the
   employment start date if later, so payroll for an earlier month is refused.
   If neither the business's verified statutory rules nor ZamPayroll's own
   starting rates cover the chosen month (today, any month after December
   2026), the step says that month's payroll can't be calculated until rules
   covering it are added and verified; the import itself still works.
   Optionally, taxable income and PAYE so far this year are recorded as of the
   end of the previous month. Blank cells must be filled in, or the user
   explicitly chooses to treat blanks as K 0.00. Because PAYE is cumulative, a
   zero for someone already employed before the first payroll month (unless
   that month is January) gives them the whole year's tax-free band in the
   months left, so the review warns on each such row.
5. **Review.** Rows can be fixed or skipped. The review shows every automatic
   change, for example:
   - `K 12,500`, `ZMW 12,500`, `12 500` and `12,500/-` read as K 12,500.00
   - dd/mm/yyyy, `1 Mar 2024` and Excel date numbers converted to dates
   - NRCs written without slashes (`123456781`, `123456-78-1`) restored to
     `123456/78/1`; other shapes only warn
   - zero-padded account numbers restored
   - full names split into first name and surname
   - extra spaces removed
   - totals rows skipped

   Amounts that are negative, zero (for salary), ambiguous or have more than
   two decimals are flagged, never rounded. A blank TPIN, NAPSA number or
   NHIMA number in a mapped column is a warning, not an error: payroll can't
   be approved until every person in it has all three. If the file has no
   column for one of them, the review says so once.
   Duplicate employee numbers (ignoring case), NRCs or TPINs within the file
   are row errors. A start date inside the first payroll month is kept
   exactly (employment and salary both start that day) with a warning. Rows matching existing employees by employee number,
   NRC or TPIN default to Skip. "Update only the fields I tick" shows current
   and new values with nothing pre-ticked. A new or changed pay item can be
   ticked too: the current one ends the day before the first payroll month
   and the new amount starts then. Salary, pay item and opening-balance
   updates are refused where finalized payroll would be contradicted.

6. **Import.** Commit is atomic and requires the reviewed digest. It writes
   audit events and an import report (CSV download). When the sheet looks like
   a payroll (pay items, or gross, net, total or statutory columns), **Use this
   sheet's layout for payroll downloads** is offered and ticked: see
   _Payroll sheet in your layout_ below.

**Undo import** removes the employees the import added, with their pay items,
and restores the details and pay items it updated. It stays available until a
payroll run includes any imported employee, and is refused if those records
were edited after the import (a pay item added by hand counts).

**Payroll sheet in your layout** ([ADR 0038](decisions/0038-import-pay-items-and-payroll-layout.md)):
once a layout is kept, each calculated, approved or finalized payroll has a
**Payroll sheet in your layout** download (Excel) on its page: the old
sheet's columns and headings, in order, one row per person, filled from the
calculation (basic salary, each pay item, gross, PAYE, NAPSA, NHIMA, total
deductions, net pay, year-to-date taxable income and PAYE), with exact totals.
Columns ZamPayroll has nothing for stay empty and are listed under the
totals. Bank columns are filled only for Owners, Administrators and Payroll
Managers. **Settings → Payroll sheet layout** shows which file it came from
and can stop using it. It is a review aid, not a return or a bank file.

Both workforce-write and compensation-write permissions are required.
Unfinished drafts expire after two hours.

The original CSV endpoint (`POST /employee-import`, exact template headings,
create-only) remains available, with its header-only template.

## Team access and employee self-service

Owners and Administrators use **Team** to invite staff with one of the standard
roles (ADR 0017), change a member's role, and suspend or restore access with
optimistic version checks:

| Role            | Can do                                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| Owner           | Everything, including billing and granting Owner or Administrator                                              |
| Administrator   | Everything except billing and granting Owner or Administrator                                                  |
| HR Manager      | Employee records, leave and documents; sees pay and bank details but can't change pay or run payroll           |
| Payroll Manager | Employees and pay; prepares, approves and finalizes payroll; reports, payment files and statutory rules (read) |
| Manager         | Leave for direct reports (from Phase 2) and their own records                                                  |
| Accountant      | Reads payroll, reports (with tax numbers, never bank account numbers) and statutory rules; changes nothing     |
| Employee        | Their own payslips, leave, documents and notifications only                                                    |

**Change role** opens a form that says what each role can do; nothing changes
until it is submitted.

Only an Owner grants or removes Owner or Administrator. A company always keeps
at least one active Owner, and nobody changes their own role.

**Employee self-service.** From a person's profile, **Invite to ZamPayroll**
(HR Manager, Payroll Manager, Administrator, Owner) creates an employee
invitation. Accepting it links the new login to that employee record. To accept, the employee also enters the employee number shown to the inviter
(tell them separately; it is never in the email). Employees land on **My work**
and see nothing about anyone else: the API refuses company routes, and RLS
returns only their own rows (their payroll lines only once a run is
finalized).

**The employee's pages.** An employee's whole navigation is their own five
pages (a bottom bar on phones): **My work**, **Pay**, **Leave**, **Docs** and
**Details**. Staff who also have an employee record find the same pages as
tabs under **My Work**. **My work** is the home page: the latest pay, the tax
year so far, **Things to do** and leave left this year. Things to do lists a
document HR asked them to confirm, missing bank, next-of-kin or contact
details (only while they may suggest changes and none is already waiting),
changes waiting for HR, and leave waiting for approval, each with a link to
the page where it is done. A former employee sees only My work, Pay and
Details.

**Your payslips (Pay).** An employee sees what they were last paid (net
pay, gross pay and total deductions), every finalized month grouped by tax
year under that year's totals (gross pay, PAYE, NAPSA, NHIMA, other
deductions and net pay, added up by the API from the same payslips; a tax
year runs January to December and a payslip counts in the year its pay
period starts), and each payslip in full: basic salary, allowances, gross pay, PAYE, NAPSA,
NHIMA, other deductions and net pay. **Download PDF** gives the same payslip
as a PDF with the company name and "ZamPayroll, by Telos Technologies".
Employer contributions are not shown to employees. Draft, calculated and
approved runs never appear; a payslip shows up once its run is finalized.

| Route (under `/api/companies/:companyId`) | Returns                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| `GET /me/payslips`                        | The caller's finalized payslips, newest first, and each tax year's totals   |
| `GET /me/payslips/:payslipId`             | One payslip; 404 for anything not their own                                 |
| `GET /me/payslips/:payslipId/pdf`         | The PDF (`no-store`), audited as a download                                 |
| `GET /me/pay-years/:year/pdf`             | One tax year's payslips and totals as a PDF, audited; 404 for an empty year |

The employee always comes from the session. A login without an employee
record (for example an Owner) gets an empty list.

**Year summary.** Each tax year on **Pay** has **Download summary (PDF)**: one
row per finalized payslip (gross, PAYE, NAPSA, NHIMA, other deductions, net)
and the year's totals, for a bank, landlord or embassy. It says it is not an
official ZRA, NAPSA or NHIMA form and not proof of payment.

**Your job.** **Details** also shows the employee number, position and start
(and end) date HR recorded, read-only.

**Your details (Details).** Employees see their contact details, next of
kin and the bank account their pay goes to (only the last four digits of the
account number). **Suggest a change** sends a request to HR; nothing changes
until a reviewer approves it, and the employee can withdraw it while it
waits. HR (holders of `employee.edit`; bank changes also need access to
bank details) finds **Changes to review** at the top of **People**, sees
current and proposed values side by side, and approves or gives a reason
for not approving. Nobody reviews their own change. A bank change emails the
employee's sign-in address when it is requested and decided, and approving
it means recalculating any payroll that includes them and isn't finalized.
Former employees can still read their details but not suggest changes.
Details: ADR 0020.

| Route (under `/api/companies/:companyId`)       | Who                                      |
| ----------------------------------------------- | ---------------------------------------- |
| `GET /me/profile`                               | The employee: own details and requests   |
| `POST /me/profile/requests`                     | The employee: suggest a change           |
| `POST /me/profile/requests/:requestId/withdraw` | The employee: withdraw a pending change  |
| `GET /profile-requests?status=pending`          | Reviewers: the queue                     |
| `GET /profile-requests/:requestId`              | Reviewers: current and proposed, audited |
| `POST /profile-requests/:requestId/approve`     | Reviewers                                |
| `POST /profile-requests/:requestId/reject`      | Reviewers, with a reason                 |
| `GET /employees/:employeeId/contact-details`    | `employee.sensitive.view`, audited       |

**When someone leaves.** Archiving an employee keeps their login's read-only
access to their own profile and past payslips. From the employee's profile, HR
sees whether they have a login and can **Disable login**, which is audited. It
is shown first once someone has left and can still sign in, and otherwise after
their personal details.
Logins that also have a staff role are changed from **Team**.

**Invitations.** Links work once, expire after 48 hours and can be revoked.
Only the token's digest is stored. The invitation is emailed (see
`SMTP_URL` / `MAIL_OUTBOX_DIR`), and the inviter can still copy the link.
Tokens travel in the URL fragment and POST body, never in API paths or query
strings. Existing account holders accept with their existing password. Five
wrong employee numbers end an employee invitation; send a new one.

**Signing in.**

- **Two-step sign-in** with an authenticator app is required for everyone who
  can see pay or bank data (Owners, Administrators, HR Managers, Payroll
  Managers and Accountants), set up at their next sign-in, and optional for
  Managers and Employees under **Password and sign-in**. Setup shows a QR
  code to scan with the app, with a link and a key to type as
  alternatives. Ten single-use recovery codes are shown once. A role change
  applies on the next request.
- **Remember this device for 30 days** is ticked under the code (untick it
  on a shared computer): that browser then skips the code, never the
  password, for 30 days. Changing or resetting the password, or setting up
  the authenticator again, ends every remembered device; **Password and
  sign-in** lists them, with **Forget all devices** (ADR 0037).
- **Forgot password?** emails a link that works once for 30 minutes. The
  answer never says whether an account exists, and completing the reset
  signs out every device.
- **Password and sign-in** also changes the password and lists where you're
  signed in, with **Sign out other devices**.

**Notifications.** The bell shows unread notifications, for example when a
payroll is approved or finalized, when an employee asks to change their
details, and when that change is decided. Each one has a button to the page
where it is dealt with (for example **See payslip** or **Review**); opening it
marks it read. Emails are queued with the change that causes them and retried
up to five times.

## Billing

**Company → Billing** (Owners only, `billing.manage`; ADR 0033) shows the
plan and monthly price, every invoice with its state (due by, overdue since,
paid on, or void, and what is left after a part payment) and the receipt for
every payment, each downloadable as a PDF. The Owner, and the billing email if
one is set, get an email for each new invoice and each receipt. No payment
provider is connected: ZamPayroll's operator issues invoices and records
payments (runbook section 9). Invoices charge no VAT until the seller's VAT
status is confirmed (open question P41).

## Temporary access for an implementation partner

To let someone set the company up remotely, invite them in **Team** with the
role the work needs, then open **Temporary access** on their row and choose the
day access ends (at most 30 days ahead). Access stops by itself on that day; you
can suspend them earlier or remove the limit
([ADR 0032](decisions/0032-temporary-access.md)). Everything they do is in the
audit log under their own name.

## Leave

**People → Leave** ([ADR 0026](decisions/0026-leave.md)) lists requests waiting for
a decision. HR Managers, Managers, Administrators and Owners approve or decline
them, never their own; approved leave can be cancelled with a reason. HR adds
the company's leave types (paid or unpaid, days each year or no limit, earned at
the start of the year or month by month) and adjusts a person's balance for
carried-over or agreed days. Nothing is prefilled from the Employment Code Act
until S11 is confirmed. Employees ask for leave, see balances and withdraw
pending requests under **Leave** in their own pages. Only Monday to Friday count; public holidays are
not deducted. Leave does not change pay by itself: deduct unpaid leave as a
one-off amount in the payroll.

## Employee documents

**People → (person) → Documents** keeps PDF, PNG or JPEG files up to 5 MB with the
record ([ADR 0027](decisions/0027-employee-documents.md)). HR chooses whether the
employee sees a document under **Docs** and can ask them to confirm they read it.
Files are checked by content, PDFs with scripts or attachments are refused, and
downloads are always attachments; no virus scanner is connected. Removing a
document deletes the file and keeps a note of it.

## 2026 monthly statutory starting point

**Statutory rules → Use 2026 rates** prefills a company draft for 1 January–31 December 2026. PAYE retains cumulative monthly bounds K5,100 / K7,100 / K9,200 and rates 0% / 20% / 30% / 37%. NAPSA remains 5% each of covered gross earnings, with the annual contribution cap increased to K1,861.80 each (earnings ceiling K37,236). NHIMA remains 1% each of basic salary, with no monetary cap. Only BASE_SALARY treatment is supplied; every allowance people get is listed below it with nothing chosen, and the draft can't be saved until each has a reviewed treatment.

Evidence reviewed 6 September 2026:

- [PwC 2026 income-tax table](https://taxsummaries.pwc.com/zambia/individual/taxes-on-personal-income), reviewed 24 July 2026: annual bands divided by 12 match the existing monthly ZRA reference. The ZRA 2026 practice-note download could not be retrieved during this review; the preset labels PwC as its publisher.
- [NAPSA notice dated 5 January 2026, copy hosted by CRS](https://www.crs.co.za/wp-content/uploads/2026/01/NAPSA_Revision_of_Contribution_Ceiling_2026.pdf), read directly and corroborated against [PwC's 2026 NAPSA update](https://taxsummaries.pwc.com/zambia/individual/significant-developments). The rate is unchanged; carrying forward the 2025 cap would be incorrect.
- [NHIMA regulations, Third Schedule](https://www.nhima.co.zm/download/document/813df761802019102159cc9cc7.pdf), supported by the [NHIMA FAQ](https://www.nhima.co.zm/elementor-1783/).

Reference retrieval writes nothing. Saving creates a draft through the existing authorized API; recorded verification is still required before calculation. The preset never updates existing configurations or finalized snapshots, and never serves as a calculator fallback. Do not extend its dates into 2027 without a new annual review.

## Bank payment templates

**Bank batches → Salary files** turns finalized payroll into a CSV in your
bank's own layout (ADR 0036). Set it up once, optionally during **Setup**
(the optional "Bank payment file" step):

1. Choose your bank. Formats already approved for that bank, and the generic
   ZamPayroll layout, are listed with their status. Pick one and enter only
   your company's values (for example your debit account): no upload.
2. Or upload your bank's blank CSV template (or a few sample rows, at most
   256 KB, UTF-8). ZamPayroll detects the separator, encoding and headings,
   suggests what each column holds, and you confirm or change each one.
   **Check template** must pass before **Save template**. You can offer the
   layout's structure (never your values) to other companies at that bank;
   ZamPayroll reviews it before it is listed.
3. Under **Bank file from finalized payroll**, choose the payroll and the
   template. The review shows employees paid and excluded (with reasons),
   the total in ZMW, the template and format version, warnings such as two
   employees paid into one account, and the reconciliation: file total plus
   excluded pay equals approved net pay. A file that does not reconcile
   cannot be downloaded. Confirm the review, download, then upload the file
   in your bank's channel and authorise payment there.
4. After your bank accepts a file, **Record bank acceptance** with the
   bank's reference: the template becomes "Bank tested". **New version**
   keeps the old version and its download history.

Status means: Unverified (not checked), Structurally validated (complete,
and a test file reads back exactly; not proof the bank accepts it), Bank
tested (a bank accepted a file, with a recorded reference), Deprecated
(replaced or retired; kept for history). Everything here needs
`payments.export`. Templates with rows above the headings are not supported
yet; FNB Zambia keeps its own file tool below.

## Bank access and statement reconciliation

**Bank batches** now includes Bank access, Salary files and Reconciliation. The
access guide covers 15 commercial banks with sources and downloadable request
briefs. The employer must obtain bank onboarding and technical access before live
payments or automatic statement feeds can be implemented. No bank is connected.
See [bank research and onboarding](bank-integration-research.md) for the complete
bank-by-bank findings and requirements.

Reconciliation compares an uploaded, normalized ZMW statement with immutable
finalized payroll. Download the template, preserve transaction IDs/references,
use negative debits with two decimal places and select the full statement date
range. The review flags missing, mismatched and multiple entries, including
possible reversals, and leaves unrelated entries unmatched. It never infers
individual payment settlement from a consolidated batch debit. Files are limited
to 500 KB / 5,000 rows. Results are transient, with a full CSV download; no bank
confirmation or paid status is recorded. The upload's ownership, authenticity and
completeness require the operator's review against the original bank statement.

Payment instructions, the payment schedule, salary templates and the FNB
file need `payments.export` (Owner, Administrator, Payroll Manager); the
expected-payments list and statement reconciliation show references and
amounts only and stay with `reports.view`.

Payment instructions and generated salary-template references now share a stable
20-character reference per company/period/employee. Previously downloaded files
retain their original references and need manual matching if already submitted.
Do not submit a payroll again just to change its reference. The reference is not
a live bank idempotency implementation. The existing FNB file workflow and
reviewed custom templates remain manual bank-upload tools.
