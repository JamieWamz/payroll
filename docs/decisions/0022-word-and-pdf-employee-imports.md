# ADR 0022: Word and PDF employee imports

- Status: Accepted
- Date: 2026-12-08
- Amends: ADR 0015 (employee import wizard)

## Context

Customers arrive with their staff list in whatever they already keep: an
Excel workbook, a CSV export, a table in a Word document, or a PDF printed
from another payroll system. The import wizard (ADR 0015) read only .xlsx
and .csv. The owner asked for onboarding to take all of these, with every
column landing on the system's own fields.

## Decision

1. **One pipeline.** A Word document or a PDF is turned into the same
   `ParsedWorkbook` grid the Excel and CSV readers produce. Everything after
   that is unchanged and shared:
   - heading matching (`column-matching.ts`);
   - cleaning, which lists every change and never rounds or guesses money;
   - the preview, the review, the commit and undo.

   The integration test reads one fictional list as .xlsx, .docx and .pdf
   and requires the same fields and the same rows from each.

2. **Word (.docx), `docx-reader.ts`.**
   - **What it reads:** only `word/document.xml`, the main part named by the
     package relationships. Each top-level table becomes one "sheet", named
     "Table 1", "Table 2" and so on, and people choose the table as they
     choose an Excel sheet.
   - **Cells:**
     - the paragraphs in a cell are joined with spaces;
     - `w:gridSpan` and `w:vMerge` become merge ranges;
     - deleted and moved-away text (`w:del`, `w:moveFrom`), field codes
       (`w:instrText`) and alternative renderings (`mc:Fallback`) are
       skipped;
     - the text of a nested table stays with the cell that holds it.
   - **Never read:** macros, embedded objects, images, headers, footers,
     comments and external links.
   - **Refused:** `.docm`, `.doc`, encrypted files and documents without
     tables, each with plain advice.
   - **Shared safety:** the ZIP and XML handling is the Excel reader's,
     moved unchanged into `ooxml-package.ts`: real inflated bytes counted
     against the ratio and size budgets, and any DOCTYPE or ENTITY refused.
3. **PDF, `pdf-reader.ts`.** A PDF has no tables, only text drawn at
   positions, so the table is rebuilt:
   1. **Lines and cells:** text pieces are grouped into lines by height,
      and a line's pieces into cells at gaps wider than a word space.
   2. **Joined text:**
      - PDF.js joins nearby text into one item. A row printed as one
        string padded with spaces is split at the runs of spaces.
      - A heading that is not exactly a known name is split when its
        words form two or more known names ("TPIN Bank").
      - A data cell that runs across a column's start is cut at the space
        nearest that start.
   3. **The heading line:** the line with the most recognised headings,
      which must be at least two. Its cells set the columns.
   4. **Rows:** each later line becomes a row, every cell placed under the
      heading it overlaps most.
      - **Skipped:** a heading repeated on a later page, and "Page 2 of 3"
        lines.
      - **Wrapped lines:** a line with nothing in the first column and no
        digits joins the row above (a wrapped name or job title). A line
        with digits never does, so amounts are never moved between rows;
        it stays a row of its own and the review flags it.
   5. **The review:** shows "Read from a PDF: check every row".
4. **PDF.js.**
   - **Version:** `pdfjs-dist` 6.5.438 (Apache-2.0), pinned exactly. It is
     the only new runtime dependency; a PDF parser of our own would be the
     larger risk.
   - **No eval:** version 6 has no eval path. Its `isEvalSupported` option
     no longer exists, and the built files contain no `new Function` or
     `eval(`, checked on 8 December 2026.
   - **Options off:** font loading, system fonts, XFA forms, ranged and
     streamed loading, and fetch.
   - **Where it runs:** inside the import worker, whose code is the only
     thing that leaves it: a result or an error code, never file contents.
   - **Native canvas:** its optional native canvas package
     (`@napi-rs/canvas`) is installed by npm but is not needed to read
     text.
5. **Limits** (in `limits.ts`; each has a test at the boundary):
   - **Word:** at most 30 tables.
   - **PDF pages and text:** at most 30 pages and 60,000 text pieces.
     Scanned PDFs, which have no text, are refused, since reading them
     would need OCR.
   - **Worker memory and time:** the PDF worker gets 256 MB and 15 s. It
     was measured on 8 December 2026: a 30-page, 300-employee PDF ran out
     of memory at 64, 96 and 128 MB, and read in about 6 s at 256 MB.
   - **One PDF at a time:** at most one PDF is read at once, so PDF
     reading never takes more than 256 MB.
   - **Unchanged:** the rows per table, the employees per import and the
     5 MB upload stay as in ADR 0015.
6. **Headings.** More alternatives seen in Word and PDF lists:
   - "Names in Full", "Surname and Other Names" and "Name of Staff";
   - "Payroll ID";
   - "NHIS No";
   - "Date of First Appointment";
   - "S/No" and "Serial No" are row counts and are not imported. A bare
     "No" or "#" is not treated as a row count: it may be the employee
     number.
7. **Errors** are worded for the file type: a damaged Word document gets
   Word advice, not Excel's.
8. **Database.** Migration `20261226000000` widens
   `employee_import_drafts.file_kind` to `docx` and `pdf`. Grants are
   unchanged.

## Consequences

- Most staff lists can be imported without retyping. Word tables are read
  exactly. PDFs are read on a best-effort basis and must be checked row by
  row, which the review screen says.
- Unusual PDF layouts may need a fix in the review, or an Excel or Word
  copy: rotated pages, columns of very uneven width, or cells wrapped over
  several lines that include numbers.
- A PDF read can use up to 256 MB of API memory while it runs.
- OCR of scanned PDFs is out of scope (open question P39).
