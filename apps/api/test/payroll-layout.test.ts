import { describe, expect, it } from 'vitest';

import type { DocumentEntry } from '../src/modules/payroll/application/documents.js';
import {
  hasPayrollAmounts,
  layoutFromImport,
  layoutRows,
  layoutSchema,
  layoutSheetCsv,
  unfilledColumns,
  type LayoutColumn,
} from '../src/modules/payroll/application/payroll-layout.js';

const zmw = (minorUnits: bigint) => ({ minorUnits, currency: 'ZMW', scale: 2 });

/** Just the snapshot fields the layout reads; every value is fictional. */
function entry(options: {
  number: string;
  name: string;
  lines: [string, 'earning' | 'other_deduction', bigint][];
  gross: bigint;
  paye: bigint;
  napsa: bigint;
  nhima: bigint;
  other: bigint;
  before: [taxable: bigint, paye: bigint];
}): DocumentEntry {
  const net =
    options.gross -
    options.paye -
    options.napsa -
    options.nhima -
    options.other;
  return {
    input: {
      identity: {
        employeeNumber: options.number,
        name: options.name,
        positionTitle: 'Teacher',
        details: {
          nrc: '123456/10/1',
          bankName: 'Fixture Bank',
          accountNumber: '0012345678',
        },
      },
      employment: { effectivePeriod: { startsOn: '2020-01-15' } },
      statutoryContext: {
        taxableIncomeBeforePeriod: zmw(options.before[0]),
        payeBeforePeriod: zmw(options.before[1]),
      },
    },
    outcome: {
      breakdown: options.lines.map(([code, kind, amount]) => ({
        code,
        kind,
        amount: zmw(amount),
      })),
      grossPay: zmw(options.gross),
      taxableIncome: zmw(options.gross),
      paye: zmw(options.paye),
      napsa: zmw(options.napsa),
      nhima: zmw(options.nhima),
      otherDeductions: zmw(options.other),
      netPay: zmw(net),
      employerContributions: [
        { code: 'NAPSA-EMPLOYER', amount: zmw(options.napsa) },
      ],
    },
  } as unknown as DocumentEntry;
}

// An old system's sheet, as the import saw it.
const imported = [
  { header: 'S/No', field: null, note: 'row-number' as const },
  { header: 'Man No', field: 'employeeNumber' as const },
  { header: 'Employee Name', field: 'fullName' as const },
  { header: 'NRC No', field: 'nrc' as const },
  { header: 'Date Engaged', field: 'startsOn' as const },
  { header: 'Basic Salary', field: 'salary' as const },
  {
    header: 'Housing Allow.',
    field: null,
    note: 'allowance' as const,
    payItem: {
      kind: 'allowance' as const,
      code: 'HOUSING_ALLOW',
      name: 'Housing',
    },
  },
  { header: 'Overtime', field: null, note: 'varies' as const },
  { header: 'Gross Pay', field: null, note: 'gross' as const },
  { header: 'PAYE', field: null, note: 'deduction-amount' as const },
  { header: 'NAPSA', field: null, note: 'deduction-amount' as const },
  { header: 'NAPSA Employer', field: null, note: 'deduction-amount' as const },
  { header: 'NHIMA', field: null, note: 'deduction-amount' as const },
  {
    header: 'Staff Loan',
    field: null,
    note: 'deduction' as const,
    payItem: { kind: 'deduction' as const, code: 'STAFF_LOAN', name: 'Loan' },
  },
  { header: 'Total Deductions', field: null, note: 'total' as const },
  { header: 'Net Pay', field: null, note: 'net' as const },
  { header: 'Account No', field: 'accountNumber' as const },
  { header: 'YTD Taxable', field: 'openingTaxableIncome' as const },
  { header: 'Days Worked', field: null },
  { header: '', field: null },
];

const people = [
  entry({
    number: 'A-1',
    name: 'Chanda Phiri',
    lines: [
      ['BASE_SALARY', 'earning', 850_000n],
      ['HOUSING_ALLOW', 'earning', 150_000n],
      ['STAFF_LOAN', 'other_deduction', 25_000n],
    ],
    gross: 1_000_000n,
    paye: 92_600n,
    napsa: 50_000n,
    nhima: 8_500n,
    other: 25_000n,
    before: [9_350_000n, 803_000n],
  }),
  // Prorated: two salary lines for one month; no housing, no loan.
  entry({
    number: 'A-2',
    name: 'Natasha Jane Mwanza',
    lines: [
      ['BASE_SALARY', 'earning', 210_000n],
      ['BASE_SALARY', 'earning', 210_000n],
    ],
    gross: 420_000n,
    paye: 0n,
    napsa: 21_000n,
    nhima: 4_200n,
    other: 0n,
    before: [0n, 0n],
  }),
];

describe('the customer’s payroll layout (ADR 0038)', () => {
  const layout = layoutFromImport(imported);

  it('keeps every column in order and says what fills it', () => {
    expect(layout.map((c) => [c.header, c.source])).toEqual([
      ['S/No', { kind: 'rowNumber' }],
      ['Man No', { kind: 'field', field: 'employeeNumber' }],
      ['Employee Name', { kind: 'field', field: 'fullName' }],
      ['NRC No', { kind: 'field', field: 'nrc' }],
      ['Date Engaged', { kind: 'field', field: 'startsOn' }],
      ['Basic Salary', { kind: 'amount', amount: 'basicSalary' }],
      [
        'Housing Allow.',
        { kind: 'payItem', payKind: 'allowance', code: 'HOUSING_ALLOW' },
      ],
      ['Overtime', { kind: 'blank' }],
      ['Gross Pay', { kind: 'amount', amount: 'grossPay' }],
      ['PAYE', { kind: 'amount', amount: 'paye' }],
      ['NAPSA', { kind: 'amount', amount: 'napsa' }],
      ['NAPSA Employer', { kind: 'amount', amount: 'napsaEmployer' }],
      ['NHIMA', { kind: 'amount', amount: 'nhima' }],
      [
        'Staff Loan',
        { kind: 'payItem', payKind: 'deduction', code: 'STAFF_LOAN' },
      ],
      ['Total Deductions', { kind: 'amount', amount: 'totalDeductions' }],
      ['Net Pay', { kind: 'amount', amount: 'netPay' }],
      ['Account No', { kind: 'field', field: 'accountNumber' }],
      ['YTD Taxable', { kind: 'amount', amount: 'ytdTaxableIncome' }],
      ['Days Worked', { kind: 'blank' }],
    ]);
    expect(layoutSchema.safeParse(layout).success).toBe(true);
    expect(hasPayrollAmounts(layout)).toBe(true);
    expect(unfilledColumns(layout)).toEqual(['Overtime', 'Days Worked']);
    // A plain staff list has nothing to fill each month.
    expect(hasPayrollAmounts(layoutFromImport(imported.slice(0, 5)))).toBe(
      false,
    );
  });

  it('fills each person’s row from the calculation, with exact totals', () => {
    const rows = layoutRows(layout, people, { bankDetailsHidden: false });
    expect(rows[0]).toEqual(layout.map((c) => ({ bold: c.header })));
    expect(rows[1]).toEqual([
      '1',
      'A-1',
      'Chanda Phiri',
      '123456/10/1',
      '2020-01-15',
      { amount: '8500.00' },
      { amount: '1500.00' },
      '',
      { amount: '10000.00' },
      { amount: '926.00' },
      { amount: '500.00' },
      { amount: '500.00' },
      { amount: '85.00' },
      { amount: '250.00' },
      { amount: '1761.00' },
      { amount: '8239.00' },
      '0012345678',
      { amount: '103500.00' },
      '',
    ]);
    // Prorated salary lines add up; items the person doesn't get stay empty.
    expect(rows[2]!.slice(5, 7)).toEqual([{ amount: '4200.00' }, '']);
    expect(rows[2]![13]).toBe('');
    expect(rows[3]).toEqual([
      { bold: 'Total' },
      '',
      '',
      '',
      '',
      { bold: { amount: '12700.00' } },
      { bold: { amount: '1500.00' } },
      '',
      { bold: { amount: '14200.00' } },
      { bold: { amount: '926.00' } },
      { bold: { amount: '710.00' } },
      { bold: { amount: '710.00' } },
      { bold: { amount: '127.00' } },
      { bold: { amount: '250.00' } },
      { bold: { amount: '2013.00' } },
      { bold: { amount: '12187.00' } },
      '',
      { bold: { amount: '107700.00' } },
      '',
    ]);
    expect(rows.slice(4)).toEqual([
      [],
      ['Columns ZamPayroll leaves empty: Overtime, Days Worked.'],
    ]);
  });

  it('says when bank details are left out for someone without payment access', () => {
    const rows = layoutRows(layout, people, { bankDetailsHidden: true });
    expect(rows.at(-1)).toEqual([
      'Bank details are left out: only Owners, Administrators and Payroll Managers download them.',
    ]);
  });

  it('splits the recorded name for separate name columns', () => {
    const names: LayoutColumn[] = [
      { header: 'First Names', source: { kind: 'field', field: 'givenName' } },
      { header: 'Surname', source: { kind: 'field', field: 'familyName' } },
    ];
    expect(layoutRows(names, people, { bankDetailsHidden: false })[2]).toEqual([
      'Natasha Jane',
      'Mwanza',
    ]);
  });

  it('writes a CSV that keeps headings as text and never runs formulas', () => {
    const csv = layoutSheetCsv(
      [
        {
          header: '=HYPERLINK("x")',
          source: { kind: 'field', field: 'fullName' },
        },
        { header: 'Net', source: { kind: 'amount', amount: 'netPay' } },
      ],
      people.slice(0, 1),
      { bankDetailsHidden: false },
    );
    expect(csv.split('\r\n')[0]).toBe(`"'=HYPERLINK(""x"")","Net"`);
    expect(csv).toContain('"Chanda Phiri","8239.00"');
    expect(csv).toContain('"Total","8239.00"');
  });
});
