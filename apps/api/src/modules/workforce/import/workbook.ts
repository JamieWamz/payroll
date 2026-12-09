import { ApiError } from '../../../routes/api-error.js';
import { parseCsv } from '../../../shared/csv.js';
import { ImportFileError, importLimits } from './limits.js';

/**
 * One spreadsheet cell, kept compact because grids are stored in a draft.
 * `k` is absent for text. `n` = number (v is the 15-significant-digit text
 * Excel displays), `d` = number with a date format (v is the serial),
 * `b` = boolean, `e` = error such as #REF!, `f` = formula without a cached
 * value, `l` = text longer than the cell limit (v is truncated).
 * `z` is the zero-padded width from a number format such as 0000000000.
 */
export interface SheetCell {
  readonly v: string;
  readonly k?: 'n' | 'd' | 'b' | 'e' | 'f' | 'l';
  readonly z?: number;
}

export interface MergeRange {
  readonly r1: number;
  readonly c1: number;
  readonly r2: number;
  readonly c2: number;
}

export interface ParsedSheet {
  readonly name: string;
  readonly hidden: boolean;
  /** Zero-based rows; index is the sheet row number minus one. */
  readonly rows: (SheetCell | null)[][];
  readonly truncatedRows: boolean;
  readonly truncatedColumns: boolean;
  readonly merges: MergeRange[];
}

/** Every file type the import wizard reads (ADR 0015, ADR 0022). */
export type ImportFileKind = 'xlsx' | 'csv' | 'docx' | 'pdf';

export interface ParsedWorkbook {
  readonly kind: ImportFileKind;
  readonly date1904: boolean;
  readonly sheets: ParsedSheet[];
}

/** Converts an Excel <v> number to the decimal text Excel displays. */
export function excelNumberText(raw: string): string | undefined {
  if (!/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(raw.trim()))
    return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) return undefined;
  if (value === 0) return '0';
  return plainDecimal(value.toPrecision(15));
}

/** Expands exponent notation and strips insignificant zeros, without floats. */
export function plainDecimal(text: string): string {
  const [mantissaText = '0', exponentText = '0'] = text
    .toLowerCase()
    .split('e');
  const negative = mantissaText.startsWith('-');
  const mantissa = negative ? mantissaText.slice(1) : mantissaText;
  const [whole = '', fraction = ''] = mantissa.split('.');
  let digits = whole + fraction;
  let point = whole.length + Number(exponentText);
  if (point <= 0) {
    digits = '0'.repeat(1 - point) + digits;
    point = 1;
  }
  if (point > digits.length) digits += '0'.repeat(point - digits.length);
  const integer = digits.slice(0, point).replace(/^0+(?=\d)/, '');
  const decimals = digits.slice(point).replace(/0+$/, '');
  const result = integer + (decimals ? `.${decimals}` : '');
  return negative && result !== '0' ? `-${result}` : result;
}

export function columnLetter(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

function decodeCsvBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Excel's "CSV" on Windows saves in the system code page.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function readCsvWorkbook(bytes: Uint8Array): ParsedWorkbook {
  if (bytes.length === 0) throw new ImportFileError('EMPTY_FILE');
  let table: string[][];
  try {
    table = parseCsv(
      decodeCsvBytes(bytes),
      importLimits.storedRowsPerSheet,
      `This file has more than ${importLimits.storedRowsPerSheet} rows. One import can hold at most ${importLimits.employeesPerImport} employees: split it into smaller files.`,
    );
  } catch (error) {
    if (error instanceof ApiError && error.message.includes('more than'))
      throw error;
    throw new ImportFileError('CSV_INVALID');
  }
  let truncatedColumns = false;
  const rows = table.map((cells) => {
    if (cells.length > importLimits.columns) {
      truncatedColumns ||= cells.slice(importLimits.columns).some(Boolean);
    }
    return cells
      .slice(0, importLimits.columns)
      .map((value): SheetCell | null =>
        value === ''
          ? null
          : value.length > importLimits.cellCharacters
            ? { v: value.slice(0, importLimits.cellCharacters), k: 'l' }
            : { v: value },
      );
  });
  if (!rows.length) throw new ImportFileError('EMPTY_FILE');
  return {
    kind: 'csv',
    date1904: false,
    sheets: [
      {
        name: 'CSV',
        hidden: false,
        rows,
        truncatedRows: false,
        truncatedColumns,
        merges: [],
      },
    ],
  };
}
