# ADR 0015: Excel employee import wizard

## Status

Accepted, 29 November 2026.

## Context

Businesses move to ZamPayroll from Excel. The first import only accepted CSV with
exact template headings, ISO dates and plain decimals, and was create-only. A
later change parsed `.xlsx`/`.xls` in the browser with SheetJS `xlsx@0.18.5`,
which npm audit reports as vulnerable (GHSA-4r6h-8v6p-xvw6 prototype pollution
and GHSA-5pgg-2g8v-p4x9 ReDoS). Fixed SheetJS versions are published only
outside npm. The business goal is a migration from an existing payroll workbook
in under 30 minutes, on a phone if necessary.

## Decision

### Parsing

- Parse uploads on the server, in a `worker_threads` worker. The worker has
  128 MB of old-generation memory, a 4 MB stack, an empty environment and a
  5-second timeout, and at most two parses run at once. The worker returns
  either a result or an error code, never a message, so file contents cannot
  leak into logs.
- Read `.xlsx` with our own small reader. It uses `fflate` for inflation and
  `saxes` for XML; neither has advisories, and both are small.
  - The reader walks the ZIP central directory itself and inflates only the
    parts it needs, in 4 KB steps. It counts real output bytes against
    per-entry, total and ratio limits, rather than trusting sizes declared in
    the file.
  - It rejects ZIP64, encrypted entries, duplicate names, any `DOCTYPE` or
    `ENTITY`, macro-enabled content types and `vbaProject.bin`.
  - Formulas are never evaluated; only the cached `<v>` value is read. External
    links, drawings and embedded objects are never opened.
- Legacy `.xls` (BIFF) is not supported. Users are told to save as `.xlsx`.
- CSV uploads use the existing `parseCsv` and become a single text-only sheet.
- Every limit is a constant in `modules/workforce/import/limits.ts`, with
  boundary tests. One import holds at most 300 employees (350 stored sheet
  rows). This was raised from 250 on 30 November 2026 after measuring a
  300-employee file end to end (upload, review, commit and undo each took
  0.4–3.5 s on a loaded development machine); 2,000 rows stay refused because every review edit would
  return about 1.5 MB of preview. See `docs/archive/workstreams/a.md`.

### Reviewing a draft

- The upload stores the extracted cell grids in a tenant-scoped draft
  (`app.employee_import_drafts`) for two hours (sliding). The grids are cleared
  on commit, cancellation or expiry by `app.purge_expired_import_drafts()`.
- Mapping, fixes, skips and duplicate decisions are sent as small JSON patches;
  the file is never re-uploaded.
- Cleaning is pure and lists every automatic change.
  - Money, dates, leading zeros and name splitting are tolerant.
  - Negative, ambiguous or over-precise amounts are issues, never rounded.
  - Blank opening balances are issues unless the user explicitly chooses
    "treat blanks as zero".
- Existing employees are matched by employee number, NRC and TPIN.
  - A matched row defaults to Skip.
  - Updates apply only to fields the user ticks.
  - Salary and opening-balance updates are refused where finalized payroll
    would be contradicted.
- NRC fills the NRC field. It becomes the employee number only when the user
  explicitly chooses that, or chooses generated `EMP-001` numbers.

### Commit

- Commit recomputes the preview inside the transaction and requires the digest
  the user reviewed. The digest is canonical JSON over the file hash, the state,
  the row outcomes and the versions of matched employees.
- Commit writes employees, employments, salaries, payroll details, a batch with
  per-employee items recording the versions written, an import report and
  per-employee plus batch audit events, all in one transaction.
- Column choices are remembered per company, as header text only.

### Undo

Undo is implemented by `app.revert_employee_import()`, a narrow
security-definer function. **It is the single exception to "no runtime hard
deletes".**

- It deletes only rows the batch created, and restores the before-values of
  fields the batch updated.
- It acts only within the transaction's tenant, and only for an active
  membership.
- It refuses to act once any payroll run includes an imported employee. For
  updated employees, this means any run created after the import.
- It refuses to act if anything the batch wrote has changed since, compared by
  row versions.
- It returns a result rather than raising, so a refused undo changes nothing.
- The undo window has no time limit; it closes when payroll first includes an
  imported employee.
- The undo is one statement. A 300-employee undo measured 1.2 s and 3.5 s on
  a loaded development machine, leaving only about 1.5 s of margin under the
  default 5 s statement timeout. The undo transaction therefore sets a 30 s
  statement timeout with `set_config('statement_timeout', …, true)` (the
  same as `SET LOCAL`), so it ends with that transaction and never applies
  to the pooled connection's next use; an integration test checks this.

## Consequences

- Undo and re-import let a business correct a bad migration without leftover
  archived records or reserved employee numbers.
- Batch history is append-only for the runtime role. Batch items keep employee
  ids without a foreign key, so the history survives an undo.
- Import drafts briefly hold payroll data at rest in a tenant table with forced
  RLS. They are cleared within two hours.
- `fflate` and `saxes` must be direct API dependencies. The `xlsx` package must
  be removed from the web workspace.
- Allowance and deduction columns, `.xls`, an `.xlsx` template, position-title
  updates and NAPSA month-to-date opening fields remain future work.
