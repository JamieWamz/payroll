# ADR 0038: Importing pay items and the customer's payroll layout

- Status: Accepted
- Date: 2026-12-14
- Amends: ADR 0015 (employee import wizard), ADR 0022 (Word and PDF imports)

## Context

The import wizard left allowance and deduction columns out (ADR 0015 listed
them as future work). An end-to-end test with a fictional school showed the
cost: the first payroll after an import paid basic salary only, K18,600
short of the old system's gross for ten people. The owner asked for
allowance columns to come in, and for the customer's payroll to take the
format of the sheet they imported: the columns and headings they already
know.

## Decision

1. **Monthly pay items from columns.** A column can be a _monthly
   allowance_ or a _monthly deduction_ as well as a field. Many columns can
   be pay items (at most 20 per import), so the draft keeps them in
   `payItems`, one entry per column, beside the one-to-one `mapping`.
   - Detection suggests allowances (housing, transport, lunch, medical,
     responsibility, acting, …, or "… allowance") and repeating deductions
     (loan, union, insurance, funeral, welfare, savings, pension fund, …).
     Columns that change every month (overtime, bonus, commission, arrears,
     leave pay, gratuity, advances) are not imported: they stay one-off
     amounts in each payroll (ADR 0024). Totals and balances are not
     imported either.
   - Each pay item gets a code from its heading ("Housing Allow." →
     `HOUSING_ALLOW`) and a name; both can be edited, and codes reserved by
     the calculator are refused. Choices are remembered per heading in
     `employee_import_column_memory` (`field = 'payItem'`).
   - Amounts are read exactly. A blank or zero means the person doesn't get
     the item. Negative amounts and more than two decimals are row errors,
     fixable in the review, never rounded.
   - A new person's pay items start on the same day as their salary. For
     someone already in ZamPayroll, a new or changed pay item is ticked like
     any other field: the open item ends the day before the first payroll
     month and the new one starts then, refused where finalized payroll
     would be contradicted. A blank never ends an existing item.
   - When the sheet has a gross column, basic salary plus the imported
     allowances is compared with it to the ngwee. A difference is a row
     warning: an allowance column may be missing, or that month's gross
     included a one-off amount.
2. **Undo covers pay items.** `app.revert_employee_import()` (migration 20261231001400) treats the pay items an import recorded in `written` as
   its own: it removes them and reopens the items it ended. Any pay item
   added or changed after the import still blocks undo. Undo stays the same
   sanctioned hard delete (ADR 0015, ADR 0031), over one more table.
3. **No tax treatment is ever decided by the import.** Every allowance code
   needs its PAYE, NAPSA and NHIMA treatment in the verified statutory rules
   (ADR 0011, 0012). The confirm step says so; the rules form lists each
   allowance people get with nothing chosen and refuses to save until each
   is chosen; payroll refuses to calculate with a message naming the pay
   item and the rules version; the setup checklist keeps the rules step open
   while an allowance has no treatment. Adding a treatment to a year whose
   rules are already verified uses ADR 0039.
4. **The customer's payroll layout.** At commit, "Use this sheet's layout
   for payroll downloads" (offered and ticked when the sheet has pay items
   or gross, net, total or statutory columns) keeps the sheet's columns in
   `app.company_payroll_layouts`: headings and what fills each column, no
   people and no amounts. One layout per company; a later import that keeps
   its layout replaces it; "Stop using it" in Settings turns it off without
   deleting it.
   - Each calculated, approved, finalized or reversed payroll downloads as
     "Payroll sheet in your layout" (`.xlsx` or CSV,
     `GET …/payroll-runs/:runId/documents/layout-sheet`, `reports.view`).
     Every figure comes from the run's snapshots: basic salary and pay items
     from the breakdown lines (prorated lines added together), gross, PAYE,
     NAPSA, NHIMA, employer contributions, total deductions and net pay from
     the calculation, and year-to-date taxable income and PAYE from the
     opening context plus this run. Totals are exact sums.
   - Columns ZamPayroll has nothing for (for example "Overtime" or "Days
     worked") stay empty and are listed under the totals. Bank columns are
     blank for anyone without `payments.export` (ADR 0019), with a note.
     Text is formula-safe in both formats. Each download is audited.
   - Separate first-name and surname columns are filled by splitting the
     name the payroll recorded at its last space.

## Consequences

- An imported payroll pays what the old system paid each month once the
  allowances have their treatment, and the first run's gross can be checked
  against the old sheet (also with the previous-payroll comparison, ADR
  0023).
- More codes exist per company, and each allowance's statutory treatment is
  a reviewer's decision recorded in the verified rules. Open question S5
  (how NHIMA treats allowances) still decides what reviewers choose.
- The layout sheet is a review and familiarity aid, not a statutory return
  or a bank file.
