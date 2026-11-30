import { DomainError } from '../../../shared/domain/domain-error.js';
import { parseLocalDate } from '../../../shared/domain/local-date.js';
import { normalizeEmployeeNumber } from '../domain/index.js';
import type { SheetCell } from './workbook.js';

export type ChangeRule =
  | 'spaces'
  | 'money-format'
  | 'excel-date'
  | 'date-format'
  | 'two-digit-year'
  | 'leading-zeros'
  | 'identifier-separators'
  | 'name-split'
  | 'uppercase'
  | 'blank-as-zero'
  | 'total-row'
  | 'generated-number'
  | 'nrc-as-number';

export interface CellChange {
  readonly from: string;
  readonly to: string;
  readonly rule: ChangeRule;
}

export interface CellIssue {
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

export interface Cleaned {
  readonly value?: string;
  readonly changes: CellChange[];
  readonly issues: CellIssue[];
  /** True when Excel stored an identifier as a number (leading zeros at risk). */
  readonly numericIdentifier?: boolean;
}

const ok = (
  value: string | undefined,
  changes: CellChange[] = [],
): Cleaned => ({
  ...(value === undefined || value === '' ? {} : { value }),
  changes,
  issues: [],
});
const error = (message: string, changes: CellChange[] = []): Cleaned => ({
  changes,
  issues: [{ severity: 'error', message }],
});

function cellProblem(cell: SheetCell): Cleaned | undefined {
  if (cell.k === 'e')
    return error(
      `The cell shows ${cell.v}. Fix it in Excel, or type the value here.`,
    );
  if (cell.k === 'f')
    return error(
      'This cell has a formula with no saved result. Open the file in Excel, save it, and upload again, or type the value here.',
    );
  if (cell.k === 'l')
    return error('This cell is longer than 1,000 characters.');
  return undefined;
}

/** Trims, collapses spaces and removes invisible characters. */
export function cleanText(cell: SheetCell | null | undefined): Cleaned {
  if (!cell) return ok(undefined);
  const problem = cellProblem(cell);
  if (problem) return problem;
  const cleaned = cell.v
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return ok(undefined);
  return ok(
    cleaned,
    cleaned !== cell.v ? [{ from: cell.v, to: cleaned, rule: 'spaces' }] : [],
  );
}

/** Formats a canonical decimal string as "K 12,500.00" for display. */
export function displayZmw(decimal: string): string {
  const [whole = '0', fraction = '00'] = decimal.split('.');
  return `K ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0')}`;
}

function canonicalAmount(whole: string, fraction: string) {
  return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(2, '0')}`;
}

/**
 * Reads "K 12,500.00", "ZMW 12 500", "12,500" or a numeric cell as a decimal
 * string with two places. Negative, ambiguous or over-precise amounts are
 * issues, never rounded or guessed.
 */
export function cleanMoney(
  cell: SheetCell | null | undefined,
  options: { allowZero: boolean },
): Cleaned {
  if (!cell) return ok(undefined);
  const problem = cellProblem(cell);
  if (problem) return problem;
  const original = cell.v.trim();
  let text = original
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .trim();
  if (!text) return ok(undefined);
  if (cell.k === 'd') return error('This looks like a date, not an amount.');
  // "12,500/-" is a common way of writing a whole amount, not a negative one.
  text = text.replace(/(\d)\s*\/-$/, '$1');
  if (/^\(.*\)$/.test(text) || /^-|-$/.test(text.replace(/\s/g, '')))
    return error("Amounts can't be negative here.");
  text = text
    .replace(/^(?:zmw|zk|k|kwacha)\.?\s*/i, '')
    .replace(/\s*(?:zmw|k|kwacha)$/i, '')
    .trim();
  if (/^\d{1,3}(?: \d{3})+(?:\.\d+)?$/.test(text))
    text = text.replace(/ /g, '');
  if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(text))
    return error(
      'This amount uses a dot for thousands and a comma for decimals. Type it like 12500.00.',
    );
  if (text.includes(',')) {
    if (!/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text))
      return error('Check the commas in this amount. Type it like 12500.00.');
    text = text.replace(/,/g, '');
  }
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return error("This isn't an amount. Type it like 12500.00.");
  const [, whole = '0', fraction = ''] = match;
  if (fraction.length > 2)
    return error(
      'This amount has more than 2 decimal places. Round it in Excel or type the exact amount.',
    );
  if (whole.replace(/^0+/, '').length > 13)
    return error('This amount is too large.');
  const value = canonicalAmount(whole, fraction);
  if (!options.allowZero && /^0\.00$/.test(value))
    return error('The amount must be more than zero.');
  // Plain numbers and amounts already written as "K 12,500.00" are not changes.
  const changes: CellChange[] =
    cell.k !== 'n' &&
    !/^\d+(?:\.\d{1,2})?$/.test(original) &&
    original !== displayZmw(value)
      ? [{ from: original, to: displayZmw(value), rule: 'money-format' }]
      : [];
  return ok(value, changes);
}

const months: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export type DateOrder = 'dmy' | 'mdy';

export interface DateOptions {
  readonly order: DateOrder;
  readonly date1904: boolean;
  /** ISO date used for two-digit years and future-date warnings. */
  readonly today: string;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Converts an Excel serial day number to an ISO date. */
export function excelSerialToIso(
  serial: number,
  date1904: boolean,
): string | undefined {
  const day = Math.floor(serial);
  if (!Number.isFinite(serial) || day < 1 || day > 2_958_465) return undefined;
  if (!date1904 && day === 60) return undefined; // Excel's fictional 29 Feb 1900
  const base = date1904
    ? Date.UTC(1904, 0, 1)
    : day < 60
      ? Date.UTC(1899, 11, 31)
      : Date.UTC(1899, 11, 30);
  return new Date(base + day * 86_400_000).toISOString().slice(0, 10);
}

function expandYear(
  text: string,
  today: string,
  changes: CellChange[],
  original: string,
) {
  if (text.length === 4) return Number(text);
  const short = Number(text);
  const pivot = Number(today.slice(2, 4));
  const year = (short <= pivot ? 2000 : 1900) + short;
  changes.push({ from: original, to: String(year), rule: 'two-digit-year' });
  return year;
}

function validIso(
  year: number,
  month: number,
  day: number,
): string | undefined {
  const iso = `${year}-${pad2(month)}-${pad2(day)}`;
  try {
    return parseLocalDate(iso);
  } catch (caught) {
    if (caught instanceof DomainError) return undefined;
    throw caught;
  }
}

/** Day/month/year order evidence for one date column. */
export function detectDateOrder(
  cells: readonly (SheetCell | null | undefined)[],
): {
  dayFirstEvidence: boolean;
  monthFirstEvidence: boolean;
} {
  let dayFirstEvidence = false;
  let monthFirstEvidence = false;
  for (const cell of cells) {
    if (!cell || cell.k) continue;
    const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(
      cell.v.trim(),
    );
    if (!match) continue;
    if (Number(match[1]) > 12) dayFirstEvidence = true;
    if (Number(match[2]) > 12) monthFirstEvidence = true;
  }
  return { dayFirstEvidence, monthFirstEvidence };
}

export function cleanDate(
  cell: SheetCell | null | undefined,
  options: DateOptions,
): Cleaned {
  if (!cell) return ok(undefined);
  const problem = cellProblem(cell);
  if (problem) return problem;
  const unreadable = error(
    "We couldn't read this date. Use a format like 01/03/2024, 1 Mar 2024 or 2024-03-01.",
  );
  const invalid = error("This isn't a real calendar date.");
  let iso: string | undefined;
  const changes: CellChange[] = [];

  if (cell.k === 'd' || cell.k === 'n') {
    iso = excelSerialToIso(Number(cell.v), options.date1904);
    if (!iso) return invalid;
    // A date-formatted cell already showed this date in Excel; a plain number did not.
    if (cell.k === 'n')
      changes.push({ from: cell.v, to: iso, rule: 'excel-date' });
  } else {
    const original = cleanText(cell).value ?? '';
    if (!original) return ok(undefined);
    const text = original
      .replace(/(\d)(?:st|nd|rd|th)\b/gi, '$1')
      .replace(/,/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    let match: RegExpExecArray | null;
    if (
      (match =
        /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]00:00(?::00)?)?$/.exec(
          text,
        ))
    ) {
      iso = validIso(Number(match[1]), Number(match[2]), Number(match[3]));
    } else if (
      (match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text))
    ) {
      const first = Number(match[1]);
      const second = Number(match[2]);
      const year = expandYear(match[3]!, options.today, changes, original);
      iso =
        options.order === 'dmy'
          ? validIso(year, second, first)
          : validIso(year, first, second);
    } else if (
      (match = /^(\d{1,2})[\s-]([A-Za-z]{3,9})\.?[\s-](\d{2}|\d{4})$/.exec(
        text,
      ))
    ) {
      const month = months[match[2]!.toLowerCase()];
      if (!month) return unreadable;
      iso = validIso(
        expandYear(match[3]!, options.today, changes, original),
        month,
        Number(match[1]),
      );
    } else if (
      (match = /^([A-Za-z]{3,9})\.? (\d{1,2}) (\d{2}|\d{4})$/.exec(text))
    ) {
      const month = months[match[1]!.toLowerCase()];
      if (!month) return unreadable;
      iso = validIso(
        expandYear(match[3]!, options.today, changes, original),
        month,
        Number(match[2]),
      );
    } else return unreadable;
    if (!iso) return invalid;
    if (iso !== original)
      changes.push({ from: original, to: iso, rule: 'date-format' });
  }
  const result = ok(iso, changes);
  if (iso > options.today)
    return {
      ...result,
      issues: [{ severity: 'warning', message: 'This date is in the future.' }],
    };
  return result;
}

export type IdentifierField =
  | 'tpin'
  | 'nrc'
  | 'napsaNumber'
  | 'nhimaNumber'
  | 'accountNumber'
  | 'branchCode'
  | 'bankCode';

/**
 * Keeps identifiers exactly as text. Numbers Excel padded with a 000000
 * format get their zeros back (listed); numbers that lost precision are issues.
 */
export function cleanIdentifier(
  cell: SheetCell | null | undefined,
  field: IdentifierField,
): Cleaned {
  if (!cell) return ok(undefined);
  const problem = cellProblem(cell);
  if (problem) return problem;
  const changes: CellChange[] = [];
  let value: string;
  let numericIdentifier = false;
  if (cell.k === 'n' || cell.k === 'd') {
    numericIdentifier = true;
    if (!/^\d+$/.test(cell.v) || cell.v.length > 15)
      return error(
        'Excel stored this as a number and changed it. In Excel, format the column as Text, type the number again, and upload.',
      );
    value = cell.v;
    if (cell.z && value.length < cell.z) {
      const padded = value.padStart(cell.z, '0');
      changes.push({ from: value, to: padded, rule: 'leading-zeros' });
      value = padded;
    }
  } else {
    const text = cleanText(cell);
    if (!text.value) return text;
    changes.push(...text.changes);
    value = text.value;
  }

  if (field === 'tpin') {
    const digits = value.replace(/[\s-]/g, '');
    if (digits !== value) {
      changes.push({ from: value, to: digits, rule: 'identifier-separators' });
      value = digits;
    }
    if (!/^\d{10}$/.test(value))
      return error(
        numericIdentifier && /^\d{9}$/.test(value)
          ? 'TPIN must have 10 digits. Excel may have removed a leading zero.'
          : 'TPIN must have 10 digits.',
        changes,
      );
  } else if (field === 'nrc') {
    let compact = value.replace(/\s*\/\s*/g, '/');
    // NRCs are always 6/2/1 digits, so the slashes can be restored exactly.
    const parts = /^(\d{6})[\s.-]?(\d{2})[\s.-]?(\d)$/.exec(compact);
    if (parts) compact = `${parts[1]}/${parts[2]}/${parts[3]}`;
    if (compact !== value) {
      changes.push({ from: value, to: compact, rule: 'identifier-separators' });
      value = compact;
    }
    if (!/^\d{6}\/\d{2}\/\d$/.test(value))
      return {
        value,
        changes,
        issues: [
          {
            severity: 'warning',
            message: "This doesn't look like an NRC number (123456/78/9).",
          },
        ],
        numericIdentifier,
      };
  }
  if (value.length > 160) return error('This value is too long.', changes);
  return { value, changes, issues: [], numericIdentifier };
}

export function cleanEmployeeNumber(
  cell: SheetCell | null | undefined,
): Cleaned {
  if (!cell) return ok(undefined);
  const problem = cellProblem(cell);
  if (problem) return problem;
  const changes: CellChange[] = [];
  let text: string;
  if (cell.k === 'n' || cell.k === 'd') {
    if (!/^\d+$/.test(cell.v))
      return error(
        'Employee numbers must be whole numbers or codes like EMP-001.',
      );
    text = cell.z ? cell.v.padStart(cell.z, '0') : cell.v;
    if (text !== cell.v)
      changes.push({ from: cell.v, to: text, rule: 'leading-zeros' });
  } else {
    const cleaned = cleanText(cell);
    if (!cleaned.value) return cleaned;
    changes.push(...cleaned.changes);
    text = cleaned.value;
  }
  return normalizeNumber(text, changes);
}

export function normalizeNumber(
  text: string,
  changes: CellChange[] = [],
): Cleaned {
  try {
    const normalized = normalizeEmployeeNumber(text);
    if (normalized !== text)
      changes.push({ from: text, to: normalized, rule: 'uppercase' });
    return ok(normalized, changes);
  } catch (caught) {
    if (!(caught instanceof DomainError)) throw caught;
    return error(
      'Employee numbers can use letters and numbers, with single . / or - between them (up to 64 characters).',
      changes,
    );
  }
}

export type NameOrder = 'auto' | 'surname-first' | 'surname-last';

const allCaps = (token: string) =>
  /\p{Lu}/u.test(token) && !/\p{Ll}/u.test(token) && [...token].length >= 2;

/** Splits "BANDA, John", "John Mulenga BANDA" or "John Banda". */
export function splitFullName(
  cell: SheetCell | null | undefined,
  order: NameOrder,
): {
  givenName?: string;
  familyName?: string;
  changes: CellChange[];
  issues: CellIssue[];
} {
  const text = cleanText(cell);
  if (!text.value) return { changes: text.changes, issues: text.issues };
  const full = text.value;
  let given: string;
  let family: string;
  if (full.includes(',')) {
    const [before = '', ...after] = full.split(',');
    family = before.trim();
    given = after.join(' ').replace(/\s+/g, ' ').trim();
  } else {
    const tokens = full.split(' ');
    if (tokens.length < 2)
      return {
        changes: text.changes,
        issues: [
          {
            severity: 'error',
            message: 'We found only one name. Add the first name and surname.',
          },
        ],
      };
    const capsTokens = tokens.filter(allCaps);
    let familyIndex = tokens.length - 1;
    if (order === 'surname-first') familyIndex = 0;
    else if (order === 'auto' && capsTokens.length === 1)
      familyIndex = tokens.indexOf(capsTokens[0]!);
    family = tokens[familyIndex]!;
    given = tokens.filter((_, index) => index !== familyIndex).join(' ');
  }
  if (!given || !family)
    return {
      changes: text.changes,
      issues: [
        {
          severity: 'error',
          message: 'We found only one name. Add the first name and surname.',
        },
      ],
    };
  return {
    givenName: given,
    familyName: family,
    changes: [
      ...text.changes,
      {
        from: full,
        to: `First name(s): ${given} · Surname: ${family}`,
        rule: 'name-split',
      },
    ],
    issues: [],
  };
}
