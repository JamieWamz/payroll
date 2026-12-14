import { createHash, randomUUID } from 'node:crypto';

import {
  employeePayrollDetailsSchema,
  type EmployeePayrollDetails,
} from '../../../routes/payroll-details.js';
import { DomainError } from '../../../shared/domain/domain-error.js';
import {
  createCompensationComponent,
  type CompensationComponent,
} from '../../compensation/domain/compensation-component.js';
import { createSalary, type Salary } from '../../compensation/domain/salary.js';
import {
  createEmployee,
  createEmployment,
  normalizeEmployeeNamePart,
  normalizePositionTitle,
  type Employee,
  type Employment,
} from '../domain/index.js';
import {
  cleanDate,
  cleanEmployeeNumber,
  cleanIdentifier,
  cleanMoney,
  cleanText,
  detectDateOrder,
  displayZmw,
  normalizeNumber,
  splitFullName,
  type CellChange,
  type ChangeRule,
  type Cleaned,
  type DateOrder,
  type IdentifierField,
  type NameOrder,
} from './cleaning.js';
import {
  isKnownHeader,
  normalizeHeader,
  suggestMapping,
  type ColumnNote,
  type ColumnSuggestion,
} from './column-matching.js';
import {
  detailFields,
  fieldLabel,
  type DetailField,
  type ImportField,
  type UpdatableField,
} from './fields.js';
import { importLimits } from './limits.js';
import {
  codeFromHeader,
  fromNgwee,
  nameFromHeader,
  parsePayItemField,
  payItemField,
  toNgwee,
  uniqueCodes,
  type PayItemColumn,
  type PayItemField,
  type PayItemKind,
  type RowPayItem,
} from './pay-items.js';
import {
  columnLetter,
  type ParsedSheet,
  type ParsedWorkbook,
  type SheetCell,
} from './workbook.js';

export type EmployeeNumberSource = 'column' | 'nrc' | 'generate';

/** A field an import can update on an existing employee, pay items included. */
export type DecisionField = UpdatableField | PayItemField;

export interface RowDecision {
  readonly action: 'skip' | 'update';
  readonly fields: readonly DecisionField[];
}

export interface ImportState {
  readonly sheet: number;
  readonly headerRow: number;
  /** One entry per column: the field it fills, or null when not imported. */
  readonly mapping: readonly (ImportField | null)[];
  /**
   * One entry per column: the monthly pay item it fills, or null (ADR 0038).
   * Missing in drafts saved before pay items existed.
   */
  readonly payItems?: readonly (PayItemColumn | null)[];
  readonly dateOrder?: DateOrder;
  readonly nameOrder: NameOrder;
  readonly employeeNumberSource: EmployeeNumberSource;
  /** YYYY-MM of the first payroll the business will run in ZamPayroll. */
  readonly firstPayrollMonth?: string;
  readonly opening: {
    readonly enabled: boolean;
    readonly blanksAsZero: {
      readonly openingTaxableIncome: boolean;
      readonly openingPaye: boolean;
    };
  };
  /** Values typed in the browser, keyed by `${row}:${field}`. */
  readonly fixes: Readonly<Record<string, string>>;
  /** Sheet row numbers the user chose to skip. */
  readonly skips: readonly number[];
  /** Choices for rows matching existing employees, keyed by sheet row number. */
  readonly decisions: Readonly<Record<string, RowDecision>>;
}

/** Fields a row can carry after cleaning. */
export type RowField =
  | 'employeeNumber'
  | 'givenName'
  | 'familyName'
  | 'positionTitle'
  | 'startsOn'
  | 'salary'
  | DetailField
  | 'openingTaxableIncome'
  | 'openingPaye';

export const editableRowFields: readonly RowField[] = [
  'employeeNumber',
  'givenName',
  'familyName',
  'positionTitle',
  'startsOn',
  'salary',
  ...detailFields,
  'openingTaxableIncome',
  'openingPaye',
];

export interface RowIssue {
  readonly field?: RowField;
  /** The pay item column, for problems with a pay item amount. */
  readonly column?: number;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

export interface RowChange extends CellChange {
  readonly field?: RowField;
  readonly column?: number;
}

/** A pay item an existing employee already has. */
export interface ExistingComponent {
  readonly id: string;
  readonly kind: PayItemKind;
  readonly code: string;
  readonly name: string;
  readonly amount: string;
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly version: string;
}

export interface ExistingEmployee {
  readonly id: string;
  readonly employeeNumber: string;
  readonly givenName: string;
  readonly familyName: string;
  readonly status: string;
  readonly version: string;
  readonly employment?: {
    readonly id: string;
    readonly startsOn: string;
    readonly endsOn: string | null;
    readonly version: string;
  };
  readonly salary?: {
    readonly id: string;
    readonly amount: string;
    readonly startsOn: string;
    readonly endsOn: string | null;
    readonly version: string;
  };
  readonly details?: EmployeePayrollDetails;
  readonly detailsVersion?: number;
  /** Pay items of the current employment. */
  readonly components?: readonly ExistingComponent[];
  /** Last end date of any finalized payroll period that included this person. */
  readonly lastFinalizedPeriodEnd?: string;
}

export interface FieldDiff {
  readonly field: DecisionField;
  readonly label: string;
  readonly current: string;
  readonly incoming: string;
  readonly selected: boolean;
  readonly updatable: boolean;
  readonly reason?: string;
}

export interface RowMatch {
  readonly employeeId: string;
  readonly employeeNumber: string;
  readonly name: string;
  readonly matchedBy: readonly ('employeeNumber' | 'nrc' | 'tpin')[];
  readonly action: 'skip' | 'update';
  readonly fields: readonly FieldDiff[];
}

export type RowStatus = 'create' | 'update' | 'skip' | 'needs-fixing';

export interface PreviewRow {
  readonly row: number;
  readonly status: RowStatus;
  readonly skipReason?: 'user' | 'total-row' | 'existing';
  readonly values: Partial<Record<RowField, string>>;
  readonly display: Partial<Record<RowField, string>>;
  /** Monthly pay items for this person, amounts more than zero only. */
  readonly payItems: readonly RowPayItem[];
  readonly issues: readonly RowIssue[];
  readonly changes: readonly RowChange[];
  /** Edited fields; `payItem:<column>` for an edited pay item amount. */
  readonly edited: readonly string[];
  readonly match?: RowMatch;
}

export type BlockerCode =
  | 'missing-columns'
  | 'employee-number-source'
  | 'date-order'
  | 'first-payroll-month'
  | 'opening-columns'
  | 'too-many-employees'
  | 'sheet-too-long'
  | 'sheet-too-wide'
  | 'nothing-to-import';

export interface Blocker {
  readonly code: BlockerCode;
  readonly message: string;
  readonly fields?: readonly string[];
}

export interface PreviewColumn {
  readonly index: number;
  readonly letter: string;
  readonly header: string;
  readonly field: ImportField | null;
  /** The monthly pay item this column fills, if chosen. */
  readonly payItem?: PayItemColumn;
  readonly suggestion?: ColumnSuggestion;
  readonly note?: ColumnNote;
  readonly samples: readonly string[];
}

export interface SheetSummary {
  readonly index: number;
  readonly name: string;
  readonly hidden: boolean;
  readonly rows: number;
  readonly suggestedHeaderRow: number;
  readonly score: number;
}

export interface Preview {
  readonly columns: readonly PreviewColumn[];
  readonly rows: readonly PreviewRow[];
  readonly blockers: readonly Blocker[];
  readonly counts: {
    readonly rows: number;
    readonly create: number;
    readonly update: number;
    readonly skip: number;
    readonly needsFixing: number;
    readonly warnings: number;
    readonly changes: number;
  };
  readonly openingAsOf?: string;
  readonly dateOrderEvidence: {
    readonly dayFirst: boolean;
    readonly monthFirst: boolean;
  };
}

const display = (cell: SheetCell | null | undefined) =>
  !cell ? '' : cell.k === 'f' ? '(formula)' : cell.v;

function rowCells(
  sheet: ParsedSheet,
  index: number,
): readonly (SheetCell | null)[] {
  return sheet.rows[index] ?? [];
}

const isBlankRow = (cells: readonly (SheetCell | null)[]) =>
  cells.every((c) => !c || !c.v.trim());

/** Picks the most header-like row in the first rows of a sheet. */
export function detectHeaderRow(sheet: ParsedSheet): {
  row: number;
  score: number;
} {
  let best = { row: 0, score: -1 };
  const limit = Math.min(importLimits.headerSearchRows, sheet.rows.length);
  for (let index = 0; index < limit; index++) {
    const cells = rowCells(sheet, index);
    const texts = cells.filter(
      (c): c is SheetCell => !!c && !c.k && !!c.v.trim(),
    );
    if (texts.length < 2) continue;
    const known = texts.filter((c) => isKnownHeader(c.v)).length;
    const below = sheet.rows
      .slice(index + 1, index + 6)
      .filter((r) => !isBlankRow(r)).length;
    const wideMerge = sheet.merges.some(
      (m) => m.r1 === index && m.c2 - m.c1 >= 2,
    );
    const score =
      known * 2 + texts.length * 0.2 + (below ? 1 : -2) - (wideMerge ? 2 : 0);
    if (score > best.score)
      best = { row: index, score: Number(score.toFixed(2)) };
  }
  return best;
}

export function summarizeSheets(workbook: ParsedWorkbook): SheetSummary[] {
  return workbook.sheets.map((sheet, index) => {
    const header = detectHeaderRow(sheet);
    return {
      index,
      name: sheet.name,
      hidden: sheet.hidden,
      rows: sheet.rows.filter((r) => !isBlankRow(r)).length,
      suggestedHeaderRow: header.row,
      score: header.score,
    };
  });
}

export function suggestSheet(summaries: readonly SheetSummary[]): number {
  const ranked = [...summaries].sort(
    (a, b) =>
      Number(a.hidden) - Number(b.hidden) ||
      b.score - a.score ||
      a.index - b.index,
  );
  return ranked[0]?.index ?? 0;
}

function headerTexts(sheet: ParsedSheet, headerRow: number): string[] {
  const header = rowCells(sheet, headerRow);
  const width = Math.max(
    header.length,
    ...sheet.rows.slice(headerRow + 1).map((r) => r.length),
    0,
  );
  return Array.from(
    { length: width },
    (_, column) => cleanText(header[column]).value ?? '',
  );
}

/** Group labels from cells merged across several columns just above the header. */
function groupLabels(
  sheet: ParsedSheet,
  headerRow: number,
  width: number,
): string[] {
  const labels: string[] = Array.from({ length: width }, () => '');
  if (headerRow === 0) return labels;
  for (const merge of sheet.merges) {
    if (merge.r1 !== headerRow - 1 || merge.c2 === merge.c1) continue;
    const label = cleanText(rowCells(sheet, merge.r1)[merge.c1]).value ?? '';
    for (let c = merge.c1; c <= Math.min(merge.c2, width - 1); c++)
      labels[c] = label;
  }
  return labels;
}

function columnSamples(
  sheet: ParsedSheet,
  headerRow: number,
  width: number,
): SheetCell[][] {
  return Array.from({ length: width }, (_, column) =>
    sheet.rows
      .slice(headerRow + 1)
      .map((r) => r[column])
      .filter((c): c is SheetCell => !!c && c.v.trim() !== ''),
  );
}

/** Suggested mapping for a sheet and header row, using saved company memory. */
export function suggestColumns(
  sheet: ParsedSheet,
  headerRow: number,
  memory: ReadonlyMap<string, ImportField>,
): {
  headers: string[];
  suggestions: (ColumnSuggestion | undefined)[];
  notes: (ColumnNote | undefined)[];
  samples: SheetCell[][];
} {
  const headers = headerTexts(sheet, headerRow);
  const samples = columnSamples(sheet, headerRow, headers.length);
  const first = suggestMapping(headers, samples, memory);
  const labels = groupLabels(sheet, headerRow, headers.length);
  if (labels.some(Boolean)) {
    const combined = suggestMapping(
      headers.map((h, c) => (labels[c] ? `${labels[c]} ${h}` : h)),
      samples,
      memory,
    );
    const used = new Set(
      first.suggestions.flatMap((s) => (s ? [s.field] : [])),
    );
    combined.suggestions.forEach((s, column) => {
      if (
        s &&
        !first.suggestions[column] &&
        !first.notes[column] &&
        !used.has(s.field)
      ) {
        first.suggestions[column] = s;
        used.add(s.field);
      }
    });
  }
  return { headers, ...first, samples };
}

/**
 * Suggested pay items: what the company chose for the same heading before,
 * otherwise columns that look like monthly allowances or deductions.
 */
export function suggestPayItems(
  headers: readonly string[],
  suggestions: readonly (ColumnSuggestion | undefined)[],
  notes: readonly (ColumnNote | undefined)[],
  payItemMemory: ReadonlyMap<string, PayItemColumn>,
): (PayItemColumn | null)[] {
  let count = 0;
  return uniqueCodes(
    headers.map((header, column): PayItemColumn | null => {
      if (suggestions[column] || !header) return null;
      const note = notes[column];
      const remembered = payItemMemory.get(normalizeHeader(header));
      const item =
        remembered ??
        (note === 'allowance' || note === 'deduction'
          ? {
              kind: note,
              code: codeFromHeader(header),
              name: nameFromHeader(header),
            }
          : null);
      if (!item || count >= importLimits.payItemColumns) return null;
      count++;
      return item;
    }),
  );
}

export function defaultState(
  workbook: ParsedWorkbook,
  memory: ReadonlyMap<string, ImportField>,
  sheet = suggestSheet(summarizeSheets(workbook)),
  headerRow = detectHeaderRow(workbook.sheets[sheet]!).row,
  payItemMemory: ReadonlyMap<string, PayItemColumn> = new Map(),
): ImportState {
  const { headers, suggestions, notes } = suggestColumns(
    workbook.sheets[sheet]!,
    headerRow,
    memory,
  );
  return {
    sheet,
    headerRow,
    mapping: suggestions.map((s) => s?.field ?? null),
    payItems: suggestPayItems(headers, suggestions, notes, payItemMemory),
    nameOrder: 'auto',
    employeeNumberSource: 'column',
    opening: {
      enabled: false,
      blanksAsZero: { openingTaxableIncome: false, openingPaye: false },
    },
    fixes: {},
    skips: [],
    decisions: {},
  };
}

function monthBounds(month: string) {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const start = `${month}-01`;
  const end = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
  const previousEnd = new Date(Date.UTC(year, number - 1, 0))
    .toISOString()
    .slice(0, 10);
  return { start, end, previousEnd };
}

const totalRowPattern = /\b(?:sub ?)?totals?\b|^grand total/i;

/** Numbers payroll approval requires for every employee in the run. */
const payrollIdentifiers = [
  ['tpin', 'TPIN'],
  ['napsaNumber', 'NAPSA number'],
  ['nhimaNumber', 'NHIMA number'],
] as const;

/** A cleaned amount ("0", "0.00") that is exactly zero, compared as text. */
const isZeroAmount = (value: string) => /^0+(?:\.0+)?$/.test(value);

interface WorkingRow {
  row: number;
  values: Partial<Record<RowField, string>>;
  payItems: RowPayItem[];
  issues: RowIssue[];
  changes: RowChange[];
  edited: string[];
  numeric: Set<RowField>;
  skipReason?: 'user' | 'total-row';
}

/** The fix and "edited" key for a pay item amount in one column. */
export const payItemFixKey = (column: number) => `payItem:${column}`;

export interface PrepareInput {
  readonly workbook: ParsedWorkbook;
  readonly state: ImportState;
  readonly memory: ReadonlyMap<string, ImportField>;
  /** ISO date of "today" in the business's calendar. */
  readonly today: string;
}

export interface CleanedSheet {
  readonly columns: PreviewColumn[];
  readonly rows: WorkingRow[];
  readonly blockers: Blocker[];
  readonly openingAsOf?: string;
  readonly dateOrderEvidence: { dayFirst: boolean; monthFirst: boolean };
}

/** Pure cleaning of every data row; existing employees are applied later. */
export function cleanSheet(input: PrepareInput): CleanedSheet {
  const { workbook, state, today } = input;
  const sheet = workbook.sheets[state.sheet]!;
  const { headers, suggestions, notes, samples } = suggestColumns(
    sheet,
    state.headerRow,
    input.memory,
  );
  // A column filling a field is never also a pay item.
  const payItemOf = (column: number) =>
    state.mapping[column] ? null : (state.payItems?.[column] ?? null);
  const columns: PreviewColumn[] = headers.map((header, index) => {
    const payItem = payItemOf(index);
    return {
      index,
      letter: columnLetter(index),
      header,
      field: state.mapping[index] ?? null,
      ...(payItem ? { payItem } : {}),
      ...(suggestions[index] ? { suggestion: suggestions[index] } : {}),
      ...(notes[index] ? { note: notes[index] } : {}),
      samples: (samples[index] ?? []).slice(0, 3).map(display),
    };
  });
  const payItemColumns = columns.flatMap((c) =>
    c.payItem ? [{ column: c.index, item: c.payItem }] : [],
  );
  // The old system's gross, to check that no allowance column was missed.
  const grossColumn = columns.find(
    (c) => c.note === 'gross' && !c.field && !c.payItem,
  )?.index;
  const columnOf = new Map<ImportField, number>();
  state.mapping.forEach((field, column) => {
    if (field && !columnOf.has(field)) columnOf.set(field, column);
  });
  const has = (field: ImportField) => columnOf.has(field);
  const blockers: Blocker[] = [];

  const missing: string[] = [];
  if (!has('fullName') && !(has('givenName') && has('familyName')))
    missing.push('Name (full name, or first name and surname)');
  for (const field of ['positionTitle', 'startsOn', 'salary'] as const)
    if (!has(field)) missing.push(fieldLabel(field));
  if (missing.length)
    blockers.push({
      code: 'missing-columns',
      message: `Choose the columns for: ${missing.join(', ')}.`,
      fields: missing,
    });
  if (state.employeeNumberSource === 'column' && !has('employeeNumber'))
    blockers.push({
      code: 'employee-number-source',
      message:
        'No employee number column was found. Choose one, use the NRC as the employee number, or number employees automatically.',
    });
  if (state.employeeNumberSource === 'nrc' && !has('nrc'))
    blockers.push({
      code: 'employee-number-source',
      message: 'Choose the NRC column to use NRC numbers as employee numbers.',
    });
  if (sheet.truncatedRows)
    blockers.push({
      code: 'sheet-too-long',
      message: `This sheet has more than ${importLimits.storedRowsPerSheet} rows, and one import can hold at most ${importLimits.employeesPerImport} employees. Split the sheet into files of up to ${importLimits.employeesPerImport} employees and import them one after another.`,
    });
  if (sheet.truncatedColumns)
    blockers.push({
      code: 'sheet-too-wide',
      message: `This sheet has more than ${importLimits.columns} columns. Delete unused columns and upload again.`,
    });

  const dataStart = state.headerRow + 1;
  const startColumn = columnOf.get('startsOn');
  const evidence = detectDateOrder(
    startColumn === undefined
      ? []
      : sheet.rows.slice(dataStart).map((r) => r[startColumn]),
  );
  if (
    evidence.monthFirstEvidence &&
    !evidence.dayFirstEvidence &&
    !state.dateOrder
  )
    blockers.push({
      code: 'date-order',
      message:
        'Some start dates only make sense as month/day/year. Choose how dates are written in this file.',
    });
  const dateOptions = {
    order: state.dateOrder ?? 'dmy',
    date1904: workbook.date1904,
    today,
  } as const;

  let month: ReturnType<typeof monthBounds> | undefined;
  if (state.firstPayrollMonth) month = monthBounds(state.firstPayrollMonth);
  else
    blockers.push({
      code: 'first-payroll-month',
      message: 'Choose the month of your first payroll in ZamPayroll.',
    });
  if (
    state.opening.enabled &&
    (!has('openingTaxableIncome') || !has('openingPaye'))
  )
    blockers.push({
      code: 'opening-columns',
      message:
        'Choose the columns for taxable income and PAYE paid so far this year, or turn off opening balances.',
    });

  const skips = new Set(state.skips);
  const rows: WorkingRow[] = [];
  for (let index = dataStart; index < sheet.rows.length; index++) {
    const cells = rowCells(sheet, index);
    if (isBlankRow(cells)) continue;
    const row = index + 1;
    const working: WorkingRow = {
      row,
      values: {},
      payItems: [],
      issues: [],
      changes: [],
      edited: [],
      numeric: new Set(),
    };
    const cellFor = (field: ImportField): SheetCell | null | undefined => {
      const column = columnOf.get(field);
      return column === undefined ? undefined : cells[column];
    };
    const fixed = (field: RowField): SheetCell | null | undefined => {
      const fix = state.fixes[`${row}:${field}`];
      if (fix === undefined) return undefined;
      working.edited.push(field);
      return fix === '' ? null : { v: fix };
    };
    const take = (field: RowField, cleaned: Cleaned) => {
      if (cleaned.value !== undefined) working.values[field] = cleaned.value;
      working.changes.push(...cleaned.changes.map((c) => ({ ...c, field })));
      working.issues.push(...cleaned.issues.map((i) => ({ ...i, field })));
      if (cleaned.numericIdentifier) working.numeric.add(field);
    };
    const source = (field: RowField & ImportField) => {
      const fix = fixed(field);
      return fix !== undefined ? fix : cellFor(field);
    };

    if (skips.has(row)) working.skipReason = 'user';
    else if (
      !cleanText(cellFor('employeeNumber')).value &&
      cells.some((c) => c && !c.k && totalRowPattern.test(c.v))
    ) {
      working.skipReason = 'total-row';
      working.changes.push({
        from: `Row ${row}`,
        to: 'Skipped: looks like a totals row',
        rule: 'total-row',
      });
    }

    // A totals row is skipped as a whole; its cells are not cleaned.
    if (working.skipReason === 'total-row') {
      rows.push(working);
      continue;
    }

    // Employee number
    if (state.employeeNumberSource === 'column')
      take('employeeNumber', cleanEmployeeNumber(source('employeeNumber')));
    else {
      const fix = fixed('employeeNumber');
      if (fix !== undefined) take('employeeNumber', cleanEmployeeNumber(fix));
    }

    // Names
    const givenFix = fixed('givenName');
    const familyFix = fixed('familyName');
    if (
      has('fullName') &&
      (givenFix === undefined || familyFix === undefined)
    ) {
      const split = splitFullName(cellFor('fullName'), state.nameOrder);
      working.changes.push(
        ...split.changes.map((c) => ({ ...c, field: 'familyName' as const })),
      );
      working.issues.push(
        ...split.issues.map((i) => ({ ...i, field: 'familyName' as const })),
      );
      if (split.givenName) working.values.givenName = split.givenName;
      if (split.familyName) working.values.familyName = split.familyName;
    }
    if (givenFix !== undefined || !has('fullName'))
      take(
        'givenName',
        cleanText(givenFix !== undefined ? givenFix : cellFor('givenName')),
      );
    if (familyFix !== undefined || !has('fullName'))
      take(
        'familyName',
        cleanText(familyFix !== undefined ? familyFix : cellFor('familyName')),
      );

    take('positionTitle', cleanText(source('positionTitle')));
    take('startsOn', cleanDate(source('startsOn'), dateOptions));
    take('salary', cleanMoney(source('salary'), { allowZero: false }));

    for (const field of detailFields) {
      const cell = source(field);
      take(
        field,
        field === 'email' || field === 'bankName' || field === 'accountName'
          ? cleanText(cell)
          : cleanIdentifier(cell, field as IdentifierField),
      );
    }

    // Payroll approval needs all three numbers for everyone in the run, so a
    // blank one is worth saying now rather than at approval.
    for (const [field, label] of payrollIdentifiers)
      if (
        has(field) &&
        working.values[field] === undefined &&
        !working.issues.some((i) => i.field === field)
      )
        working.issues.push({
          field,
          severity: 'warning',
          message: `${label} is missing. You can still import this person, but payroll can't be approved until it is added in their profile.`,
        });

    if (state.opening.enabled) {
      for (const field of ['openingTaxableIncome', 'openingPaye'] as const) {
        const cleaned = cleanMoney(source(field), { allowZero: true });
        if (cleaned.value === undefined && !cleaned.issues.length) {
          if (state.opening.blanksAsZero[field])
            take(field, {
              value: '0.00',
              changes: [
                { from: '(blank)', to: 'K 0.00', rule: 'blank-as-zero' },
              ],
              issues: [],
            });
          else
            take(field, {
              changes: [],
              issues: [
                {
                  severity: 'error',
                  message:
                    field === 'openingPaye'
                      ? 'Enter 0 if no PAYE has been paid yet this year.'
                      : 'Enter 0 if this person had no taxable income yet this year.',
                },
              ],
            });
        } else take(field, cleaned);
      }
      const taxable = working.values.openingTaxableIncome;
      const paye = working.values.openingPaye;
      if (taxable && paye && Number(paye) > Number(taxable))
        working.issues.push({
          field: 'openingPaye',
          severity: 'warning',
          message: 'PAYE paid is more than taxable income. Check both amounts.',
        });
    }

    // Monthly pay items (ADR 0038). A blank or zero means this person
    // doesn't get the item; amounts are never rounded.
    for (const { column, item } of payItemColumns) {
      const key = payItemFixKey(column);
      const fix = state.fixes[`${row}:${key}`];
      if (fix !== undefined) working.edited.push(key);
      const cleaned = cleanMoney(
        fix === undefined ? cells[column] : fix === '' ? null : { v: fix },
        { allowZero: true },
      );
      working.changes.push(...cleaned.changes.map((c) => ({ ...c, column })));
      working.issues.push(...cleaned.issues.map((i) => ({ ...i, column })));
      if (cleaned.value !== undefined && !isZeroAmount(cleaned.value))
        working.payItems.push({
          column,
          kind: item.kind,
          code: item.code,
          name: item.name,
          amount: cleaned.value,
          display: displayZmw(cleaned.value),
        });
    }
    if (grossColumn !== undefined && working.values.salary) {
      const gross = cleanMoney(cells[grossColumn], { allowZero: true });
      if (gross.value !== undefined && !gross.issues.length) {
        const imported =
          toNgwee(working.values.salary) +
          working.payItems
            .filter((p) => p.kind === 'allowance')
            .reduce((sum, p) => sum + toNgwee(p.amount), 0n);
        if (imported !== toNgwee(gross.value))
          working.issues.push({
            severity: 'warning',
            message: `Gross pay in your file is ${displayZmw(gross.value)}, but basic salary and the allowances being imported come to ${displayZmw(fromNgwee(imported))}. Check whether an allowance column is missing, or whether this month's gross included a one-off amount.`,
          });
      }
    }

    // Domain-level checks with friendly wording.
    const required: [RowField, string][] = [
      ['givenName', 'First name is missing.'],
      ['familyName', 'Surname is missing.'],
      ['positionTitle', 'Job title is missing.'],
      ['startsOn', 'Start date is missing.'],
      ['salary', 'Monthly basic salary is missing.'],
    ];
    for (const [field, message] of required)
      if (
        working.values[field] === undefined &&
        !working.issues.some((i) => i.field === field && i.severity === 'error')
      )
        working.issues.push({ field, severity: 'error', message });
    for (const field of ['givenName', 'familyName'] as const) {
      const value = working.values[field];
      if (value === undefined) continue;
      try {
        normalizeEmployeeNamePart(value, field);
      } catch (caught) {
        if (!(caught instanceof DomainError)) throw caught;
        working.issues.push({
          field,
          severity: 'error',
          message: 'Names can be up to 80 characters.',
        });
      }
    }
    if (working.values.positionTitle !== undefined) {
      try {
        normalizePositionTitle(working.values.positionTitle);
      } catch (caught) {
        if (!(caught instanceof DomainError)) throw caught;
        working.issues.push({
          field: 'positionTitle',
          severity: 'error',
          message: 'Job titles can be up to 120 characters.',
        });
      }
    }
    if (
      working.values.email !== undefined &&
      !employeePayrollDetailsSchema.shape.email.safeParse(working.values.email)
        .success
    )
      working.issues.push({
        field: 'email',
        severity: 'error',
        message: "This isn't a valid email address.",
      });

    const startsOn = working.values.startsOn;
    if (startsOn && month) {
      if (startsOn > month.end)
        working.issues.push({
          field: 'startsOn',
          severity: 'warning',
          message: 'Starts after your first payroll month.',
        });
      else if (startsOn > month.start)
        working.issues.push({
          field: 'startsOn',
          severity: 'warning',
          message:
            'Starts partway through your first payroll month. That month is paid for the days worked, using the partial-month setting on the Payroll page. If they joined after January, record their opening balances for this tax year (zero if none) before the first run.',
        });
    }
    // PAYE is cumulative (ADR 0011): a zero total for someone already
    // employed this tax year gives the rest of the year all of its tax-free
    // band, so their PAYE comes out too low. Zero can be true (unpaid
    // leave), so this warns rather than blocks.
    const taxableSoFar = working.values.openingTaxableIncome;
    if (
      state.opening.enabled &&
      month &&
      !month.start.endsWith('-01-01') &&
      startsOn &&
      startsOn <= month.previousEnd &&
      taxableSoFar !== undefined &&
      isZeroAmount(taxableSoFar)
    )
      working.issues.push({
        field: 'openingTaxableIncome',
        severity: 'warning',
        message:
          'Recorded as K 0.00, but this person was employed before your first payroll month. If they were paid this year, enter the real total, or their PAYE will be too low.',
      });
    rows.push(working);
  }

  // NRC as employee number, chosen explicitly.
  if (state.employeeNumberSource === 'nrc')
    for (const working of rows) {
      if (
        working.edited.includes('employeeNumber') ||
        working.values.employeeNumber
      )
        continue;
      const nrc = working.values.nrc;
      if (!nrc) {
        working.issues.push({
          field: 'employeeNumber',
          severity: 'error',
          message: 'NRC is missing, so there is no employee number.',
        });
        continue;
      }
      const cleaned = normalizeNumber(nrc, [
        { from: nrc, to: nrc, rule: 'nrc-as-number' },
      ]);
      working.values.employeeNumber = cleaned.value ?? nrc;
      working.changes.push(
        ...cleaned.changes.map((c) => ({
          ...c,
          field: 'employeeNumber' as const,
        })),
      );
      working.issues.push(
        ...cleaned.issues.map((i) => ({
          ...i,
          field: 'employeeNumber' as const,
        })),
      );
    }
  else if (state.employeeNumberSource === 'column')
    for (const working of rows)
      if (
        working.skipReason !== 'total-row' &&
        working.values.employeeNumber === undefined &&
        !working.issues.some((i) => i.field === 'employeeNumber')
      )
        working.issues.push({
          field: 'employeeNumber',
          severity: 'error',
          message: 'Employee number is missing.',
        });

  // Excel strips leading zeros from numbers; flag short values in a column.
  // (TPIN length is validated exactly, with its own leading-zero hint.)
  for (const field of [
    'accountNumber',
    'napsaNumber',
    'nhimaNumber',
  ] as const) {
    const lengths = rows
      .filter((r) => r.numeric.has(field) && r.values[field])
      .map((r) => r.values[field]!.length);
    const longest = Math.max(0, ...lengths);
    for (const working of rows)
      if (
        working.numeric.has(field) &&
        working.values[field] &&
        working.values[field]!.length < longest
      )
        working.issues.push({
          field,
          severity: 'warning',
          message:
            'Excel may have removed leading zeros from this number. Check it against the original.',
        });
  }

  const openingAsOf =
    state.opening.enabled && month ? month.previousEnd : undefined;
  return {
    columns,
    rows,
    blockers,
    ...(openingAsOf ? { openingAsOf } : {}),
    dateOrderEvidence: {
      dayFirst: evidence.dayFirstEvidence,
      monthFirst: evidence.monthFirstEvidence,
    },
  };
}

/** Keys used to find existing employees for a cleaned sheet. */
export function lookupKeys(cleaned: CleanedSheet) {
  const pick = (field: RowField) => [
    ...new Set(
      cleaned.rows.flatMap((r) =>
        r.skipReason || !r.values[field] ? [] : [r.values[field]!],
      ),
    ),
  ];
  return {
    employeeNumbers: pick('employeeNumber'),
    nrcs: pick('nrc'),
    tpins: pick('tpin'),
  };
}

/** Assigns EMP-001 style numbers to rows without one, avoiding used numbers. */
export function assignGeneratedNumbers(
  cleaned: CleanedSheet,
  used: ReadonlySet<string>,
) {
  const taken = new Set([
    ...used,
    ...cleaned.rows.flatMap((r) =>
      r.values.employeeNumber ? [r.values.employeeNumber] : [],
    ),
  ]);
  let next = 1;
  for (const working of cleaned.rows) {
    if (working.skipReason || working.values.employeeNumber) continue;
    let number: string;
    do number = `EMP-${String(next++).padStart(3, '0')}`;
    while (taken.has(number));
    taken.add(number);
    working.values.employeeNumber = number;
    working.changes.push({
      field: 'employeeNumber',
      from: '(none)',
      to: number,
      rule: 'generated-number',
    });
  }
}

const currentValue = (
  existing: ExistingEmployee,
  field: UpdatableField,
): string => {
  switch (field) {
    case 'givenName':
      return existing.givenName;
    case 'familyName':
      return existing.familyName;
    case 'salary':
      return existing.salary && existing.salary.endsOn === null
        ? existing.salary.amount
        : '';
    default:
      return existing.details?.[field] ?? '';
  }
};

const showValue = (field: RowField, value: string) =>
  value === ''
    ? '(blank)'
    : field === 'salary' || field.startsWith('opening')
      ? displayZmw(value)
      : value;

function updateBlock(
  existing: ExistingEmployee,
  field: UpdatableField,
  state: ImportState,
): string | undefined {
  if (existing.status !== 'active') return 'This employee is archived.';
  if (field === 'salary') {
    if (!state.firstPayrollMonth)
      return 'Choose your first payroll month first.';
    const start = `${state.firstPayrollMonth}-01`;
    if (
      !existing.salary ||
      existing.salary.endsOn !== null ||
      !existing.employment ||
      existing.employment.endsOn !== null
    )
      return 'This employee has no current salary or employment.';
    if (existing.salary.startsOn >= start)
      return 'The current salary already starts in or after your first payroll month.';
    if (
      existing.lastFinalizedPeriodEnd &&
      existing.lastFinalizedPeriodEnd >= start
    )
      return 'Payroll is already finalized for that month.';
  }
  if (
    (field === 'openingTaxableIncome' || field === 'openingPaye') &&
    existing.lastFinalizedPeriodEnd
  )
    return 'Payroll is already finalized for this person, so opening balances are locked.';
  return undefined;
}

/** The person's current (open) pay item with this kind and code. */
function openComponent(
  existing: ExistingEmployee,
  kind: PayItemKind,
  code: string,
): ExistingComponent | undefined {
  return existing.components?.find(
    (c) => c.kind === kind && c.code === code && c.endsOn === null,
  );
}

/** Why a pay item can't be added or changed from the first payroll month. */
function payItemBlock(
  existing: ExistingEmployee,
  item: RowPayItem,
  state: ImportState,
): string | undefined {
  if (existing.status !== 'active') return 'This employee is archived.';
  if (!state.firstPayrollMonth) return 'Choose your first payroll month first.';
  const start = `${state.firstPayrollMonth}-01`;
  if (!existing.employment || existing.employment.endsOn !== null)
    return 'This employee has no current employment.';
  const sameItem = (existing.components ?? []).filter(
    (c) => c.kind === item.kind && c.code === item.code,
  );
  if (sameItem.some((c) => c.startsOn >= start))
    return 'This pay item already changes in or after your first payroll month.';
  if (sameItem.some((c) => c.endsOn !== null && c.endsOn >= start))
    return 'This pay item already has an end date in or after your first payroll month.';
  if (
    existing.lastFinalizedPeriodEnd &&
    existing.lastFinalizedPeriodEnd >= start
  )
    return 'Payroll is already finalized for that month.';
  return undefined;
}

/** A readable name for a field an existing employee's update may touch. */
function decisionLabel(
  field: DecisionField,
  payItems: readonly RowPayItem[],
): string {
  const item = parsePayItemField(field);
  if (!item) return fieldLabel(field);
  return (
    payItems.find((p) => p.kind === item.kind && p.code === item.code)?.name ??
    item.code
  );
}

/** Applies existing-employee matches and decisions, producing the preview. */
export function buildPreview(
  cleaned: CleanedSheet,
  existing: readonly ExistingEmployee[],
  state: ImportState,
): Preview {
  const byNumber = new Map(existing.map((e) => [e.employeeNumber, e]));
  const byNrc = new Map<string, ExistingEmployee>();
  const byTpin = new Map<string, ExistingEmployee>();
  for (const e of existing) {
    if (e.details?.nrc) byNrc.set(e.details.nrc, e);
    if (e.details?.tpin) byTpin.set(e.details.tpin, e);
  }

  const seen = {
    employeeNumber: new Map<string, number>(),
    nrc: new Map<string, number>(),
    tpin: new Map<string, number>(),
  };
  const matchedRows = new Map<string, number>();
  const rows: PreviewRow[] = cleaned.rows.map((working) => {
    const issues = [...working.issues];
    const values = working.values;
    const view = (
      status: RowStatus,
      extra: Partial<PreviewRow> = {},
    ): PreviewRow => ({
      row: working.row,
      status,
      values,
      display: Object.fromEntries(
        Object.entries(values).map(([field, value]) => [
          field,
          showValue(field as RowField, value!),
        ]),
      ),
      payItems: working.payItems,
      issues,
      changes: working.changes,
      edited: working.edited,
      ...extra,
    });
    if (working.skipReason)
      return view('skip', { skipReason: working.skipReason });

    for (const key of ['employeeNumber', 'nrc', 'tpin'] as const) {
      const value = values[key];
      if (!value) continue;
      const earlier = seen[key].get(value);
      if (earlier !== undefined)
        issues.push({
          field: key,
          severity: 'error',
          message: `Same ${fieldLabel(key)} as row ${earlier}.`,
        });
      else seen[key].set(value, working.row);
    }

    const matches = new Map<
      string,
      { employee: ExistingEmployee; by: ('employeeNumber' | 'nrc' | 'tpin')[] }
    >();
    const note = (
      employee: ExistingEmployee | undefined,
      by: 'employeeNumber' | 'nrc' | 'tpin',
    ) => {
      if (!employee) return;
      const entry = matches.get(employee.id) ?? { employee, by: [] };
      entry.by.push(by);
      matches.set(employee.id, entry);
    };
    note(
      values.employeeNumber ? byNumber.get(values.employeeNumber) : undefined,
      'employeeNumber',
    );
    note(values.nrc ? byNrc.get(values.nrc) : undefined, 'nrc');
    note(values.tpin ? byTpin.get(values.tpin) : undefined, 'tpin');

    if (matches.size > 1) {
      issues.push({
        severity: 'error',
        message: `This row matches ${matches.size} different existing employees (${[...matches.values()].map((m) => m.employee.employeeNumber).join(', ')}). Check the employee number, NRC and TPIN.`,
      });
      return view('needs-fixing');
    }

    const match = [...matches.values()][0];
    if (match) {
      const earlier = matchedRows.get(match.employee.id);
      if (earlier !== undefined) {
        issues.push({
          severity: 'error',
          message: `Row ${earlier} already matches ${match.employee.employeeNumber}. Keep only one row for this person, or skip one.`,
        });
        return view('needs-fixing');
      }
      matchedRows.set(match.employee.id, working.row);
    }
    if (!match) {
      const blocking = issues.some((i) => i.severity === 'error');
      return view(blocking ? 'needs-fixing' : 'create');
    }

    const decision = state.decisions[String(working.row)] ?? {
      action: 'skip',
      fields: [],
    };
    const fields: FieldDiff[] = [];
    for (const field of [
      'givenName',
      'familyName',
      'salary',
      ...detailFields,
      'openingTaxableIncome',
      'openingPaye',
    ] as const) {
      const incoming = values[field];
      if (incoming === undefined) continue;
      const current = currentValue(match.employee, field);
      if (current === incoming) continue;
      const block = updateBlock(match.employee, field, state);
      fields.push({
        field,
        label: fieldLabel(field),
        current: showValue(field, current),
        incoming: showValue(field, incoming),
        selected:
          decision.action === 'update' && decision.fields.includes(field),
        updatable: !block,
        ...(block ? { reason: block } : {}),
      });
    }
    // Pay items: add one the person doesn't have, or change its amount from
    // the first payroll month. A blank or zero never stops an existing one.
    for (const item of working.payItems) {
      const field = payItemField(item.kind, item.code);
      const current = openComponent(match.employee, item.kind, item.code);
      if (current?.amount === item.amount) continue;
      const block = payItemBlock(match.employee, item, state);
      fields.push({
        field,
        label: item.name,
        current: current ? displayZmw(current.amount) : '(none)',
        incoming: item.display,
        selected:
          decision.action === 'update' && decision.fields.includes(field),
        updatable: !block,
        ...(block ? { reason: block } : {}),
      });
    }
    const rowMatch: RowMatch = {
      employeeId: match.employee.id,
      employeeNumber: match.employee.employeeNumber,
      name: `${match.employee.givenName} ${match.employee.familyName}`,
      matchedBy: match.by,
      action: decision.action,
      fields,
    };
    if (decision.action === 'skip') {
      // Problems in a skipped row don't block the import.
      return {
        ...view('skip', { skipReason: 'existing', match: rowMatch }),
        issues: issues.filter((i) => i.severity === 'warning'),
      };
    }
    const selected = fields.filter((f) => f.selected);
    if (!selected.length)
      issues.push({
        severity: 'error',
        message: 'Tick at least one field to update, or choose Skip.',
      });
    for (const field of decision.fields) {
      const diff = fields.find((f) => f.field === field);
      // Pay item problems carry no row field: they belong to the decision.
      const at = parsePayItemField(field) ? {} : { field: field as RowField };
      if (!diff)
        issues.push({
          ...at,
          severity: 'error',
          message: `${decisionLabel(field, working.payItems)} has no change to apply.`,
        });
      else if (!diff.updatable)
        issues.push({
          ...at,
          severity: 'error',
          message: `${diff.label} can't be updated: ${diff.reason}`,
        });
    }
    // A problem matters only if it touches something being updated.
    const decisionOf = (i: RowIssue): string | undefined => {
      if (i.field) return i.field;
      if (i.column === undefined) return undefined;
      const item = working.payItems.find((p) => p.column === i.column);
      const chosen = state.payItems?.[i.column];
      return item
        ? payItemField(item.kind, item.code)
        : chosen
          ? payItemField(chosen.kind, chosen.code)
          : undefined;
    };
    const relevant = issues.filter((i) => {
      const touched = decisionOf(i);
      return (
        i.severity === 'warning' ||
        touched === undefined ||
        (decision.fields as readonly string[]).includes(touched)
      );
    });
    return {
      ...view(
        relevant.some((i) => i.severity === 'error')
          ? 'needs-fixing'
          : 'update',
        { match: rowMatch },
      ),
      issues: relevant,
    };
  });

  const blockers = [...cleaned.blockers];
  const importing = rows.filter(
    (r) => r.status === 'create' || r.status === 'update',
  ).length;
  if (importing > importLimits.employeesPerImport)
    blockers.push({
      code: 'too-many-employees',
      message: `This file has ${importing} employees to import, and one import can hold at most ${importLimits.employeesPerImport}. Skip some rows, or split the sheet into smaller files and import them one after another.`,
    });
  const counts = {
    rows: rows.length,
    create: rows.filter((r) => r.status === 'create').length,
    update: rows.filter((r) => r.status === 'update').length,
    skip: rows.filter((r) => r.status === 'skip').length,
    needsFixing: rows.filter((r) => r.status === 'needs-fixing').length,
    warnings: rows.reduce(
      (n, r) => n + r.issues.filter((i) => i.severity === 'warning').length,
      0,
    ),
    changes: rows.reduce((n, r) => n + r.changes.length, 0),
  };
  if (
    !blockers.length &&
    counts.create + counts.update === 0 &&
    counts.needsFixing === 0
  )
    blockers.push({
      code: 'nothing-to-import',
      message: 'There are no employees to import or update.',
    });
  return {
    columns: cleaned.columns,
    rows,
    blockers,
    counts,
    ...(cleaned.openingAsOf ? { openingAsOf: cleaned.openingAsOf } : {}),
    dateOrderEvidence: cleaned.dateOrderEvidence,
  };
}

/** JSON with object keys sorted at every level, so storage order never matters. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/** A stable digest of everything the reviewer saw. */
export function previewDigest(input: {
  readonly companyId: string;
  readonly fileSha256: string;
  readonly state: ImportState;
  readonly existing: readonly ExistingEmployee[];
  readonly preview: Preview;
}): string {
  const fingerprint = [...input.existing]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => [
      e.id,
      e.version,
      e.salary?.version ?? '',
      e.detailsVersion ?? 0,
      e.lastFinalizedPeriodEnd ?? '',
      (e.components ?? [])
        .map((c) => `${c.id}:${c.version}`)
        .sort()
        .join(','),
    ]);
  const outcome = input.preview.rows.map((r) => [
    r.row,
    r.status,
    r.values,
    r.payItems.map((p) => [p.column, p.kind, p.code, p.name, p.amount]),
    r.match?.fields.filter((f) => f.selected).map((f) => f.field) ?? [],
  ]);
  return createHash('sha256')
    .update(
      canonicalJson([
        input.companyId,
        input.fileSha256,
        input.state,
        fingerprint,
        outcome,
      ]),
    )
    .digest('hex');
}

export interface CreatePlan {
  readonly row: number;
  readonly employee: Readonly<Employee>;
  readonly employment: Readonly<Employment>;
  readonly salary: Readonly<Salary>;
  readonly components: readonly Readonly<CompensationComponent>[];
  readonly details: EmployeePayrollDetails;
}

/** A pay item added to, or changed for, an existing employee. */
export interface PayItemUpdate {
  readonly kind: PayItemKind;
  readonly code: string;
  readonly name: string;
  readonly amount: string;
  readonly startsOn: string;
  /** The open item it replaces, ended the day before `startsOn`. */
  readonly replaces?: { readonly id: string; readonly version: string };
}

export interface UpdatePlan {
  readonly row: number;
  readonly existing: ExistingEmployee;
  readonly fields: readonly DecisionField[];
  readonly names?: { readonly givenName: string; readonly familyName: string };
  readonly salary?: { readonly amount: string; readonly startsOn: string };
  readonly payItems?: readonly PayItemUpdate[];
  readonly details?: EmployeePayrollDetails;
}

export interface CommitPlan {
  readonly creates: CreatePlan[];
  readonly updates: UpdatePlan[];
  readonly skipped: { readonly row: number; readonly reason: string }[];
}

const skipReasonText: Readonly<
  Record<NonNullable<PreviewRow['skipReason']>, string>
> = {
  user: 'Skipped by you',
  'total-row': 'Totals row',
  existing: 'Already in ZamPayroll',
};

function detailsFrom(
  values: Partial<Record<RowField, string>>,
  base: Partial<EmployeePayrollDetails>,
  openingAsOf: string | undefined,
): EmployeePayrollDetails {
  const merged: Record<string, string> = {
    ...(base as Record<string, string>),
  };
  for (const field of detailFields)
    if (values[field] !== undefined) merged[field] = values[field]!;
  if (
    openingAsOf &&
    values.openingTaxableIncome !== undefined &&
    values.openingPaye !== undefined
  ) {
    merged.openingAsOf = openingAsOf;
    merged.openingTaxableIncome = values.openingTaxableIncome;
    merged.openingPaye = values.openingPaye;
  }
  return employeePayrollDetailsSchema.parse(merged);
}

/** Builds domain records for a reviewed, blocker-free preview. */
export function buildCommitPlan(
  companyId: string,
  preview: Preview,
  existing: readonly ExistingEmployee[],
  state: ImportState,
): CommitPlan {
  const month = monthBounds(state.firstPayrollMonth!);
  const byId = new Map(existing.map((e) => [e.id, e]));
  const plan: CommitPlan = { creates: [], updates: [], skipped: [] };
  for (const row of preview.rows) {
    const v = row.values;
    if (row.status === 'skip') {
      plan.skipped.push({
        row: row.row,
        reason: skipReasonText[row.skipReason ?? 'user'],
      });
    } else if (row.status === 'create') {
      const employee = createEmployee({
        id: randomUUID(),
        companyId,
        employeeNumber: v.employeeNumber!,
        givenName: v.givenName!,
        familyName: v.familyName!,
      });
      const employment = createEmployment(employee, {
        id: randomUUID(),
        positionTitle: v.positionTitle!,
        startsOn: v.startsOn!,
      });
      const startsOn = v.startsOn! > month.start ? v.startsOn! : month.start;
      const salary = createSalary(employment, {
        id: randomUUID(),
        amount: v.salary!,
        startsOn,
      });
      // Pay items start with the salary (ADR 0038).
      const components = row.payItems.map((item) =>
        createCompensationComponent(employment, {
          id: randomUUID(),
          amount: item.amount,
          code: item.code,
          kind: item.kind,
          name: item.name,
          startsOn,
        }),
      );
      plan.creates.push({
        row: row.row,
        employee,
        employment,
        salary,
        components,
        details: detailsFrom(v, {}, preview.openingAsOf),
      });
    } else if (row.status === 'update' && row.match) {
      const target = byId.get(row.match.employeeId)!;
      const fields = row.match.fields
        .filter((f) => f.selected)
        .map((f) => f.field);
      const pick = (field: DecisionField) => fields.includes(field);
      const detailValues: Partial<Record<RowField, string>> = {};
      for (const field of fields)
        if (
          field !== 'givenName' &&
          field !== 'familyName' &&
          field !== 'salary' &&
          !parsePayItemField(field)
        )
          detailValues[field as RowField] = v[field as RowField]!;
      const payItemStart =
        target.employment && target.employment.startsOn > month.start
          ? target.employment.startsOn
          : month.start;
      const payItems: PayItemUpdate[] = row.payItems
        .filter((item) => pick(payItemField(item.kind, item.code)))
        .map((item) => {
          const replaces = openComponent(target, item.kind, item.code);
          return {
            kind: item.kind,
            code: item.code,
            name: item.name,
            amount: item.amount,
            startsOn: payItemStart,
            ...(replaces
              ? { replaces: { id: replaces.id, version: replaces.version } }
              : {}),
          };
        });
      const touchesOpening =
        pick('openingTaxableIncome') || pick('openingPaye');
      if (touchesOpening) {
        detailValues.openingTaxableIncome =
          v.openingTaxableIncome ??
          target.details?.openingTaxableIncome ??
          '0.00';
        detailValues.openingPaye =
          v.openingPaye ?? target.details?.openingPaye ?? '0.00';
      }
      const touchesDetails = Object.keys(detailValues).length > 0;
      plan.updates.push({
        row: row.row,
        existing: target,
        fields,
        ...(pick('givenName') || pick('familyName')
          ? {
              names: {
                givenName: pick('givenName') ? v.givenName! : target.givenName,
                familyName: pick('familyName')
                  ? v.familyName!
                  : target.familyName,
              },
            }
          : {}),
        ...(pick('salary')
          ? { salary: { amount: v.salary!, startsOn: month.start } }
          : {}),
        ...(payItems.length ? { payItems } : {}),
        ...(touchesDetails
          ? {
              details: detailsFrom(
                detailValues,
                target.details ?? {},
                touchesOpening
                  ? (preview.openingAsOf ?? month.previousEnd)
                  : undefined,
              ),
            }
          : {}),
      });
    }
  }
  return plan;
}

export interface ReportLine {
  readonly row: number;
  readonly employeeNumber: string;
  readonly name: string;
  readonly action: 'created' | 'updated' | 'skipped';
  readonly detail: string;
  readonly automaticChanges: string;
}

const ruleText: Readonly<Record<ChangeRule, string>> = {
  spaces: 'Removed extra spaces',
  'money-format': 'Read amount',
  'excel-date': 'Converted Excel date number',
  'date-format': 'Read date',
  'two-digit-year': 'Expanded two-digit year',
  'leading-zeros': 'Restored leading zeros',
  'identifier-separators': 'Removed spaces or dashes',
  'name-split': 'Split full name',
  uppercase: 'Capitalised employee number',
  'blank-as-zero': 'Blank treated as zero',
  'total-row': 'Skipped totals row',
  'generated-number': 'Generated employee number',
  'nrc-as-number': 'Used NRC as employee number',
};

export function describeChange(change: CellChange): string {
  return `${ruleText[change.rule]}: ${change.from} → ${change.to}`;
}

export function reportLines(preview: Preview): ReportLine[] {
  return preview.rows.map((row) => {
    const v = row.values;
    const action =
      row.status === 'create'
        ? 'created'
        : row.status === 'update'
          ? 'updated'
          : 'skipped';
    const detail =
      row.status === 'update' && row.match
        ? row.match.fields
            .filter((f) => f.selected)
            .map((f) => `${f.label}: ${f.current} → ${f.incoming}`)
            .join('; ')
        : row.status === 'skip'
          ? skipReasonText[row.skipReason ?? 'user']
          : row.payItems.length
            ? `Pay items: ${row.payItems.map((p) => `${p.name} ${p.display}`).join('; ')}`
            : '';
    const columnName = (column: number) =>
      preview.columns[column]?.payItem?.name ??
      preview.columns[column]?.header ??
      `Column ${column + 1}`;
    return {
      row: row.row,
      employeeNumber: row.match?.employeeNumber ?? v.employeeNumber ?? '',
      name:
        row.match?.name ??
        [v.givenName, v.familyName].filter(Boolean).join(' '),
      action,
      detail,
      automaticChanges: row.changes
        .map((c) =>
          c.field
            ? `${fieldLabel(c.field)}: ${describeChange(c)}`
            : c.column !== undefined
              ? `${columnName(c.column)}: ${describeChange(c)}`
              : describeChange(c),
        )
        .join('; '),
    };
  });
}
