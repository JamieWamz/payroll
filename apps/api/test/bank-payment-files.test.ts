import { parse } from 'csv-parse/sync';
import { describe, expect, it } from 'vitest';
import {
  analyseTemplate,
  TemplateRejected,
} from '../src/modules/banking/payment-files/analyse.js';
import {
  checkDefinition,
  definitionSchema,
  libraryTextIssues,
  type BankFormatDefinition,
} from '../src/modules/banking/payment-files/definition.js';
import {
  formatAmount,
  parseAmount,
  planPaymentFile,
  reconcilePaymentFile,
  renderPaymentFile,
  validateStructure,
  type CanonicalPayment,
} from '../src/modules/banking/payment-files/payment-file.js';

// Fictional people, banks and accounts only.
const bytes = (text: string) => new TextEncoder().encode(text);
const payment = (over: Partial<CanonicalPayment> = {}): CanonicalPayment => ({
  employeeNumber: 'EMP-001',
  employeeName: 'Test Mwila',
  beneficiaryName: 'Test Mwila',
  accountNumber: '0001234567',
  bankName: 'Example Bank',
  bankCode: 'EXB',
  branchCode: '010203',
  amountMinor: 250001n,
  currency: 'ZMW',
  reference: 'ZPAAAAAAAAAAAAAAAAAA',
  paymentDate: '2026-11-27',
  ...over,
});
const layout = (
  over: Partial<BankFormatDefinition> = {},
): BankFormatDefinition =>
  definitionSchema.parse({
    delimiter: ',',
    encoding: 'utf-8',
    lineEnding: 'crlf',
    headerRow: true,
    quoting: 'as_needed',
    amount: { style: 'decimal', decimalSeparator: '.' },
    dateFormat: 'DD/MM/YYYY',
    columns: [
      {
        header: 'Beneficiary Name',
        source: { kind: 'field', field: 'beneficiaryName' },
        required: true,
      },
      {
        header: 'Account Number',
        source: { kind: 'field', field: 'accountNumber' },
        required: true,
      },
      {
        header: 'Sort Code',
        source: { kind: 'field', field: 'branchCode' },
        required: true,
      },
      {
        header: 'Amount',
        source: { kind: 'field', field: 'amount' },
        required: true,
      },
      {
        header: 'Currency',
        source: { kind: 'field', field: 'currency' },
        required: true,
      },
      {
        header: 'Reference',
        source: { kind: 'field', field: 'reference' },
        required: true,
      },
      {
        header: 'Value Date',
        source: { kind: 'field', field: 'paymentDate' },
        required: false,
      },
      {
        header: 'Debit Account',
        source: {
          kind: 'company',
          key: 'debitAccount',
          label: 'Debit account',
        },
        required: true,
      },
      { header: 'Notes', source: { kind: 'blank' }, required: false },
    ],
    ...over,
  });
const values = { debitAccount: '0090000001' };

describe('bank template analysis', () => {
  it('detects comma separation, headings and suggests mappings from headings and shapes', () => {
    const result = analyseTemplate(
      bytes(
        'Beneficiary Name,Account No,Branch Code,Amount,Narration,Value Date\r\n' +
          '"Banda, Test",0001234567,010203,2500.00,SALARY,27/11/2026\r\n',
      ),
    );
    expect(result).toMatchObject({
      delimiter: ',',
      encoding: 'utf-8',
      lineEnding: 'crlf',
      headerRow: true,
      sampleRows: 1,
    });
    expect(result.columns.map((c) => c.suggestion.field)).toEqual([
      'beneficiaryName',
      'accountNumber',
      'branchCode',
      'amount',
      'reference',
      'paymentDate',
    ]);
    expect(result.columns[1]!.shape).toBe('digits_leading_zero');
    expect(result.definition.dateFormat).toBe('DD/MM/YYYY');
    expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
    // Only structure leaves the analysis: no sample value appears anywhere.
    expect(JSON.stringify(result)).not.toMatch(/Banda|0001234567|2500/);
  });

  it('reads semicolon files with a UTF-8 BOM, comma decimals and a different column order', () => {
    const result = analyseTemplate(
      bytes(
        '\uFEFFMontant;Compte;Nom du bénéficiaire;Référence\n1250,50;0099887766;Test Phiri;SAL\n',
      ),
    );
    expect(result.delimiter).toBe(';');
    expect(result.encoding).toBe('utf-8-bom');
    expect(result.lineEnding).toBe('lf');
    expect(result.definition.amount.decimalSeparator).toBe(',');
    expect(result.columns[0]!.suggestion).toMatchObject({
      field: 'amount',
      confidence: 'low',
    });
    expect(result.columns[1]!.suggestion.field).toBe('accountNumber');
  });

  it('flags duplicate and ambiguous headings instead of guessing twice', () => {
    const result = analyseTemplate(
      bytes('Name,Account,Account,Amount,Reference\n'),
    );
    expect(
      result.columns.filter((c) => c.suggestion.field === 'accountNumber'),
    ).toHaveLength(1);
    expect(result.columns[2]!.duplicateHeader).toBe(true);
    expect(result.columns[2]!.suggestion.reason).toMatch(/another column/);
    expect(result.issues.some((i) => /more than once/.test(i.message))).toBe(
      true,
    );
  });

  it('keeps quoted fields with embedded commas and empty optional columns as one column each', () => {
    const result = analyseTemplate(
      bytes(
        '"Name","Account","Amount","Reference","Optional"\r\n"Mwila, T","012","1.00","R1",""\r\n',
      ),
    );
    expect(result.columns).toHaveLength(5);
    expect(result.columns[4]!.shape).toBe('empty');
    expect(result.definition.quoting).toBe('all');
  });

  it('refuses rows above the headings, which a generic file cannot reproduce', () => {
    const result = analyseTemplate(
      bytes(
        'BInSol - U ver 1.00,,,\r\n2026-09-05,,,\r\nNAME,ACCOUNT,AMOUNT,REFERENCE\r\n',
      ),
    );
    expect(
      result.issues.some(
        (i) =>
          i.severity === 'error' && /above the column headings/.test(i.message),
      ),
    ).toBe(true);
  });

  it.each([
    [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]), /Excel or Word/],
    [new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), /PDF/],
    [new Uint8Array([0xff, 0xfe, 0x41, 0x00]), /UTF-16/],
    [new Uint8Array([0x41, 0xe9, 0x2c, 0x42, 0x0a]), /not UTF-8/],
    [new Uint8Array([]), /empty/],
    [new Uint8Array(256 * 1024 + 1).fill(0x41), /256 KB/],
    [bytes('just one column\nno separators\n'), /No comma- or semicolon/],
  ])('rejects unsafe or unreadable uploads (%#)', (file, message) => {
    expect(() => analyseTemplate(file)).toThrow(TemplateRejected);
    expect(() => analyseTemplate(file)).toThrow(message);
  });
});

describe('bank payment file generation', () => {
  it('writes exact amounts, formatted dates and leading-zero accounts, and reads back balanced', () => {
    const definition = layout();
    const plan = planPaymentFile(definition, values, [
      payment(),
      payment({
        employeeNumber: 'EMP-002',
        beneficiaryName: 'Phiri, "Test"',
        accountNumber: '0000000042',
        amountMinor: 5n,
        reference: 'ZPBBBBBBBBBBBBBBBBBB',
      }),
    ]);
    expect(plan.errors).toEqual([]);
    expect(plan.excluded).toEqual([]);
    const file = renderPaymentFile(definition, plan);
    expect(file.split('\r\n')).toEqual([
      'Beneficiary Name,Account Number,Sort Code,Amount,Currency,Reference,Value Date,Debit Account,Notes',
      'Test Mwila,0001234567,010203,2500.01,ZMW,ZPAAAAAAAAAAAAAAAAAA,27/11/2026,0090000001,',
      '"Phiri, ""Test""",0000000042,010203,0.05,ZMW,ZPBBBBBBBBBBBBBBBBBB,27/11/2026,0090000001,',
      '',
    ]);
    const check = reconcilePaymentFile(definition, plan, file);
    expect(check).toEqual({
      balanced: true,
      fileRows: 2,
      fileTotalMinor: 250006n,
      problems: [],
    });
    expect(plan.approvedMinor).toBe(250006n);
  });

  it('supports semicolons, comma decimals, whole-ngwee amounts, quoting everything and a BOM', () => {
    const semicolon = layout({
      delimiter: ';',
      amount: { style: 'decimal', decimalSeparator: ',' },
      quoting: 'all',
      encoding: 'utf-8-bom',
      lineEnding: 'lf',
    });
    const file = renderPaymentFile(
      semicolon,
      planPaymentFile(semicolon, values, [payment()]),
    );
    expect(file.startsWith('\uFEFF"Beneficiary Name";')).toBe(true);
    expect(file).toContain('"2500,01"');
    expect(file).toContain('"0001234567"');
    expect(file).not.toContain('\r\n');
    const minor = layout({
      amount: { style: 'minor_units', decimalSeparator: '.' },
    });
    const plan = planPaymentFile(minor, values, [payment()]);
    expect(renderPaymentFile(minor, plan)).toContain(',250001,');
    expect(
      reconcilePaymentFile(minor, plan, renderPaymentFile(minor, plan))
        .balanced,
    ).toBe(true);
  });

  it('formats and parses amounts exactly, never rounding', () => {
    const dot = { style: 'decimal', decimalSeparator: '.' } as const;
    expect(formatAmount(123456789012n, dot)).toBe('1234567890.12');
    expect(parseAmount('1234567890.12', dot)).toBe(123456789012n);
    expect(parseAmount('1.5', dot)).toBeUndefined();
    expect(parseAmount('1.505', dot)).toBeUndefined();
    expect(parseAmount('01.50', dot)).toBeUndefined();
    expect(() => formatAmount(-1n, dot)).toThrow();
  });

  it('excludes, with reasons, payments the layout cannot hold, and never truncates', () => {
    const definition = layout({
      columns: layout().columns.map((c) =>
        c.header === 'Beneficiary Name'
          ? { ...c, maxLength: 10 }
          : c.header === 'Account Number'
            ? { ...c, characters: 'digits' as const }
            : c,
      ),
    });
    const plan = planPaymentFile(definition, values, [
      payment(),
      payment({
        employeeNumber: 'EMP-002',
        beneficiaryName: 'A Very Long Test Name',
        reference: 'ZP2',
      }),
      payment({
        employeeNumber: 'EMP-003',
        accountNumber: '',
        reference: 'ZP3',
      }),
      payment({ employeeNumber: 'EMP-004', amountMinor: 0n, reference: 'ZP4' }),
      payment({
        employeeNumber: 'EMP-005',
        accountNumber: '12-34',
        reference: 'ZP5',
      }),
      payment({
        employeeNumber: 'EMP-006',
        beneficiaryName: '=HYPERLINK(1)',
        reference: 'ZP6',
      }),
      payment({
        employeeNumber: 'EMP-007',
        branchCode: '',
        reference: 'ZP7',
        amountMinor: 100n,
      }),
    ]);
    expect(plan.rows.map((r) => r.payment.employeeNumber)).toEqual(['EMP-001']);
    const reasons = Object.fromEntries(
      plan.excluded.map((e) => [e.employeeNumber, e.reasons.join(' ')]),
    );
    expect(reasons['EMP-002']).toMatch(/21 characters; the bank allows 10/);
    expect(reasons['EMP-003']).toBe(
      'No bank account number in the finalized payroll.',
    );
    expect(reasons['EMP-004']).toMatch(/No net pay is due/);
    expect(reasons['EMP-005']).toMatch(/digits only/);
    expect(reasons['EMP-006']).toMatch(/formula/);
    expect(reasons['EMP-007']).toMatch(/Sort Code is missing/);
    expect(plan.approvedMinor).toBe(plan.includedMinor + plan.excludedMinor);
    expect(plan.excludedMinor).toBe(250001n * 4n + 100n);
  });

  it('warns about two employees paid into one account, showing only its last digits', () => {
    const plan = planPaymentFile(layout(), values, [
      payment(),
      payment({
        employeeNumber: 'EMP-002',
        accountNumber: '000 1234567',
        reference: 'ZP2',
      }),
    ]);
    expect(plan.warnings).toEqual([
      'EMP-001, EMP-002 are paid into the same account (ending 4567). Confirm this is intended.',
    ]);
    expect(plan.warnings.join()).not.toContain('0001234567');
  });

  it('refuses other currencies instead of converting', () => {
    const plan = planPaymentFile(layout(), values, [
      payment({ currency: 'USD' }),
    ]);
    expect(plan.errors.join()).toMatch(/USD.*never converted/);
  });

  it('refuses duplicate references and a layout missing its company value', () => {
    expect(
      planPaymentFile(layout(), values, [
        payment(),
        payment({ employeeNumber: 'EMP-2' }),
      ]).errors.join(),
    ).toMatch(/appears twice/);
    expect(planPaymentFile(layout(), {}, [payment()]).errors.join()).toMatch(
      /Debit account/,
    );
  });

  it('fails reconciliation when the file does not say what was planned', () => {
    const definition = layout();
    const plan = planPaymentFile(definition, values, [payment()]);
    const file = renderPaymentFile(definition, plan);
    expect(
      reconcilePaymentFile(definition, plan, file.replace('2500.01', '2500.00'))
        .balanced,
    ).toBe(false);
    expect(
      reconcilePaymentFile(
        definition,
        plan,
        file.replace(',0001234567,', ',1234567,'),
      ).problems.join(),
    ).toMatch(/account number changed/);
    expect(
      reconcilePaymentFile(
        definition,
        { ...plan, includedMinor: 1n },
        file,
      ).problems.join(),
    ).toMatch(/totals 2500.01/);
  });
});

describe('layout rules', () => {
  it('requires the mandatory fields, once each', () => {
    const missing = layout({
      columns: layout().columns.filter((c) => c.header !== 'Reference'),
    });
    expect(checkDefinition(missing).map((i) => i.message)).toContain(
      'Map a column to Payment reference.',
    );
    const twice = layout({
      columns: [
        ...layout().columns,
        {
          header: 'Amount 2',
          source: { kind: 'field', field: 'amount' },
          required: false,
          characters: 'any',
        },
      ],
    });
    expect(
      checkDefinition(twice)
        .map((i) => i.message)
        .join(),
    ).toMatch(/Amount is mapped to 2 columns/);
  });

  it('rejects formula text and account-like numbers in fixed text', () => {
    const fixed = (value: string) =>
      definitionSchema.safeParse({
        ...layout(),
        columns: [
          ...layout().columns,
          { header: 'Type', source: { kind: 'fixed', value }, required: false },
        ],
      }).success;
    expect(fixed('SALARY')).toBe(true);
    expect(fixed('=1+1')).toBe(false);
    expect(fixed('@SUM(A1)')).toBe(false);
    expect(fixed('ACC 0012345678')).toBe(false);
    expect(
      definitionSchema.safeParse({
        ...layout(),
        columns: [
          { header: '+cmd', source: { kind: 'blank' }, required: false },
        ],
      }).success,
    ).toBe(false);
  });

  it('validates structure with a fictional round trip', () => {
    expect(validateStructure(layout(), values)).toEqual([]);
    expect(
      validateStructure(
        layout({
          delimiter: ',',
          amount: { style: 'decimal', decimalSeparator: ',' },
        }),
        values,
      )
        .map((i) => i.message)
        .join(),
    ).toMatch(/decimal separator/);
    // A generated file always parses with a standard CSV reader.
    const plan = planPaymentFile(layout(), values, [
      payment({ beneficiaryName: 'Line, "quoted" name' }),
    ]);
    expect(
      (parse(renderPaymentFile(layout(), plan)) as string[][])[1]![0],
    ).toBe('Line, "quoted" name');
  });

  it('keeps company details out of anything offered to the shared library', () => {
    expect(libraryTextIssues(layout(), 'Bulk salary CSV')).toEqual([]);
    const withColumn = (column: object) =>
      layout({
        columns: [
          ...layout().columns,
          { required: false, characters: 'any', ...column } as never,
        ],
      });
    expect(
      libraryTextIssues(
        withColumn({ header: 'Acct 0091000777', source: { kind: 'blank' } }),
      ).join(),
    ).toMatch(/heading contains a long number/);
    expect(
      libraryTextIssues(
        withColumn({
          header: 'Payer',
          source: {
            kind: 'company',
            key: 'payer',
            label: 'Account 0091000777',
          },
        }),
      ).join(),
    ).toMatch(/Put the value in the field/);
    expect(
      libraryTextIssues(
        withColumn({
          header: 'Notify',
          source: { kind: 'fixed', value: 'pay@fixture.example' },
        }),
      ).join(),
    ).toMatch(/fixed text contains/);
    expect(libraryTextIssues(layout(), 'Salaries 0091000777').join()).toMatch(
      /product name/,
    );
  });
});
