import { describe, expect, it } from 'vitest';

import {
  cleanDate,
  cleanEmployeeNumber,
  cleanIdentifier,
  cleanMoney,
  cleanText,
  detectDateOrder,
  displayZmw,
  excelSerialToIso,
  splitFullName,
} from '../src/modules/workforce/import/cleaning.js';
import {
  normalizeHeader,
  suggestMapping,
} from '../src/modules/workforce/import/column-matching.js';
import type { ImportField } from '../src/modules/workforce/import/fields.js';

const text = (v: string) => ({ v });
const number = (v: string, z?: number) =>
  z ? { v, k: 'n' as const, z } : { v, k: 'n' as const };
const dates = { order: 'dmy', date1904: false, today: '2026-11-29' } as const;

describe('text cleaning', () => {
  it('trims, collapses spaces, strips invisible characters and lists the change', () => {
    expect(cleanText(text('  Jane\u00a0 Banda\u200b '))).toEqual({
      value: 'Jane Banda',
      changes: [
        { from: '  Jane\u00a0 Banda\u200b ', to: 'Jane Banda', rule: 'spaces' },
      ],
      issues: [],
    });
    expect(cleanText(text('Jane'))).toEqual({
      value: 'Jane',
      changes: [],
      issues: [],
    });
    expect(cleanText(text('   '))).toEqual({ changes: [], issues: [] });
    expect(cleanText({ v: '#REF!', k: 'e' }).issues[0]?.message).toContain(
      '#REF!',
    );
    expect(cleanText({ v: '', k: 'f' }).issues[0]?.message).toContain(
      'formula',
    );
  });
});

describe('money cleaning', () => {
  it.each([
    ['K 12,500.00', '12500.00'],
    ['K12500', '12500.00'],
    ['ZMW 12 500', '12500.00'],
    ['12,500', '12500.00'],
    ['12500.5', '12500.50'],
    ['k 1,234,567.89', '1234567.89'],
    ['007500', '7500.00'],
    ['12,500/-', '12500.00'],
    ['K 12 500.00 /-', '12500.00'],
  ])('reads %s as %s', (input, value) => {
    const result = cleanMoney(text(input), { allowZero: false });
    expect(result.value).toBe(value);
    expect(result.issues).toEqual([]);
  });

  it('lists formatting changes but not plain numbers or standard amounts', () => {
    expect(cleanMoney(text('K12,500'), { allowZero: false }).changes).toEqual([
      { from: 'K12,500', to: 'K 12,500.00', rule: 'money-format' },
    ]);
    expect(
      cleanMoney(text('K 12,500.00'), { allowZero: false }).changes,
    ).toEqual([]);
    expect(cleanMoney(text('12500'), { allowZero: false }).changes).toEqual([]);
    expect(cleanMoney(number('12500.35'), { allowZero: false })).toEqual({
      value: '12500.35',
      changes: [],
      issues: [],
    });
  });

  it.each([
    ['-500', "can't be negative"],
    ['-500/-', "can't be negative"],
    ['(1,200.00)', "can't be negative"],
    ['12.500,00', 'dot for thousands'],
    ['12,50', 'commas'],
    ['12500.555', 'more than 2 decimal places'],
    ['about 5000', "isn't an amount"],
    ['0', 'more than zero'],
    ['12345678901234', 'too large'],
  ])('rejects %s without guessing', (input, message) => {
    const result = cleanMoney(text(input), { allowZero: false });
    expect(result.value).toBeUndefined();
    expect(result.issues[0]?.message).toContain(message);
  });

  it('allows explicit zero opening balances', () => {
    expect(cleanMoney(text('0'), { allowZero: true }).value).toBe('0.00');
  });

  it('formats ZMW for display', () => {
    expect(displayZmw('1234567.80')).toBe('K 1,234,567.80');
    expect(displayZmw('0.00')).toBe('K 0.00');
  });
});

describe('date cleaning', () => {
  it.each([
    ['01/03/2024', '2024-03-01'],
    ['1/3/2024', '2024-03-01'],
    ['15.06.2023', '2023-06-15'],
    ['1 Mar 2024', '2024-03-01'],
    ['1-Mar-24', '2024-03-01'],
    ['1st March 2024', '2024-03-01'],
    ['March 1, 2024', '2024-03-01'],
    ['2024/03/01', '2024-03-01'],
  ])('reads %s as %s and lists it', (input, iso) => {
    const result = cleanDate(text(input), dates);
    expect(result.value).toBe(iso);
    expect(result.changes.some((c) => c.rule === 'date-format')).toBe(true);
  });

  it('accepts ISO dates without listing a change', () => {
    expect(cleanDate(text('2024-03-01'), dates)).toEqual({
      value: '2024-03-01',
      changes: [],
      issues: [],
    });
  });

  it('expands two-digit years and lists it', () => {
    const result = cleanDate(text('01/03/99'), dates);
    expect(result.value).toBe('1999-03-01');
    expect(result.changes.map((c) => c.rule)).toContain('two-digit-year');
    expect(cleanDate(text('01/03/26'), dates).value).toBe('2026-03-01');
  });

  it('converts Excel serial dates in both date systems', () => {
    expect(excelSerialToIso(45352, false)).toBe('2024-03-01');
    expect(excelSerialToIso(1, false)).toBe('1900-01-01');
    expect(excelSerialToIso(61, false)).toBe('1900-03-01');
    expect(excelSerialToIso(60, false)).toBeUndefined();
    expect(excelSerialToIso(43890, true)).toBe('2024-03-01');
    expect(cleanDate({ v: '45352', k: 'd' }, dates)).toEqual({
      value: '2024-03-01',
      changes: [],
      issues: [],
    });
    expect(cleanDate(number('45352'), dates).changes).toEqual([
      { from: '45352', to: '2024-03-01', rule: 'excel-date' },
    ]);
  });

  it('uses the chosen order and rejects impossible dates', () => {
    expect(
      cleanDate(text('03/15/2024'), { ...dates, order: 'mdy' }).value,
    ).toBe('2024-03-15');
    expect(cleanDate(text('03/15/2024'), dates).issues[0]?.message).toContain(
      'real calendar date',
    );
    expect(cleanDate(text('31/02/2024'), dates).issues[0]?.message).toContain(
      'real calendar date',
    );
    expect(cleanDate(text('next week'), dates).issues[0]?.message).toContain(
      "couldn't read",
    );
  });

  it('warns about future dates', () => {
    expect(cleanDate(text('2027-01-01'), dates).issues).toEqual([
      { severity: 'warning', message: 'This date is in the future.' },
    ]);
  });

  it('detects day-first and month-first evidence in a column', () => {
    expect(detectDateOrder([text('25/01/2024'), text('01/02/2024')])).toEqual({
      dayFirstEvidence: true,
      monthFirstEvidence: false,
    });
    expect(detectDateOrder([text('01/25/2024')])).toEqual({
      dayFirstEvidence: false,
      monthFirstEvidence: true,
    });
    expect(detectDateOrder([number('45352'), null])).toEqual({
      dayFirstEvidence: false,
      monthFirstEvidence: false,
    });
  });
});

describe('identifier cleaning', () => {
  it('restores zeros from a padded number format and lists it', () => {
    expect(cleanIdentifier(number('1234567', 10), 'accountNumber')).toEqual({
      value: '0001234567',
      changes: [{ from: '1234567', to: '0001234567', rule: 'leading-zeros' }],
      issues: [],
      numericIdentifier: true,
    });
  });

  it('keeps text identifiers exactly, including leading zeros', () => {
    expect(cleanIdentifier(text('0012345678'), 'accountNumber').value).toBe(
      '0012345678',
    );
  });

  it('rejects numbers Excel has already altered', () => {
    expect(
      cleanIdentifier(number('12345678901234000'), 'accountNumber').issues[0]
        ?.message,
    ).toContain('format the column as Text');
    expect(
      cleanIdentifier(number('1.5'), 'accountNumber').issues[0]?.severity,
    ).toBe('error');
  });

  it('validates TPINs and hints at lost leading zeros', () => {
    expect(cleanIdentifier(text('100-123-4567'), 'tpin')).toMatchObject({
      value: '1001234567',
      changes: [{ rule: 'identifier-separators' }],
    });
    expect(cleanIdentifier(text('12345'), 'tpin').issues[0]?.message).toBe(
      'TPIN must have 10 digits.',
    );
    expect(
      cleanIdentifier(number('123456789'), 'tpin').issues[0]?.message,
    ).toContain('leading zero');
  });

  it('tidies NRC numbers and warns on unusual formats', () => {
    expect(cleanIdentifier(text('123456 / 78 / 1'), 'nrc')).toMatchObject({
      value: '123456/78/1',
      issues: [],
    });
    expect(cleanIdentifier(text('ABC'), 'nrc').issues[0]).toMatchObject({
      severity: 'warning',
    });
  });

  it.each([
    [text('123456781'), '123456781'],
    [number('123456781'), '123456781'],
    [text('123456-78-1'), '123456-78-1'],
    [text('123456 78 1'), '123456 78 1'],
  ])('restores the slashes in an NRC written as %j', (cell, from) => {
    expect(cleanIdentifier(cell, 'nrc')).toMatchObject({
      value: '123456/78/1',
      changes: [{ from, to: '123456/78/1', rule: 'identifier-separators' }],
      issues: [],
    });
  });

  it('does not reshape NRCs with the wrong number of digits', () => {
    // Eight digits may mean Excel dropped a leading zero: never guess.
    expect(cleanIdentifier(number('12345678'), 'nrc')).toMatchObject({
      value: '12345678',
      issues: [{ severity: 'warning' }],
    });
  });

  it('normalizes employee numbers through the domain rules', () => {
    expect(cleanEmployeeNumber(text('emp-001'))).toEqual({
      value: 'EMP-001',
      changes: [{ from: 'emp-001', to: 'EMP-001', rule: 'uppercase' }],
      issues: [],
    });
    expect(cleanEmployeeNumber(number('42', 5)).value).toBe('00042');
    expect(cleanEmployeeNumber(text('EMP 001')).issues[0]?.message).toContain(
      'letters and numbers',
    );
  });
});

describe('full-name splitting', () => {
  it.each([
    ['BANDA, John', 'auto', 'John', 'BANDA'],
    ['Banda, John Mulenga', 'auto', 'John Mulenga', 'Banda'],
    ['John Mulenga BANDA', 'auto', 'John Mulenga', 'BANDA'],
    ['BANDA John', 'auto', 'John', 'BANDA'],
    ['John Banda', 'auto', 'John', 'Banda'],
    ['JOHN BANDA', 'auto', 'JOHN', 'BANDA'],
    ['Banda John', 'surname-first', 'John', 'Banda'],
    ['John BANDA Mulenga', 'surname-last', 'John BANDA', 'Mulenga'],
  ] as const)('splits %s (%s)', (input, order, givenName, familyName) => {
    const result = splitFullName(text(input), order);
    expect(result).toMatchObject({ givenName, familyName, issues: [] });
    expect(result.changes.at(-1)?.rule).toBe('name-split');
  });

  it('asks for a surname when only one name is present', () => {
    expect(splitFullName(text('Chanda'), 'auto').issues[0]?.message).toContain(
      'only one name',
    );
  });
});

describe('column matching', () => {
  const cells = (...values: string[]) => values.map(text);
  const suggest = (
    headers: string[],
    samples: string[][] = [],
    memory = new Map<string, ImportField>(),
  ) =>
    suggestMapping(
      headers,
      headers.map((_, i) => cells(...(samples[i] ?? []))),
      memory,
    );

  it('normalizes headers', () => {
    expect(normalizeHeader('Man No.')).toBe('man no');
    expect(normalizeHeader('A/C Number')).toBe('a c no');
    expect(normalizeHeader('Employee #')).toBe('employee no');
  });

  it.each([
    ['Basic', 'salary'],
    ['Basic Pay', 'salary'],
    ['Salary', 'salary'],
    ['Basic Salary (ZMW)', 'salary'],
    ['Man No', 'employeeNumber'],
    ['Emp No.', 'employeeNumber'],
    ['Staff Number', 'employeeNumber'],
    ['NRC', 'nrc'],
    ['NRC No.', 'nrc'],
    ['Date Engaged', 'startsOn'],
    ['Designation', 'positionTitle'],
    ['Surname', 'familyName'],
    ['Names', 'fullName'],
    ['A/C No', 'accountNumber'],
    ['SS No', 'napsaNumber'],
    ['YTD PAYE', 'openingPaye'],
    ['Cumulative Taxable', 'openingTaxableIncome'],
    ['Desgination', 'positionTitle'],
    // Headings seen in Word and PDF staff lists (ADR 0022).
    ['Names in Full', 'fullName'],
    ['Surname and Other Names', 'fullName'],
    ['Name of Staff', 'fullName'],
    ['Payroll ID', 'employeeNumber'],
    ['Basic (K)', 'salary'],
    ['NAPSA SSN', 'napsaNumber'],
    ['NHIMA/NHIS No', 'nhimaNumber'],
    ['NHIS No.', 'nhimaNumber'],
    ['Bank A/C No', 'accountNumber'],
    ['Sort Code', 'branchCode'],
    ['Date of First Appointment', 'startsOn'],
  ])('maps %s to %s', (header, field) => {
    expect(suggest([header]).suggestions[0]?.field).toBe(field);
  });

  it('leaves a row count out, but not a bare "No" column', () => {
    const result = suggest(
      ['S/No', 'Serial No.', 'No.', 'Names'],
      [
        ['1', '2'],
        ['1.', '2.'],
        ['K-001', 'K-002'],
        ['A B', 'C D'],
      ],
    );
    expect(result.notes.slice(0, 2)).toEqual(['row-number', 'row-number']);
    expect(result.suggestions.slice(0, 2)).toEqual([undefined, undefined]);
    expect(result.notes[2]).toBeUndefined();
  });

  it('treats "S/No" holding staff numbers as a column to match', () => {
    const result = suggest(['S/No', 'Names'], [['CF-014', 'CF-002'], ['A B']]);
    expect(result.notes[0]).toBeUndefined();
  });

  it('does not read "National Health Insurance" as the NHIMA number', () => {
    expect(
      suggest(['National Health Insurance']).suggestions[0]?.field,
    ).not.toBe('nhimaNumber');
  });

  it('never auto-maps gross, net, allowance or deduction amount columns', () => {
    const result = suggest(
      ['Gross Pay', 'Net Pay', 'Housing Allowance', 'PAYE', 'NAPSA'],
      [[], [], [], [], ['250.00', '300.50']],
    );
    expect(result.suggestions).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(result.notes).toEqual([
      'gross',
      'net',
      'allowance',
      'deduction-amount',
      'deduction-amount',
    ]);
  });

  it('uses content to resolve a bare NAPSA column holding identifiers', () => {
    expect(
      suggest(['NAPSA'], [['123456789', '987654321']]).suggestions[0]?.field,
    ).toBe('napsaNumber');
  });

  it('prefers saved company memory over every other rule', () => {
    const memory = new Map<string, ImportField>([['gross pay', 'salary']]);
    expect(suggest(['Gross Pay'], [], memory).suggestions[0]).toMatchObject({
      field: 'salary',
      reason: 'saved',
      confidence: 'high',
    });
  });

  it('uses each field once and drops a full name when first and last names exist', () => {
    const result = suggest([
      'Names',
      'First Name',
      'Surname',
      'Basic',
      'Basic Salary',
    ]);
    expect(result.suggestions.map((s) => s?.field)).toEqual([
      undefined,
      'givenName',
      'familyName',
      'salary',
      undefined,
    ]);
  });

  it('recognizes Mr/Mrs title columns as not job titles', () => {
    expect(
      suggest(['Title'], [['Mr', 'Mrs', 'Dr']]).suggestions[0],
    ).toBeUndefined();
  });

  it('suggests NRC and TPIN from content when the header says nothing', () => {
    expect(
      suggest(['Column 3'], [['123456/78/1', '654321/12/1']]).suggestions[0],
    ).toMatchObject({ field: 'nrc', reason: 'content' });
  });
});
