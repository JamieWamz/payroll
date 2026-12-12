import { describe, expect, it } from 'vitest';
import {
  comparePreviousPayroll,
  detectComparisonHeaderRow,
  ngweeText,
  readAmount,
  readPreviousPayrollRows,
  suggestComparisonColumns,
  type RunPerson,
} from '../src/modules/payroll/application/previous-payroll-comparison.js';
import type { ParsedSheet } from '../src/modules/workforce/import/workbook.js';

// Fictional people and amounts only.
const sheet = (rows: (string | null)[][]): ParsedSheet => ({
  name: 'Sheet1',
  hidden: false,
  rows: rows.map((r) => r.map((v) => (v === null ? null : { v }))),
  truncatedRows: false,
  truncatedColumns: false,
  merges: [],
});

const people: RunPerson[] = [
  {
    employeeId: 'e1',
    employeeNumber: 'EMP-001',
    name: 'Mwila Tembo',
    amounts: { grossPay: 1_000_000n, paye: 177_300n, netPay: 762_700n },
  },
  {
    employeeId: 'e2',
    employeeNumber: 'EMP-002',
    name: 'Chanda Phiri',
    amounts: { grossPay: 500_000n, paye: 37_300n, netPay: 437_700n },
  },
  {
    employeeId: 'e3',
    employeeNumber: 'EMP-003',
    name: 'Bwalya Zulu',
    amounts: { grossPay: 400_000n, paye: 0n, netPay: 380_000n },
  },
];

describe('previous-payroll column matching', () => {
  it('matches common payroll headings and leaves employer shares alone', () => {
    const columns = suggestComparisonColumns([
      'S/No',
      'Man No',
      'Names in Full',
      'Basic Pay',
      'Gross Pay',
      'PAYE',
      'NAPSA Employer',
      'NAPSA',
      'NHIMA',
      'Net Pay',
    ]);
    expect(columns).toEqual({
      employeeNumber: 1,
      name: 2,
      basicSalary: 3,
      grossPay: 4,
      paye: 5,
      napsa: 7,
      nhima: 8,
      netPay: 9,
    });
  });

  it('finds the heading row below a title', () => {
    const s = sheet([
      ['Fictional Clinic payroll, January 2026'],
      [],
      ['Emp No', 'Name', 'Gross', 'Tax', 'Net'],
      ['EMP-001', 'Mwila Tembo', '10,000.00', '1,773.00', '7,627.00'],
    ]);
    expect(detectComparisonHeaderRow(s).row).toBe(2);
  });
});

describe('reading amounts exactly', () => {
  it('reads kwacha formats without rounding and keeps refunds negative', () => {
    expect(readAmount({ v: 'K 12,500.50' }).minor).toBe(1_250_050n);
    expect(readAmount({ v: '(120.00)' }).minor).toBe(-12_000n);
    expect(readAmount({ v: '-5' }).minor).toBe(-500n);
    expect(readAmount({ v: '' }).minor).toBeUndefined();
    expect(readAmount({ v: '1.005' }).problem).toMatch(/more than 2 decimal/);
    expect(readAmount({ v: 'ten' }).problem).toBeDefined();
  });

  it('formats ngwee back to text', () => {
    expect(ngweeText(1_250_050n)).toBe('12500.50');
    expect(ngweeText(-5n)).toBe('-0.05');
  });
});

describe('comparing with the ZamPayroll run', () => {
  const file = sheet([
    ['Emp No', 'Name', 'Gross', 'PAYE', 'Net'],
    ['EMP-001', 'Mwila Tembo', '10000.00', '1773.00', '7627.00'],
    ['', 'Phiri Chanda', '5000.00', '373.00', '4377.50'],
    ['EMP-009', 'Lombe Mulenga', '3000.00', '0.00', '2850.00'],
    ['EMP-003', 'Bwalya Zulu', '4000.00', 'n/a', '3800.00'],
    ['', 'TOTAL', '22000.00', '', ''],
  ]);
  const columns = suggestComparisonColumns(file.rows[0]!.map((c) => c!.v));
  const rows = readPreviousPayrollRows(file, 0, columns);
  const result = comparePreviousPayroll(rows, people, columns);

  it('matches by number, then by a unique name in any word order', () => {
    const chanda = result.lines.find((l) => l.employeeId === 'e2')!;
    expect(chanda.matchedBy).toBe('name');
    expect(chanda.status).toBe('different');
    expect(chanda.amounts.netPay).toEqual({
      previous: 437_750n,
      current: 437_700n,
      difference: -50n,
    });
    expect(result.lines.find((l) => l.employeeId === 'e1')!.status).toBe(
      'same',
    );
  });

  it('reports people on one side only and rows it cannot read', () => {
    expect(result.counts).toEqual({
      same: 1,
      different: 1,
      'only-in-file': 1,
      'only-in-zampayroll': 0,
      unreadable: 1,
    });
    const unreadable = result.lines.find((l) => l.status === 'unreadable')!;
    expect(unreadable.problems[0]).toMatch(/^PAYE:/);
    expect(
      result.lines
        .filter((l) => l.status === 'only-in-file')
        .map((l) => l.employeeNumber ?? l.name),
    ).toEqual(['EMP-009']);
  });

  it('lists run people missing from the file', () => {
    const partial = comparePreviousPayroll(rows.slice(0, 1), people, columns);
    expect(partial.counts['only-in-zampayroll']).toBe(2);
    expect(partial.totals.grossPay).toEqual({
      previous: 1_000_000n,
      current: 1_900_000n,
    });
  });

  it('flags a person listed twice', () => {
    const twice = comparePreviousPayroll([rows[0]!, rows[0]!], people, columns);
    expect(twice.lines[1]!.problems).toContain(
      'This person appears more than once in the file.',
    );
  });
});
