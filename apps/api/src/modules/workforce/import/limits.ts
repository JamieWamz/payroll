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
  workerStartupTimeoutMs: 10_000,
  workerOldGenerationMb: 128,
  workerYoungGenerationMb: 16,
  workerStackMb: 4,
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
  | 'FILE_TOO_LARGE';

/** Carries only a code: messages never include file contents. */
export class ImportFileError extends Error {
  constructor(readonly code: ImportFileErrorCode) {
    super(code);
    this.name = 'ImportFileError';
  }
}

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
  BUSY: 'We are reading other files right now. Try again in a moment.',
  CSV_INVALID:
    "We couldn't read this CSV file. Check that quoted values are closed, or upload the Excel workbook instead.",
  EMPTY_FILE: 'This file is empty.',
  FILE_TOO_LARGE: `Choose a file smaller than ${importLimits.uploadBytes / 1024 / 1024} MB.`,
});
