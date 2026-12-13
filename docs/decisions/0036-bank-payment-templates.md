# ADR 0036: Bank payment templates and the Bank Format Library

- Status: Accepted
- Date: 2026-12-13

## Context

Employers pay salaries by uploading a CSV to their bank's business channel.
Every bank, and often every bank product, wants its own layout. ZamPayroll
already had three file tools: the payment schedule (fixed columns), the FNB
Zambia file (manually entered rows, the bank's published layout) and
operator-defined export templates (`operations_settings`, unversioned, with
no reconciliation). None of them turns finalized payroll into a file in the
customer's own bank layout with a reconciliation the customer can trust.
Once one customer has mapped a bank's layout, the next customer at that
bank should not have to upload and map it again.

## Decision

1. **Three things are kept apart.**
   - **Global Bank Format Library** (`app.bank_formats`): reusable layouts,
     structure only (headings, mappings, formatting rules). Never a company
     value, employee, account or company id. Versioned per `format_key`; a
     bank can have several formats and versions. Written only by an operator
     over the operator connection (`npm run bank-formats`, runbook section
     10); every company reads it.
   - **Company configurations** (`app.bank_payment_configurations`, tenant,
     RLS): a pinned copy of the structure plus the company's own values in a
     separate `company_values` column (for example its debit account). A
     library change never alters a company's copy.
   - **Canonical payment** (`modules/banking/payment-files`): beneficiary
     name, account, bank, bank code, branch code, amount, currency,
     reference, payment date, employee number, built from the finalized
     snapshot. Layouts map columns to these fields, to a fixed text, to a
     company value slot, or leave them empty.
2. **The library grows only through controlled approval.** A customer may
   offer an uploaded layout (structure only) as a submission
   (`app.bank_format_submissions`, tenant). It is never visible to other
   companies until an operator runs `approve`, which validates the structure
   again and copies it into a new library version marked
   `customer_submission`. `reject` records a reason the company sees.
   Formats ZamPayroll defines itself are marked `zampayroll`.
   A shared layout may not carry company details: headings, fixed text,
   company-value names and the product name are refused, both on
   submission and again at approval, if they contain a run of five or more
   digits or an email address. The runtime role cannot write to the library
   or review a submission at all (no grants).
3. **Status, forward only:** unverified → structurally validated → bank
   tested → deprecated. Structurally validated means the layout's rules pass
   and a file made from fictional payments reads back exactly; it says
   nothing about bank acceptance. Bank tested needs evidence: for a library
   format, the operator's evidence note; for a company configuration, a bank
   acceptance reference recorded by a member after at least one file was
   exported with it. Triggers enforce the order and that structure never
   changes; an edit is a new version, and the earlier one is deprecated but
   kept, with its exports.
4. **Payroll integrity.** The file is built only from a finalized, unreversed
   run's snapshots and never calculates. Every employee is either in the file
   or listed as excluded with reasons (no net pay, no account, a value the
   layout cannot hold, formula-like text). Nothing is rounded, truncated or
   converted; non-ZMW pay is an error. Before any file: snapshot net pay must
   equal net pay from the run's normalized component lines, and the
   generated file is read back with the same CSV library and must match the
   plan row by row (amount, account, reference) and in total. Exclusions and
   duplicate-account warnings need one acknowledgement. Each download is
   recorded in `app.bank_payment_exports` (counts, total, SHA-256; no account
   numbers) and audited.
5. **CSV handling.** `csv-parse` and `csv-stringify` (pinned, MIT, no
   dependencies). Uploads: `.csv` only, at most 256 KB, UTF-8 or UTF-8 with
   BOM, Excel/Word/PDF/UTF-16 refused with advice. Analysed in memory and
   discarded: never written to disk or stored. Only shapes of sample values
   ("numbers with leading zeros") are used, never the values. Templates with
   rows above the headings (batch headers, control totals) are refused: a
   generic layout cannot reproduce them.
6. **Permissions.** Every route needs `payments.export` (Owner,
   Administrator, Payroll Manager), as for other payment files (P12).
   Restrictive RLS requires it too. The runtime role reads the library, and
   has no DELETE on any of these tables.
7. **FNB stays as it is.** Its layout has a three-row preamble with a control
   total and needs an account type the payroll does not hold, so it is not
   moved to the generic engine. `fnb-zambia.ts` is unchanged and its
   byte-exact tests remain the regression baseline.

## Consequences

- One customer's mapping serves every later customer at that bank once
  approved; they pick the format and enter only their own values.
- Operators must review submissions; nothing reaches the library unattended.
- No bank is connected and nothing is sent. "Bank tested" is evidence
  recorded by people, not a certification.
- The older operator export templates still work; new salary layouts should
  use bank payment templates.
