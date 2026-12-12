# ADR 0023: Previous-payroll comparison

- Status: Accepted
- Date: 2026-12-09

## Context

New customers move from Excel or another payroll system. Before they trust
ZamPayroll they need to see that it pays the same people the same amounts as
their old system, or exactly where and why it differs (a parallel run).
docs/business-context.md lists this reconciliation as a roadmap priority.

## Decision

1. **Compared against a run.** A comparison belongs to one ZamPayroll run
   that has been calculated (calculated, approved or finalized; not draft or
   cancelled). The customer runs the month in ZamPayroll and uploads what the
   old system paid for the same month.
2. **Same file readers as imports.** The upload goes through the import
   wizard's resource-limited readers (ADR 0015, ADR 0022): .xlsx, .csv,
   .docx and .pdf, same size limits, same worker. Nothing is evaluated.
3. **Fields.** Employee number, name, basic salary, gross pay, PAYE, NAPSA
   (employee), NHIMA (employee) and net pay. Headings are matched with the
   import's normaliser and a short list of payroll headings; a heading that
   names the employer's share ("NAPSA Employer") is never used for the
   employee deduction. The person reviewing can change every column.
4. **Exact money.** Amounts are read with the import's money cleaner into
   ngwee (bigint). Negative amounts (refunds) are accepted as "-12.00" or
   "(12.00)". A cell with more than two decimals or that is not an amount is
   reported as unreadable, never rounded. Differences are exact.
5. **Matching.** By employee number first; a row without a number matches by
   name only when the name is unique on both sides (word order ignored).
   Each line is Same, Different, Only in your file, Only in ZamPayroll or
   Couldn't read. A person listed twice is flagged. Total rows are skipped.
6. **Storage and retention.** `app.payroll_comparisons` keeps the extracted
   grid for 30 days so the review and report can be reopened, then
   `app.purge_expired_payroll_comparisons()` (run hourly by the API) clears
   it. The column choice and the summary counts remain. The runtime role has
   no DELETE.
7. **Access.** Reading needs `payroll.view`; uploading and changing columns
   need `payroll.create`, enforced in routes and by restrictive RLS policies.
   Uploads, column changes and report downloads are audited
   (`payroll.comparison-uploaded`, `-updated`, `-downloaded`).
8. **Report.** Excel (text cells, no formulas, amounts as exact two-place
   text) or CSV, with counts, totals per field and every line.

## Consequences

- The comparison never changes payroll. Differences are fixed in the
  employee's pay or rules, then the run is recalculated and compared again.
- Old-system files hold names and pay; they are kept no longer than 30 days.
