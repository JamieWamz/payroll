# ADR 0019: Report access and payment files

- Status: Accepted
- Date: 2026-12-01
- Amends: ADR 0014 (exports), ADR 0017 (role table)

## Context

`reports.view` covered every payroll download, so an Accountant could
download the payments CSV, bank-layout operator templates and the FNB review
file, all of which print bank account numbers. The run detail JSON
(`payroll.view`) also returned each employee's whole identity snapshot:
NRC, TPIN and bank details. Open question P12 asked whether that was
intended.

The owner decided (1 December 2026): Accountants see TPIN, NAPSA and NHIMA
numbers in report downloads, but never bank account numbers. Only Payroll
Managers and above export payment files.

## Decision

1. **New permission `payments.export`** ("Download payment files with bank
   account numbers"), added to the central catalogue by migration
   `20261220000000_payments_export_permission.sql` and granted to Owner,
   Administrator and Payroll Manager. Accountants keep `reports.view`
   without it.
2. **Payment files need it.** A payment file is a download whose purpose is
   bank details: the payment schedule, the payments CSV, the FNB review file,
   and any operator template (export or preview) that maps `accountNumber`,
   `bankCode` or `branchCode`. Fixed payment-file routes declare
   `payments.export`; templates are checked in the handler because the
   answer depends on the saved layout. Without the permission: 403.
3. **Everything else carries no bank details.** Documents built from
   finalized snapshots receive the snapshot with bank name, account name,
   account number, branch and bank code blanked, unless the route is a
   payment file. Tax numbers stay: registers, payslips, statutory schedules,
   the annual working paper and PAYE-layout templates keep TPIN, NAPSA and
   NHIMA numbers for everyone with `reports.view`.
4. **Run JSON is not a document.** `GET /payroll-runs/:runId` and the
   payroll overview return each employee's name, number and position only.
5. **Every download of stored payroll data is audited** as
   `payroll.document-downloaded`
   with flat metadata (`kind`, `format`, `employees`, and for the schedule
   `missing_bank_details`). Operator template exports were not audited
   before; they are now (`kind=template-export`, `bank_details`). The annual tax
   working paper is audited too (`kind=annual-tax`, `year`). The statement
   reconciliation is not: it returns the operator's own uploaded statement
   matched against payment references and amounts, with no stored personal
   identifiers.
6. The screens hide payment-file buttons without `payments.export`. That is
   convenience; the API is the control.

Role table change to ADR 0017: Owner and Administrator gain
`payments.export` (they hold every permission except the listed
exclusions); Payroll Manager gains `payments.export`; Accountant is
unchanged.

## Consequences

- An Accountant can no longer produce a bank upload or check account numbers
  from ZamPayroll; reconciling a bank statement still works, because
  statement review matches on payment references and amounts, not accounts.
- An HR Manager still sees an employee's bank details on the employee
  profile (`employee.sensitive.view`, audited). That is a profile view, not
  a report download, and was not part of P12.
- Adding a document later: it gets bank-free snapshots by default. Making
  it a payment file is a deliberate choice of route permission and
  `finalizedEntries(..., { bankDetails: true })`.
- The full download table is kept in `docs/payroll-workflows.md`.
