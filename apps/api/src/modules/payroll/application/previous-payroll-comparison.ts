/**
 * Previous-payroll comparison (ADR 0023). A customer uploads the payroll their
 * old system produced for a month; each person is matched to the same
 * month's ZamPayroll run and every amount is compared exactly, in ngwee.
 *
 * Pure: no database, clock or HTTP. Amounts are never rounded or guessed: a
 * cell that is not an exact amount with at most two decimals is reported as
 * unreadable, not compared.
 */
import {
  cleanEmployeeNumber,
  cleanMoney,
  cleanText,
} from '../../workforce/import/cleaning.js';
import {
  editDistance,
  normalizeHeader,
} from '../../workforce/import/column-matching.js';
import type {
  ParsedSheet,
  SheetCell,
} from '../../workforce/import/workbook.js';

export const comparisonAmountFields = [
  'basicSalary',
  'grossPay',
  'paye',
  'napsa',
  'nhima',
  'netPay',
] as const;
export type ComparisonAmountField = (typeof comparisonAmountFields)[number];
export const comparisonFields = [
  'employeeNumber',
  'name',
  ...comparisonAmountFields,
] as const;
export type ComparisonField = (typeof comparisonFields)[number];

export const comparisonFieldLabels: Readonly<Record<ComparisonField, string>> =
  {
    employeeNumber: 'Employee number',
    name: 'Name',
    basicSalary: 'Basic salary',
    grossPay: 'Gross pay',
    paye: 'PAYE',
    napsa: 'NAPSA (employee)',
    nhima: 'NHIMA (employee)',
    netPay: 'Net pay',
  };

const headings: Readonly<Record<ComparisonField, readonly string[]>> = {
  employeeNumber: [
    'employee no',
    'emp no',
    'man no',
    'staff no',
    'payroll no',
    'employee id',
    'emp id',
    'staff id',
    'employee code',
    'emp code',
    'staff code',
    'personnel no',
    'pf no',
    'payroll id',
  ],
  name: [
    'name',
    'names',
    'full name',
    'full names',
    'names in full',
    'employee name',
    'employee names',
    'employee',
    'staff name',
  ],
  basicSalary: [
    'basic',
    'basic pay',
    'basic salary',
    'basic k',
    'salary',
    'monthly salary',
    'basic wage',
  ],
  grossPay: [
    'gross',
    'gross pay',
    'gross salary',
    'gross earnings',
    'total earnings',
    'gross emoluments',
    'total gross',
    'gross k',
  ],
  paye: ['paye', 'tax', 'paye tax', 'income tax', 'paye k', 'p a y e'],
  napsa: [
    'napsa',
    'napsa employee',
    'napsa ee',
    'napsa 5',
    'napsa contribution',
    'employee napsa',
    'napsa k',
  ],
  nhima: [
    'nhima',
    'nhima employee',
    'nhima ee',
    'nhima 1',
    'nhis',
    'employee nhima',
    'nhima k',
  ],
  netPay: [
    'net',
    'net pay',
    'net salary',
    'take home',
    'take home pay',
    'net amount',
    'amount payable',
    'net k',
  ],
};

/** Headings that name an employer's share, never the employee's deduction. */
const employerShare = /\b(?:employer|er|company)\b/;

function headingScore(header: string, field: ComparisonField): number {
  const normalized = normalizeHeader(header);
  if (!normalized) return 0;
  if (
    (field === 'napsa' || field === 'nhima') &&
    employerShare.test(normalized)
  )
    return 0;
  let best = 0;
  for (const candidate of headings[field]) {
    if (normalized === candidate) return 1;
    if (
      candidate.length >= 5 &&
      Math.abs(candidate.length - normalized.length) <= 1 &&
      editDistance(candidate, normalized) <= 1
    )
      best = Math.max(best, 0.8);
  }
  return best;
}

export type ComparisonColumns = Partial<Record<ComparisonField, number>>;

/**
 * One column per field and one field per column, exact headings first.
 * Unmatched fields are left out; the person reviewing picks them.
 */
export function suggestComparisonColumns(
  headers: readonly string[],
): ComparisonColumns {
  const candidates: {
    field: ComparisonField;
    column: number;
    score: number;
  }[] = [];
  headers.forEach((header, column) => {
    for (const field of comparisonFields) {
      const score = headingScore(header, field);
      if (score > 0) candidates.push({ field, column, score });
    }
  });
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.column - b.column ||
      comparisonFields.indexOf(a.field) - comparisonFields.indexOf(b.field),
  );
  const columns: ComparisonColumns = {};
  const used = new Set<number>();
  for (const c of candidates) {
    if (columns[c.field] !== undefined || used.has(c.column)) continue;
    columns[c.field] = c.column;
    used.add(c.column);
  }
  return columns;
}

const cellText = (cell: SheetCell | null | undefined) => cell?.v.trim() ?? '';

/** The row among the first 30 whose headings name the most fields. */
export function detectComparisonHeaderRow(sheet: ParsedSheet): {
  row: number;
  fields: number;
} {
  let best = { row: 0, fields: -1 };
  const limit = Math.min(30, sheet.rows.length);
  for (let row = 0; row < limit; row++) {
    const headers = (sheet.rows[row] ?? []).map(cellText);
    const fields = Object.keys(suggestComparisonColumns(headers)).length;
    if (fields > best.fields) best = { row, fields };
  }
  return best;
}

export function headersOf(sheet: ParsedSheet, headerRow: number): string[] {
  return (sheet.rows[headerRow] ?? []).map(cellText);
}

/** Exact ngwee from an amount cell; negatives allowed (refunds). */
export function readAmount(cell: SheetCell | null | undefined): {
  minor?: bigint;
  problem?: string;
} {
  const raw = cellText(cell);
  if (raw === '' || raw === '-' || raw === '–') return {};
  let negative = false;
  let text = raw;
  const bracketed = /^\((.*)\)$/.exec(text);
  if (bracketed) {
    negative = true;
    text = bracketed[1]!.trim();
  } else if (/^[-−]/.test(text)) {
    negative = true;
    text = text.replace(/^[-−]\s*/, '');
  }
  const cleaned = cleanMoney(cell ? { ...cell, v: text } : undefined, {
    allowZero: true,
  });
  const issue = cleaned.issues[0];
  if (issue) return { problem: issue.message };
  if (cleaned.value === undefined) return {};
  const [whole = '0', fraction = '00'] = cleaned.value.split('.');
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return { minor: negative ? -minor : minor };
}

export interface PreviousPayrollRow {
  /** Row number as the spreadsheet shows it (1-based). */
  readonly rowNumber: number;
  readonly employeeNumber?: string;
  readonly name?: string;
  readonly amounts: Partial<Record<ComparisonAmountField, bigint>>;
  readonly problems: readonly string[];
}

/** Reads every non-blank row below the heading row. */
export function readPreviousPayrollRows(
  sheet: ParsedSheet,
  headerRow: number,
  columns: ComparisonColumns,
): PreviousPayrollRow[] {
  const rows: PreviousPayrollRow[] = [];
  for (let index = headerRow + 1; index < sheet.rows.length; index++) {
    const cells = sheet.rows[index] ?? [];
    const at = (field: ComparisonField) => {
      const column = columns[field];
      return column === undefined ? undefined : cells[column];
    };
    if (cells.every((c) => cellText(c) === '')) continue;
    const problems: string[] = [];
    const number = cleanEmployeeNumber(at('employeeNumber') ?? null);
    if (number.issues[0])
      problems.push(`Employee number: ${number.issues[0].message}`);
    const name = cleanText(at('name') ?? null);
    const amounts: Partial<Record<ComparisonAmountField, bigint>> = {};
    for (const field of comparisonAmountFields) {
      if (columns[field] === undefined) continue;
      const amount = readAmount(at(field));
      if (amount.problem)
        problems.push(`${comparisonFieldLabels[field]}: ${amount.problem}`);
      else if (amount.minor !== undefined) amounts[field] = amount.minor;
    }
    // Totals and footer lines carry amounts but no person.
    if (!number.value && !name.value) continue;
    if (!number.value && /^(?:grand |sub ?)?totals?\b/i.test(name.value ?? ''))
      continue;
    rows.push({
      rowNumber: index + 1,
      ...(number.value ? { employeeNumber: number.value } : {}),
      ...(name.value ? { name: name.value } : {}),
      amounts,
      problems,
    });
  }
  return rows;
}

export interface RunPerson {
  readonly employeeId: string;
  readonly employeeNumber: string;
  readonly name: string;
  readonly amounts: Partial<Record<ComparisonAmountField, bigint>>;
}

export type ComparisonStatus =
  'same' | 'different' | 'only-in-file' | 'only-in-zampayroll' | 'unreadable';

export interface ComparisonLine {
  readonly status: ComparisonStatus;
  readonly rowNumber?: number;
  readonly employeeId?: string;
  readonly employeeNumber?: string;
  readonly name?: string;
  readonly matchedBy?: 'number' | 'name';
  readonly amounts: Partial<
    Record<
      ComparisonAmountField,
      { previous?: bigint; current?: bigint; difference?: bigint }
    >
  >;
  readonly problems: readonly string[];
}

export interface ComparisonResult {
  readonly lines: ComparisonLine[];
  readonly counts: Readonly<Record<ComparisonStatus, number>>;
  /** Fields compared: mapped in the file and present in the run. */
  readonly compared: readonly ComparisonAmountField[];
  readonly totals: Partial<
    Record<ComparisonAmountField, { previous: bigint; current: bigint }>
  >;
}

const nameKey = (name: string) =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .sort()
    .join(' ');

/**
 * Matches by employee number first, then by name when the name is unique on
 * both sides (word order ignored: "Banda Mary" matches "Mary Banda").
 */
export function comparePreviousPayroll(
  rows: readonly PreviousPayrollRow[],
  people: readonly RunPerson[],
  columns: ComparisonColumns,
): ComparisonResult {
  const compared = comparisonAmountFields.filter(
    (field) => columns[field] !== undefined,
  );
  const byNumber = new Map(people.map((p) => [p.employeeNumber, p]));
  const nameCount = new Map<string, number>();
  for (const p of people)
    nameCount.set(nameKey(p.name), (nameCount.get(nameKey(p.name)) ?? 0) + 1);
  const fileNameCount = new Map<string, number>();
  for (const r of rows)
    if (r.name)
      fileNameCount.set(
        nameKey(r.name),
        (fileNameCount.get(nameKey(r.name)) ?? 0) + 1,
      );
  const byName = new Map(people.map((p) => [nameKey(p.name), p]));
  const matched = new Set<string>();
  const lines: ComparisonLine[] = [];
  const totals: Partial<
    Record<ComparisonAmountField, { previous: bigint; current: bigint }>
  > = {};
  const addTotal = (
    field: ComparisonAmountField,
    side: 'previous' | 'current',
    value: bigint | undefined,
  ) => {
    if (value === undefined) return;
    const entry = (totals[field] ??= { previous: 0n, current: 0n });
    entry[side] += value;
  };

  for (const row of rows) {
    let person: RunPerson | undefined;
    let matchedBy: 'number' | 'name' | undefined;
    if (row.employeeNumber && byNumber.has(row.employeeNumber)) {
      person = byNumber.get(row.employeeNumber);
      matchedBy = 'number';
    } else if (
      !row.employeeNumber &&
      row.name &&
      nameCount.get(nameKey(row.name)) === 1 &&
      fileNameCount.get(nameKey(row.name)) === 1
    ) {
      person = byName.get(nameKey(row.name));
      matchedBy = 'name';
    }
    if (person && matched.has(person.employeeId)) {
      lines.push({
        status: 'unreadable',
        rowNumber: row.rowNumber,
        ...(row.employeeNumber ? { employeeNumber: row.employeeNumber } : {}),
        ...(row.name ? { name: row.name } : {}),
        amounts: {},
        problems: [
          ...row.problems,
          'This person appears more than once in the file.',
        ],
      });
      continue;
    }
    for (const field of compared)
      addTotal(field, 'previous', row.amounts[field]);
    if (!person) {
      lines.push({
        status: row.problems.length ? 'unreadable' : 'only-in-file',
        rowNumber: row.rowNumber,
        ...(row.employeeNumber ? { employeeNumber: row.employeeNumber } : {}),
        ...(row.name ? { name: row.name } : {}),
        amounts: Object.fromEntries(
          compared.map((field) => [field, { previous: row.amounts[field] }]),
        ),
        problems: row.problems,
      });
      continue;
    }
    matched.add(person.employeeId);
    let different = false;
    const amounts: ComparisonLine['amounts'] = {};
    for (const field of compared) {
      const previous = row.amounts[field];
      const current = person.amounts[field];
      addTotal(field, 'current', current);
      const difference =
        previous !== undefined && current !== undefined
          ? current - previous
          : undefined;
      if (difference !== 0n) different = true;
      amounts[field] = {
        ...(previous !== undefined ? { previous } : {}),
        ...(current !== undefined ? { current } : {}),
        ...(difference !== undefined ? { difference } : {}),
      };
    }
    lines.push({
      status: row.problems.length
        ? 'unreadable'
        : different
          ? 'different'
          : 'same',
      rowNumber: row.rowNumber,
      employeeId: person.employeeId,
      employeeNumber: person.employeeNumber,
      name: person.name,
      matchedBy: matchedBy!,
      amounts,
      problems: row.problems,
    });
  }
  for (const person of people) {
    if (matched.has(person.employeeId)) continue;
    for (const field of compared)
      addTotal(field, 'current', person.amounts[field]);
    lines.push({
      status: 'only-in-zampayroll',
      employeeId: person.employeeId,
      employeeNumber: person.employeeNumber,
      name: person.name,
      amounts: Object.fromEntries(
        compared.map((field) => [field, { current: person.amounts[field] }]),
      ),
      problems: [],
    });
  }
  const counts = {
    same: 0,
    different: 0,
    'only-in-file': 0,
    'only-in-zampayroll': 0,
    unreadable: 0,
  };
  for (const line of lines) counts[line.status] += 1;
  return { lines, counts, compared, totals };
}

/** "1234.50" / "-12.00" from ngwee, for JSON and report files. */
export function ngweeText(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}
