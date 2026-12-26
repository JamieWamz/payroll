import { describe, expect, it } from 'vitest';

import { ignoredColumnNote } from '../src/modules/workforce/import/column-matching.js';
import type { ImportField } from '../src/modules/workforce/import/fields.js';
import {
  codeFromHeader,
  fromNgwee,
  nameFromHeader,
  parsePayItemField,
  payItemField,
  payItemProblems,
  toNgwee,
  uniqueCodes,
  type PayItemColumn,
} from '../src/modules/workforce/import/pay-items.js';
import {
  buildCommitPlan,
  buildPreview,
  cleanSheet,
  defaultState,
  type ExistingEmployee,
  type ImportState,
} from '../src/modules/workforce/import/prepare.js';
import { readXlsxWorkbook } from '../src/modules/workforce/import/xlsx-reader.js';
import { buildXlsx } from './fixtures/import/build-workbooks.js';

// All names and numbers are fictional.
const companyId = '5d1c8f5e-3a59-4f3c-9d0e-2f6a7b8c9d01';
const today = '2026-12-14';
const memory = new Map<string, ImportField>();
const header = [
  'Man No',
  'Names',
  'Position',
  'Date Engaged',
  'Basic Salary',
  'Housing Allowance',
  'Transport Allow.',
  'Overtime',
  'Staff Loan',
  'Gross Pay',
  'PAYE',
  'Net Pay',
];
const workbook = readXlsxWorkbook(
  buildXlsx({
    sheets: [
      {
        name: 'Nov 2026',
        rows: [
          header,
          // Gross = basic + housing + transport.
          [
            'A-1',
            'Chanda Phiri',
            'Teacher',
            '15/01/2020',
            '8,500.00',
            '1,500.00',
            '600.00',
            '',
            '250.00',
            '10,600.00',
            '1,548.00',
            '8,802.00',
          ],
          // No housing; this month's gross included overtime.
          [
            'A-2',
            'Mutale Zulu',
            'Cook',
            '01/03/2018',
            '4,200.00',
            '',
            '300',
            '120.00',
            '0',
            '4,620.00',
            '0.00',
            '4,620.00',
          ],
          // Amounts that must never be guessed.
          [
            'A-3',
            'Bwalya Tembo',
            'Driver',
            '10/01/2019',
            '5,200',
            '800.505',
            '-50',
            '',
            '',
            '6,000.00',
            '',
            '',
          ],
        ],
      },
    ],
  }),
);
const columnOf = (name: string) => header.indexOf(name);

const ready = (overrides: Partial<ImportState> = {}): ImportState => ({
  ...defaultState(workbook, memory),
  firstPayrollMonth: '2026-12',
  ...overrides,
});
const preview = (state: ImportState, existing: ExistingEmployee[] = []) =>
  buildPreview(cleanSheet({ workbook, state, memory, today }), existing, state);

describe('pay item columns (ADR 0038)', () => {
  it('tells monthly allowances and deductions from amounts that change every month', () => {
    const notes = Object.fromEntries(
      [
        'Housing Allowance',
        'Transport Allow.',
        'Lunch',
        'Responsibility Allowance',
        'Overtime',
        'Bonus',
        'Commission',
        'Salary Advance',
        'Staff Loan',
        'Union Dues',
        'Funeral Insurance',
        'Loan Balance',
        'Total Deductions',
        'Total Allowances',
        'PAYE',
        'NAPSA',
        'Gross Pay',
        'Net Pay',
      ].map((h) => [h, ignoredColumnNote(h)]),
    );
    expect(notes).toEqual({
      'Housing Allowance': 'allowance',
      'Transport Allow.': 'allowance',
      Lunch: 'allowance',
      'Responsibility Allowance': 'allowance',
      Overtime: 'varies',
      Bonus: 'varies',
      Commission: 'varies',
      'Salary Advance': 'varies',
      'Staff Loan': 'deduction',
      'Union Dues': 'deduction',
      'Funeral Insurance': 'deduction',
      'Loan Balance': 'total',
      'Total Deductions': 'total',
      'Total Allowances': 'total',
      PAYE: 'deduction-amount',
      NAPSA: 'deduction-amount',
      'Gross Pay': 'gross',
      'Net Pay': 'net',
    });
  });

  it('suggests monthly pay items with codes from their headings', () => {
    const state = defaultState(workbook, memory);
    expect(state.payItems).toEqual(
      header.map((h) =>
        h === 'Housing Allowance'
          ? {
              kind: 'allowance',
              code: 'HOUSING_ALLOWANCE',
              name: 'Housing Allowance',
            }
          : h === 'Transport Allow.'
            ? {
                kind: 'allowance',
                code: 'TRANSPORT_ALLOW',
                name: 'Transport Allow.',
              }
            : h === 'Staff Loan'
              ? { kind: 'deduction', code: 'STAFF_LOAN', name: 'Staff Loan' }
              : null,
      ),
    );
    // A heading the company imported before keeps its code and name.
    const remembered = defaultState(
      workbook,
      memory,
      undefined,
      undefined,
      new Map<string, PayItemColumn>([
        [
          'overtime',
          { kind: 'allowance', code: 'OT_FIXED', name: 'Fixed overtime' },
        ],
      ]),
    );
    expect(remembered.payItems?.[columnOf('Overtime')]).toEqual({
      kind: 'allowance',
      code: 'OT_FIXED',
      name: 'Fixed overtime',
    });
  });

  it('reads exact amounts per person, skips blanks and zeros, and never rounds', () => {
    const result = preview(ready());
    const [first, second, third] = result.rows;
    expect(first!.status).toBe('create');
    expect(
      first!.payItems.map((p) => [p.code, p.kind, p.amount, p.display]),
    ).toEqual([
      ['HOUSING_ALLOWANCE', 'allowance', '1500.00', 'K 1,500.00'],
      ['TRANSPORT_ALLOW', 'allowance', '600.00', 'K 600.00'],
      ['STAFF_LOAN', 'deduction', '250.00', 'K 250.00'],
    ]);
    // Gross matches basic plus allowances: nothing to say.
    expect(first!.issues).toEqual([]);
    expect(second!.payItems.map((p) => p.code)).toEqual(['TRANSPORT_ALLOW']);
    expect(third!.status).toBe('needs-fixing');
    expect(third!.payItems).toEqual([]);
    expect(
      third!.issues
        .filter((i) => i.severity === 'error')
        .map((i) => [i.column, i.message]),
    ).toEqual([
      [
        columnOf('Housing Allowance'),
        'This amount has more than 2 decimal places. Round it in Excel or type the exact amount.',
      ],
      [columnOf('Transport Allow.'), "Amounts can't be negative here."],
    ]);
  });

  it('warns when gross pay in the file is not basic plus the imported allowances', () => {
    const second = preview(ready()).rows[1]!;
    expect(second.status).toBe('create');
    expect(second.issues).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: expect.stringContaining(
          'Gross pay in your file is K 4,620.00, but basic salary and the allowances being imported come to K 4,500.00.',
        ),
      }),
    ]);
  });

  it('takes typed fixes for a pay item amount and marks them edited', () => {
    const housing = columnOf('Housing Allowance');
    const transport = columnOf('Transport Allow.');
    const third = preview(
      ready({
        fixes: {
          [`4:payItem:${housing}`]: '800.50',
          [`4:payItem:${transport}`]: '',
        },
      }),
    ).rows[2]!;
    expect(third.status).toBe('create');
    expect(third.payItems.map((p) => [p.code, p.amount])).toEqual([
      ['HOUSING_ALLOWANCE', '800.50'],
    ]);
    expect(third.edited).toEqual([
      `payItem:${housing}`,
      `payItem:${transport}`,
    ]);
  });

  it('never makes a column both a field and a pay item', () => {
    const housing = columnOf('Housing Allowance');
    const state = ready();
    const mapping = [...state.mapping];
    mapping[housing] = 'email';
    const result = preview({ ...state, mapping });
    expect(result.columns[housing]!.payItem).toBeUndefined();
    expect(result.rows[0]!.payItems.map((p) => p.code)).not.toContain(
      'HOUSING_ALLOWANCE',
    );
  });

  it('starts each new person’s pay items with their salary', () => {
    const state = ready({ skips: [3, 4] });
    const plan = buildCommitPlan(companyId, preview(state), [], state);
    expect(plan.creates).toHaveLength(1);
    const [create] = plan.creates;
    expect(create!.salary.effectivePeriod.startsOn).toBe('2026-12-01');
    expect(
      create!.components.map((c) => [
        c.kind,
        c.code,
        c.name,
        c.amount.minorUnits,
        c.effectivePeriod.startsOn,
        c.effectivePeriod.endsOn,
        c.employmentId,
      ]),
    ).toEqual([
      [
        'allowance',
        'HOUSING_ALLOWANCE',
        'Housing Allowance',
        150000n,
        '2026-12-01',
        undefined,
        create!.employment.id,
      ],
      [
        'allowance',
        'TRANSPORT_ALLOW',
        'Transport Allow.',
        60000n,
        '2026-12-01',
        undefined,
        create!.employment.id,
      ],
      [
        'deduction',
        'STAFF_LOAN',
        'Staff Loan',
        25000n,
        '2026-12-01',
        undefined,
        create!.employment.id,
      ],
    ]);
  });

  describe('existing employees', () => {
    const existing = (
      overrides: Partial<ExistingEmployee> = {},
    ): ExistingEmployee => ({
      id: '0b9f1d2e-8c47-4f6a-9e3b-6a1d2c3e4f50',
      employeeNumber: 'A-1',
      givenName: 'Chanda',
      familyName: 'Phiri',
      status: 'active',
      version: '3',
      employment: {
        id: '7c2e4a19-5b3d-4e8f-a1c6-9d0b2e3f4a51',
        startsOn: '2020-01-15',
        endsOn: null,
        version: '1',
      },
      salary: {
        id: '1e3a5c7b-9d2f-4b6a-8c0e-2f4a6b8c0d52',
        amount: '8500.00',
        startsOn: '2020-01-15',
        endsOn: null,
        version: '1',
      },
      components: [
        {
          id: '3f5b7d9a-1c2e-4a6b-8d0f-2a4c6e8b0d53',
          kind: 'allowance',
          code: 'HOUSING_ALLOWANCE',
          name: 'Housing Allowance',
          amount: '1000.00',
          startsOn: '2020-01-15',
          endsOn: null,
          version: '2',
        },
        // The same transport amount: nothing to offer.
        {
          id: '5a7c9e1b-3d4f-4b8a-9c2e-4b6d8f0a2c54',
          kind: 'allowance',
          code: 'TRANSPORT_ALLOW',
          name: 'Transport Allow.',
          amount: '600.00',
          startsOn: '2020-01-15',
          endsOn: null,
          version: '1',
        },
      ],
      ...overrides,
    });
    const housing = payItemField('allowance', 'HOUSING_ALLOWANCE');
    const loan = payItemField('deduction', 'STAFF_LOAN');

    it('offers changed and new pay items, with nothing ticked', () => {
      const row = preview(ready({ skips: [3, 4] }), [existing()]).rows[0]!;
      expect(
        row.match?.fields.map((f) => [f.field, f.current, f.incoming]),
      ).toEqual([
        [housing, 'K 1,000.00', 'K 1,500.00'],
        [loan, '(none)', 'K 250.00'],
      ]);
      expect(row.match?.fields.every((f) => !f.selected && f.updatable)).toBe(
        true,
      );
    });

    it('replaces only the ticked pay items from the first payroll month', () => {
      const state = ready({
        skips: [3, 4],
        decisions: { '2': { action: 'update', fields: [housing] } },
      });
      const result = preview(state, [existing()]);
      expect(result.rows[0]!.status).toBe('update');
      const plan = buildCommitPlan(companyId, result, [existing()], state);
      expect(plan.updates[0]!.payItems).toEqual([
        {
          kind: 'allowance',
          code: 'HOUSING_ALLOWANCE',
          name: 'Housing Allowance',
          amount: '1500.00',
          startsOn: '2026-12-01',
          replaces: {
            id: '3f5b7d9a-1c2e-4a6b-8d0f-2a4c6e8b0d53',
            version: '2',
          },
        },
      ]);
      expect(plan.updates[0]!.details).toBeUndefined();
    });

    it('refuses pay item changes that finalized payroll would contradict', () => {
      const state = ready({
        skips: [3, 4],
        decisions: { '2': { action: 'update', fields: [housing] } },
      });
      const row = preview(state, [
        existing({ lastFinalizedPeriodEnd: '2026-12-31' }),
      ]).rows[0]!;
      expect(row.status).toBe('needs-fixing');
      expect(row.issues.map((i) => i.message)).toContain(
        "Housing Allowance can't be updated: Payroll is already finalized for that month.",
      );
    });
  });

  it('derives codes and names safely from headings', () => {
    expect(codeFromHeader('Housing Allow.')).toBe('HOUSING_ALLOW');
    expect(codeFromHeader('Rural / hardship allowance (K)')).toBe(
      'RURAL_HARDSHIP_ALLOWANCE_K',
    );
    expect(codeFromHeader('Allocation à l’école')).toBe('ALLOCATION_A_L_ECOLE');
    expect(
      codeFromHeader(
        'Very long responsibility allowance for heads of department',
      ),
    ).toBe('VERY_LONG_RESPONSIBILITY');
    expect(codeFromHeader('***')).toBe('PAY_ITEM');
    expect(nameFromHeader('  Housing\tAllowance  ')).toBe('Housing Allowance');
    expect(
      uniqueCodes([
        { kind: 'allowance', code: 'ALLOWANCE', name: 'Allowance' },
        { kind: 'allowance', code: 'ALLOWANCE', name: 'Allowance' },
        { kind: 'deduction', code: 'ALLOWANCE', name: 'Allowance refund' },
        null,
      ]).map((i) => i?.code ?? null),
    ).toEqual(['ALLOWANCE', 'ALLOWANCE_2', 'ALLOWANCE', null]);
  });

  it('refuses codes ZamPayroll uses, bad codes, blank names and repeats', () => {
    expect(
      payItemProblems(
        [
          { kind: 'allowance', code: 'PAYE', name: 'Tax' },
          { kind: 'allowance', code: 'housing allowance', name: 'Housing' },
          { kind: 'deduction', code: 'LOAN', name: ' ' },
          { kind: 'deduction', code: 'LOAN', name: 'Loan 2' },
          null,
        ],
        ['Tax', 'Housing', 'Loan', 'Loan 2', 'Other'],
      ),
    ).toEqual([
      'Column "Tax": PAYE is used by ZamPayroll itself. Choose another code.',
      'Column "Housing": the code can use capital letters, numbers, - and _ only, up to 32 characters (for example HOUSING_ALLOWANCE).',
      'Column "Loan": give the pay item a name of up to 80 characters.',
      'Column "Loan 2" and column "Loan" have the same code, LOAN. Give each deduction its own code.',
    ]);
  });

  it('keeps money exact in ngwee', () => {
    expect(toNgwee('1500.00')).toBe(150000n);
    expect(toNgwee('0.05')).toBe(5n);
    expect(fromNgwee(450050n)).toBe('4500.50');
    expect(fromNgwee(-120n)).toBe('-1.20');
    expect(parsePayItemField('payItem:deduction:STAFF_LOAN')).toEqual({
      kind: 'deduction',
      code: 'STAFF_LOAN',
    });
    expect(parsePayItemField('salary')).toBeUndefined();
  });
});
