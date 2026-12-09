# ADR 0022: Word and PDF employee imports

- Status: Accepted
- Date: 2026-12-08, revised 2026-12-09 after independent review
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
   - **What it reads:** only the main document part named by the package
     relationships. Each top-level table becomes one "sheet" ("Table 1",
     "Table 2", …), and people choose the table as they choose an Excel
     sheet.
   - **Cells:**
     - the paragraphs in a cell are joined with spaces;
     - `w:gridSpan` and `w:vMerge` become merge ranges;
     - the text of a nested table stays with the cell that holds it, space
       separated.
   - **Skipped:** deleted and moved-away text (`w:del`, `w:moveFrom`),
     field codes (`w:instrText`), alternative renderings (`mc:Fallback`),
     hidden text (`w:vanish`) and the placeholder text of an empty content
     control.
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
      and a line's pieces into cells at gaps wider than a word space. PDF.js
      itself joins text that sits close together:
      - a row drawn as one string padded with spaces is split at the runs
        of spaces;
      - a heading that is not exactly a known name is split when its words
        form two or more exact known names ("TPIN Bank");
      - a data cell that runs across a heading's start is cut at the space
        nearest that start.
   2. **The heading line:** the line with the most recognised headings,
      which must be at least two.
   3. **Columns:** taken from the data. The horizontal ranges the values
      occupy, separated by gaps that run through every data row, are
      matched to the heading they overlap. Where a range overlaps no
      heading, it goes to the last heading that starts at or before it:
      a right-aligned amount under a narrower, left-aligned heading,
      Excel's default. Only a range that bridges two headings is decided
      cell by cell.
   4. **Two values under one heading on one line:** text joins with a
      space. If either value holds a digit they are kept apart with " | ",
      which cleaning rejects, so the row is flagged instead of "12" and
      "500.00" becoming 12 500.00.
   5. **Wrapped lines:** a line with nothing in the first column and no
      digits is a wrapped name or job title. It joins the nearer row on its
      page: the row above when cells are top-aligned, or the row below when
      they are bottom-aligned (Excel's default). A line with digits never
      joins another row.
   6. **Skipped:** a heading repeated on a later page, and "Page 2 of 3"
      lines.
   7. **The review:** the sheet and review steps say "Read from a PDF:
      check every row against the PDF".
4. **PDF.js.**
   - **Version:** `pdfjs-dist` 6.5.438 (Apache-2.0), pinned exactly. It is
     the only new runtime dependency; a PDF parser of our own would be the
     larger risk.
   - **No eval:** version 6 has no eval path. Its `isEvalSupported` option
     no longer exists, and the built files contain no `new Function` or
     `eval(`, checked on 8 December 2026 by the lead and the reviewer.
   - **Off:**
     - WebAssembly (`useWasm: false`; PDF.js would otherwise compile
       PostScript functions in a PDF to WebAssembly);
     - images over a million pixels;
     - the image decoder, font loading, system fonts and XFA forms;
     - ranged and streamed loading, and fetch. The cMap, font, wasm and
       ICC addresses are unset, so nothing is fetched.
   - **Where it runs:** in the import worker's thread. Only a result or an
     error code leaves the worker, never file contents.
   - **Native canvas:** in Node, PDF.js loads its optional native canvas
     package (`@napi-rs/canvas`, Skia) on first use. Reading text works
     without it, so the API image deletes it after `npm ci`.
     `--omit=optional` cannot be used, because argon2's native builds are
     optional packages too.
5. **Memory and time.** The worker's V8 heap limit (256 MB for PDFs) does
   not cover the typed arrays PDF.js decodes into. The first version
   claimed a 256 MB bound it did not have: the reviewer grew the process
   to 799 MB with a 299 KB PDF. Now:
   - **Before PDF.js:** `pdf-budget.ts` inflates every plain Flate (zlib)
     stream in chunks against a 40 MB total, as the Excel and Word readers
     do for ZIP entries. LZW, which can expand without bound and is not
     used by current PDF writers, is refused. Both give "too complex".
   - **While PDF.js runs:** the API watches its own resident memory every
     20 ms and stops the worker if the process grows by more than 256 MB.
     This catches whatever the pre-check cannot see: encrypted streams,
     Flate behind another filter, and image data.
   - **Measured** on 8 and 9 December 2026, with the compiled worker:
     - a 30-page, 300-employee PDF grew the process by 86 MB on the first
       read and 24 MB after that, in 5–6 s;
     - it ran out of heap at 128 MB and read at 256 MB;
     - a 0.8 MB PDF hiding 400 MB of Flate behind ASCIIHex was stopped
       at the budget.
   - **Concurrency:** one PDF is read at a time. The timeout is 15 s.
   - **Other limits:** at most 30 pages, 60,000 text pieces and 30 Word
     tables, each tested at its boundary. Scanned PDFs, which have no text,
     are refused, since reading them would need OCR. Rows per table,
     employees per import and the 5 MB upload stay as in ADR 0015.
6. **Headings.** More alternatives seen in Word and PDF lists:
   - "Names in Full", "Surname and Other Names" and "Name of Staff";
   - "Payroll ID";
   - "NHIS No";
   - "Date of First Appointment".

   "S/No" and "Serial No" are treated as row counts, and not imported,
   only when their values count up (1, 2, 3…). Some employers use "S/No"
   for a staff number. A bare "No" or "#" is never treated as a row count.
   "National Health Insurance" alone stays a deduction amount, not the
   NHIMA number.

7. **Errors** are worded for the file type: a damaged Word document gets
   Word advice, not Excel's.
8. **Database.** Migration `20261226000000` widens
   `employee_import_drafts.file_kind` to `docx` and `pdf`. Grants are
   unchanged.

## Consequences

- Most staff lists can be imported without retyping. Word tables are read
  exactly. PDFs are read on a best-effort basis and must be checked row by
  row, which the review screen says. Every heuristic above prefers flagging
  a row to moving a value silently.
- Layouts that may still need a fix in the review, or an Excel or Word
  copy instead:
  - rotated pages;
  - columns whose values overlap the neighbouring heading on every row;
  - cells wrapped over several lines that include numbers.
- While a PDF is read the API may grow by up to 256 MB, and a refused
  hostile file costs that much briefly. The watchdog measures the whole
  process, so on a very busy server a large legitimate PDF could be
  refused as "too complex"; trying again later works.
- OCR of scanned PDFs is out of scope (open question P39).
