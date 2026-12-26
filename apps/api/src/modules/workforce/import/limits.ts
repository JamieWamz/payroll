/**
 * Hard limits for employee spreadsheet imports. Every limit is enforced before
 * or while untrusted bytes are expanded, and each has boundary tests.
 */
export const importLimits = Object.freeze({
  uploadBytes: 5 * 1024 * 1024,
  zipEntries: 500,
  entryInflatedBytes: 20 * 1024 * 1024,
  totalInflatedBytes: 40 * 1024 * 1024,
  compressionRatio: 100,
  inflateChunkBytes: 4096,
  sheets: 30,
  /** Room for title, heading, blank and totals rows around 300 employees. */
  storedRowsPerSheet: 350,
  headerSearchRows: 20,
  columns: 100,
  cellCharacters: 1000,
  sharedStrings: 200_000,
  mergedRanges: 2000,
  /** Measured end to end in employee-import-fixtures.integration.test.ts. */
  employeesPerImport: 300,
  workerTimeoutMs: 5000,
  /**
   * Loading the reader's own code, before any of the file is sent. Measured
   * from source on 26 December 2026: 0.3 s normally, 9.3 s with 15% of one
   * core. A file can't slow this down, so the limit is generous.
   */
  workerStartupTimeoutMs: 30_000,
  workerOldGenerationMb: 128,
  workerYoungGenerationMb: 16,
  workerStackMb: 4,
  /**
   * PDF.js needs more room and time than the XML readers. Measured on
   * 8 December 2026: a 30-page, 300-employee PDF ran out of memory at 64,
   * 96 and 128 MB and read in about 6 s at 256 MB (ADR 0022). One PDF at a
   * time keeps the worst case at 256 MB.
   */
  pdfWorkerOldGenerationMb: 256,
  pdfWorkerTimeoutMs: 15_000,
  concurrentPdfParses: 1,
  /** Flate data a PDF may inflate to, checked before PDF.js runs. */
  pdfInflatedBytes: 40 * 1024 * 1024,
  /**
   * PDF.js keeps decoded data outside the V8 heap, which the worker limit
   * does not cover. While a PDF is read, the API process may grow by at
   * most this much before the worker is stopped. Measured: a 30-page,
   * 300-employee PDF grows it by 86 MB on the first read (ADR 0022).
   */
  pdfProcessGrowthMb: 256,
  pdfMemoryCheckMs: 20,
  concurrentParses: 2,
  fileNameCharacters: 160,
  fixes: 2000,
  fixCharacters: 200,
  decisions: 300,
  draftTtlMinutes: 120,
  /**
   * Undo runs as one statement (app.revert_employee_import). A 300-employee
   * undo measured up to 3.5 s on a loaded machine, too close to the default
   * 5 s statement timeout, so the undo transaction alone allows 30 s.
   */
  undoStatementTimeoutMs: 30_000,
  columnMemoryEntries: 300,
  /** Monthly allowance and deduction columns in one import (ADR 0038). */
  payItemColumns: 20,
  /** Word documents (ADR 0022): tables read, like sheets. */
  docxTables: 30,
  /** PDF (ADR 0022): pages and positioned text pieces read. */
  pdfPages: 30,
  pdfTextItems: 60_000,
});

export type ImportFileErrorCode =
  | 'NOT_XLSX'
  | 'LEGACY_OR_ENCRYPTED'
  | 'MACRO_ENABLED'
  | 'ZIP_INVALID'
  | 'ZIP_ENCRYPTED'
  | 'ZIP_TOO_MANY_ENTRIES'
  | 'ZIP_TOO_LARGE'
  | 'ZIP_RATIO'
  | 'XML_INVALID'
  | 'XML_DOCTYPE'
  | 'TOO_MANY_SHEETS'
  | 'NO_SHEETS'
  | 'TOO_MANY_SHARED_STRINGS'
  | 'TOO_COMPLEX'
  | 'TIMEOUT'
  | 'BUSY'
  | 'CSV_INVALID'
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'NOT_DOCX'
  | 'DOCX_LEGACY_OR_ENCRYPTED'
  | 'DOCX_MACRO_ENABLED'
  | 'NO_TABLES'
  | 'TOO_MANY_TABLES'
  | 'NOT_PDF'
  | 'PDF_INVALID'
  | 'PDF_ENCRYPTED'
  | 'PDF_NO_TEXT'
  | 'PDF_NO_TABLE'
  | 'PDF_TOO_MANY_PAGES';

/** Carries only a code: messages never include file contents. */
export class ImportFileError extends Error {
  constructor(readonly code: ImportFileErrorCode) {
    super(code);
    this.name = 'ImportFileError';
  }
}

const saveAsDocxLower =
  'in Word choose File → Save As → Word Document (.docx) and upload that file.';
const saveAsDocx = `In Word choose File → Save As → Word Document (.docx), then upload that file.`;
const saveAsXlsx =
  'In Excel choose File → Save As → Excel Workbook (.xlsx), then upload that file.';

export const importFileErrorMessages: Readonly<
  Record<ImportFileErrorCode, string>
> = Object.freeze({
  NOT_XLSX: `This file isn't an Excel workbook or CSV file. ${saveAsXlsx}`,
  LEGACY_OR_ENCRYPTED:
    'This looks like an old .xls file or a password-protected workbook. Remove any password, then in Excel choose File → Save As → Excel Workbook (.xlsx) and upload that file.',
  MACRO_ENABLED: `Workbooks with macros (.xlsm) aren't accepted. ${saveAsXlsx}`,
  ZIP_INVALID: `This workbook is damaged or uses an unsupported format. ${saveAsXlsx}`,
  ZIP_ENCRYPTED: `This workbook is password-protected. Remove the password, then upload it again.`,
  ZIP_TOO_MANY_ENTRIES:
    'This workbook contains too many parts (images, charts or sheets). Copy the employee sheet into a new workbook and upload that.',
  ZIP_TOO_LARGE:
    'This workbook expands to more data than we can safely read. Copy the employee sheet into a new workbook and upload that.',
  ZIP_RATIO:
    'This workbook contains unusually repetitive data, often thousands of empty formatted rows. Delete unused rows and columns, save, and upload again.',
  XML_INVALID: `We couldn't read this workbook. ${saveAsXlsx}`,
  XML_DOCTYPE: `This workbook contains content we don't accept. ${saveAsXlsx}`,
  TOO_MANY_SHEETS: `This workbook has more than ${importLimits.sheets} sheets. Copy the employee sheet into a new workbook and upload that.`,
  NO_SHEETS: 'This workbook has no worksheets with data.',
  TOO_MANY_SHARED_STRINGS:
    'This workbook contains too much text to read safely. Copy the employee sheet into a new workbook and upload that.',
  TOO_COMPLEX:
    'This workbook is too complex to read safely. Copy the employee sheet into a new workbook and upload that.',
  TIMEOUT:
    'Reading this workbook took too long. Copy the employee sheet into a new workbook and upload that.',
  BUSY: 'The server is busy right now, so your file was not read. Try again in a moment.',
  CSV_INVALID:
    "We couldn't read this CSV file. Check that quoted values are closed, or upload the Excel workbook instead.",
  EMPTY_FILE: 'This file is empty.',
  FILE_TOO_LARGE: `Choose a file smaller than ${importLimits.uploadBytes / 1024 / 1024} MB.`,
  NOT_DOCX: `This file isn't a Word document (.docx). ${saveAsDocx}`,
  DOCX_LEGACY_OR_ENCRYPTED: `This looks like an old .doc file or a password-protected document. Remove any password, then ${saveAsDocxLower}`,
  DOCX_MACRO_ENABLED: `Documents with macros (.docm) aren't accepted. ${saveAsDocx}`,
  NO_TABLES:
    'This Word document has no tables. Put the employee list in a table, or upload the Excel template instead.',
  TOO_MANY_TABLES: `This Word document has more than ${importLimits.docxTables} tables. Copy the employee table into a new document and upload that.`,
  NOT_PDF: "This file isn't a PDF.",
  PDF_INVALID:
    "We couldn't read this PDF. Save it again from the program that made it, or upload an Excel or Word version.",
  PDF_ENCRYPTED:
    'This PDF is password-protected. Save a copy without the password and upload that.',
  PDF_NO_TEXT:
    'This PDF is a scanned image, so there is no text to read. Export the list from your payroll system as Excel or as a PDF with text, or type it into the template.',
  PDF_NO_TABLE:
    "We couldn't find a table with column headings in this PDF. Check it has headings such as Name, Employee number and Salary, or upload an Excel or Word version.",
  PDF_TOO_MANY_PAGES: `This PDF has more than ${importLimits.pdfPages} pages. Upload only the pages with the employee list.`,
});

/** Messages for the shared package errors, worded for a Word document. */
const docxMessages: Partial<Record<ImportFileErrorCode, string>> = {
  ZIP_INVALID: `This document is damaged or uses an unsupported format. ${saveAsDocx}`,
  ZIP_ENCRYPTED:
    'This document is password-protected. Remove the password, then upload it again.',
  ZIP_TOO_MANY_ENTRIES:
    'This document contains too many parts (images or embedded files). Copy the employee table into a new document and upload that.',
  ZIP_TOO_LARGE:
    'This document expands to more data than we can safely read. Copy the employee table into a new document and upload that.',
  ZIP_RATIO:
    'This document contains unusually repetitive data. Copy the employee table into a new document and upload that.',
  XML_INVALID: `We couldn't read this document. ${saveAsDocx}`,
  XML_DOCTYPE: `This document contains content we don't accept. ${saveAsDocx}`,
  TOO_COMPLEX:
    'This document is too complex to read safely. Copy the employee table into a new document and upload that.',
  TIMEOUT:
    'Reading this document took too long. Copy the employee table into a new document and upload that.',
};

const pdfMessages: Partial<Record<ImportFileErrorCode, string>> = {
  TOO_COMPLEX:
    'This PDF is too complex to read safely. Upload only the pages with the employee list, or an Excel or Word version.',
  TIMEOUT:
    'Reading this PDF took too long. Upload only the pages with the employee list, or an Excel or Word version.',
  XML_INVALID: importFileErrorMessages.PDF_INVALID,
};

/** The message for an import error, worded for the kind of file uploaded. */
export function importFileErrorMessage(
  code: ImportFileErrorCode,
  kind?: 'xlsx' | 'csv' | 'docx' | 'pdf',
): string {
  const specific =
    kind === 'docx'
      ? docxMessages[code]
      : kind === 'pdf'
        ? pdfMessages[code]
        : undefined;
  return specific ?? importFileErrorMessages[code];
}
