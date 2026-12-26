/*
 * The customer's own payroll layout (ADR 0038). An import remembers the old
 * payroll sheet's columns, in order, with what fills each one; each payroll
 * can then be downloaded in those columns and headings, filled with
 * ZamPayroll's figures from the run's snapshots. Nothing here calculates:
 * every amount is read from the calculation, and totals are exact sums.
 */
import { z } from 'zod';

import { formatMoney } from '../../../shared/domain/money.js';
import {
  normalizeHeader,
  type ColumnNote,
} from '../../workforce/import/column-matching.js';
import type { ImportField } from '../../workforce/import/fields.js';
import type { PayItemColumn } from '../../workforce/import/pay-items.js';
import { csv, type DocumentEntry } from './documents.js';
import { money } from './preparation.js';
import { xlsx, type SheetCell } from './spreadsheet.js';

export const layoutTextFields = [
  'employeeNumber',
  'fullName',
  'givenName',
  'familyName',
  'positionTitle',
  'startsOn',
  'nrc',
  'tpin',
  'napsaNumber',
  'nhimaNumber',
  'email',
  'bankName',
  'accountName',
  'accountNumber',
  'branchCode',
  'bankCode',
] as const;

export const layoutAmounts = [
  'basicSalary',
  'grossPay',
  'taxableIncome',
  'paye',
  'napsa',
  'nhima',
  'napsaEmployer',
  'nhimaEmployer',
  'otherDeductions',
  'totalDeductions',
  'netPay',
  'ytdTaxableIncome',
  'ytdPaye',
] as const;

export type LayoutTextField = (typeof layoutTextFields)[number];
export type LayoutAmount = (typeof layoutAmounts)[number];

export const layoutColumnSchema = z
  .object({
    header: z.string().max(200),
    source: z.discriminatedUnion('kind', [
      z
        .object({ kind: z.literal('field'), field: z.enum(layoutTextFields) })
        .strict(),
      z
        .object({ kind: z.literal('amount'), amount: z.enum(layoutAmounts) })
        .strict(),
      z
        .object({
          kind: z.literal('payItem'),
          payKind: z.enum(['allowance', 'deduction']),
          code: z
            .string()
            .regex(/^[A-Z0-9]+(?:[_-][A-Z0-9]+)*$/)
            .max(32),
        })
        .strict(),
      z.object({ kind: z.literal('rowNumber') }).strict(),
      z.object({ kind: z.literal('blank') }).strict(),
    ]),
  })
  .strict();
export const layoutSchema = z.array(layoutColumnSchema).min(1).max(100);

export type LayoutColumn = z.infer<typeof layoutColumnSchema>;
export type LayoutSource = LayoutColumn['source'];

/** Import fields that hold an amount rather than text. */
const amountOfField: Partial<Record<ImportField, LayoutAmount>> = {
  salary: 'basicSalary',
  openingTaxableIncome: 'ytdTaxableIncome',
  openingPaye: 'ytdPaye',
};

/** What fills a column ZamPayroll didn't import, from its heading. */
function sourceOfNote(
  note: ColumnNote | undefined,
  header: string,
): LayoutSource {
  const h = normalizeHeader(header);
  switch (note) {
    case 'gross':
      return { kind: 'amount', amount: 'grossPay' };
    case 'net':
      return { kind: 'amount', amount: 'netPay' };
    case 'row-number':
      return { kind: 'rowNumber' };
    case 'total':
      return /^(?:total deductions|deductions)$/.test(h)
        ? { kind: 'amount', amount: 'totalDeductions' }
        : { kind: 'blank' };
    case 'deduction-amount':
      if (/^(?:paye|tax|income tax)$/.test(h))
        return { kind: 'amount', amount: 'paye' };
      if (/^napsa(?: employee| 5)?$/.test(h))
        return { kind: 'amount', amount: 'napsa' };
      if (h === 'napsa employer')
        return { kind: 'amount', amount: 'napsaEmployer' };
      if (/^nhima(?: employee| 1)?$/.test(h))
        return { kind: 'amount', amount: 'nhima' };
      if (h === 'nhima employer')
        return { kind: 'amount', amount: 'nhimaEmployer' };
      return { kind: 'blank' };
    default:
      return { kind: 'blank' };
  }
}

/**
 * The layout of an imported sheet: every column up to the last one with a
 * heading, in order, with what fills it in each payroll.
 */
export function layoutFromImport(
  columns: readonly {
    readonly header: string;
    readonly field: ImportField | null;
    readonly payItem?: PayItemColumn;
    readonly note?: ColumnNote;
  }[],
): LayoutColumn[] {
  const last = columns.findLastIndex((c) => c.header.trim() !== '');
  return columns.slice(0, last + 1).map((c): LayoutColumn => {
    const header = c.header.slice(0, 200);
    if (c.field) {
      const amount = amountOfField[c.field];
      return {
        header,
        source: amount
          ? { kind: 'amount', amount }
          : { kind: 'field', field: c.field as LayoutTextField },
      };
    }
    if (c.payItem)
      return {
        header,
        source: {
          kind: 'payItem',
          payKind: c.payItem.kind,
          code: c.payItem.code,
        },
      };
    return { header, source: sourceOfNote(c.note, c.header) };
  });
}

/** Whether a layout has anything ZamPayroll calculates, so it's worth keeping. */
export function hasPayrollAmounts(layout: readonly LayoutColumn[]): boolean {
  return layout.some(
    (c) => c.source.kind === 'amount' || c.source.kind === 'payItem',
  );
}

/** Headings of columns each payroll leaves empty. */
export function unfilledColumns(layout: readonly LayoutColumn[]): string[] {
  return layout
    .filter((c) => c.source.kind === 'blank' && c.header.trim())
    .map((c) => c.header);
}

const lineTotal = (
  entry: DocumentEntry,
  code: string,
  kind: 'earning' | 'other_deduction',
): bigint | undefined => {
  const lines = entry.outcome.breakdown.filter(
    (l) => l.code === code && l.kind === kind,
  );
  return lines.length
    ? lines.reduce((sum, l) => sum + l.amount.minorUnits, 0n)
    : undefined;
};

/** The ngwee a layout amount holds for one person. */
function amountFor(entry: DocumentEntry, amount: LayoutAmount): bigint {
  const o = entry.outcome;
  const before = entry.input.statutoryContext;
  const employer = (code: string) =>
    o.employerContributions.find((c) => c.code === code)?.amount.minorUnits ??
    0n;
  switch (amount) {
    case 'basicSalary':
      return lineTotal(entry, 'BASE_SALARY', 'earning') ?? 0n;
    case 'grossPay':
      return o.grossPay.minorUnits;
    case 'taxableIncome':
      return o.taxableIncome.minorUnits;
    case 'paye':
      return o.paye.minorUnits;
    case 'napsa':
      return o.napsa.minorUnits;
    case 'nhima':
      return o.nhima.minorUnits;
    case 'napsaEmployer':
      return employer('NAPSA-EMPLOYER');
    case 'nhimaEmployer':
      return employer('NHIMA-EMPLOYER');
    case 'otherDeductions':
      return o.otherDeductions.minorUnits;
    case 'totalDeductions':
      return (
        o.paye.minorUnits +
        o.napsa.minorUnits +
        o.nhima.minorUnits +
        o.otherDeductions.minorUnits
      );
    case 'netPay':
      return o.netPay.minorUnits;
    case 'ytdTaxableIncome':
      return (
        before.taxableIncomeBeforePeriod.minorUnits + o.taxableIncome.minorUnits
      );
    case 'ytdPaye':
      return before.payeBeforePeriod.minorUnits + o.paye.minorUnits;
  }
}

/** Text for a person; separate name columns split the recorded name. */
function textFor(entry: DocumentEntry, field: LayoutTextField): string {
  const identity = entry.input.identity;
  const name = identity.name.trim();
  const split = name.lastIndexOf(' ');
  switch (field) {
    case 'employeeNumber':
      return identity.employeeNumber;
    case 'fullName':
      return name;
    case 'givenName':
      return split > 0 ? name.slice(0, split) : name;
    case 'familyName':
      return split > 0 ? name.slice(split + 1) : '';
    case 'positionTitle':
      return identity.positionTitle;
    case 'startsOn':
      return entry.input.employment.effectivePeriod.startsOn;
    default:
      return identity.details[field] ?? '';
  }
}

const show = (minor: bigint) => formatMoney(money(minor));

/**
 * The sheet's rows: headings, one row per person, an exact totals row and
 * notes on what ZamPayroll leaves empty.
 */
export function layoutRows(
  layout: readonly LayoutColumn[],
  entries: readonly DocumentEntry[],
  options: { readonly bankDetailsHidden: boolean },
): SheetCell[][] {
  const totals = layout.map(() => 0n);
  const rows: SheetCell[][] = entries.map((entry, index) =>
    layout.map((column, c): SheetCell => {
      const source = column.source;
      switch (source.kind) {
        case 'field':
          return textFor(entry, source.field);
        case 'rowNumber':
          return String(index + 1);
        case 'blank':
          return '';
        case 'amount': {
          const value = amountFor(entry, source.amount);
          totals[c]! += value;
          return { amount: show(value) };
        }
        case 'payItem': {
          const value = lineTotal(
            entry,
            source.code,
            source.payKind === 'allowance' ? 'earning' : 'other_deduction',
          );
          if (value === undefined) return '';
          totals[c]! += value;
          return { amount: show(value) };
        }
      }
    }),
  );
  const amountColumn = (c: number) =>
    layout[c]!.source.kind === 'amount' || layout[c]!.source.kind === 'payItem';
  const labelAt = Math.max(
    0,
    layout.findIndex((_, c) => !amountColumn(c)),
  );
  const totalRow: SheetCell[] = layout.map((_, c) =>
    amountColumn(c)
      ? { bold: { amount: show(totals[c]!) } }
      : c === labelAt
        ? { bold: 'Total' }
        : '',
  );
  const notes: SheetCell[][] = [];
  const unfilled = unfilledColumns(layout);
  if (unfilled.length)
    notes.push([`Columns ZamPayroll leaves empty: ${unfilled.join(', ')}.`]);
  const bankColumns = layout.some(
    (c) =>
      c.source.kind === 'field' &&
      [
        'bankName',
        'accountName',
        'accountNumber',
        'branchCode',
        'bankCode',
      ].includes(c.source.field),
  );
  if (options.bankDetailsHidden && bankColumns)
    notes.push([
      'Bank details are left out: only Owners, Administrators and Payroll Managers download them.',
    ]);
  return [
    layout.map((c) => ({ bold: c.header })),
    ...rows,
    ...(entries.length ? [totalRow] : []),
    ...(notes.length ? [[], ...notes] : []),
  ];
}

export function layoutSheetXlsx(
  layout: readonly LayoutColumn[],
  entries: readonly DocumentEntry[],
  options: { readonly bankDetailsHidden: boolean },
): Buffer {
  return xlsx('Payroll', layoutRows(layout, entries, options));
}

export function layoutSheetCsv(
  layout: readonly LayoutColumn[],
  entries: readonly DocumentEntry[],
  options: { readonly bankDetailsHidden: boolean },
): string {
  return csv(
    layoutRows(layout, entries, options).map((row) =>
      row.map((cell) =>
        cell === null
          ? ''
          : typeof cell === 'object' && 'bold' in cell
            ? cell.bold
            : cell,
      ),
    ),
  );
}
