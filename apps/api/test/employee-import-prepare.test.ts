import { describe, expect, it } from 'vitest';

import type { ImportField } from '../src/modules/workforce/import/fields.js';
import {
  assignGeneratedNumbers,
  buildCommitPlan,
  buildPreview,
  cleanSheet,
  defaultState,
  detectHeaderRow,
  previewDigest,
  reportLines,
  summarizeSheets,
  suggestSheet,
  type ExistingEmployee,
  type ImportState,
} from '../src/modules/workforce/import/prepare.js';
import { readXlsxWorkbook } from '../src/modules/workforce/import/xlsx-reader.js';
import { importLimits } from '../src/modules/workforce/import/limits.js';
import {
  buildXlsx,
  messyPayrollWorkbook,
  serial,
} from './fixtures/import/build-workbooks.js';
import { scaleWorkbook } from './fixtures/import/payroll-workbooks.js';

const companyId = '9e9905ab-641a-4b1b-a72c-d623b59d28c0';
const today = '2026-11-29';
const memory = new Map<string, ImportField>();
const workbook = readXlsxWorkbook(messyPayrollWorkbook(12));

const ready = (overrides: Partial<ImportState> = {}): ImportState => ({
  ...defaultState(workbook, memory),
  firstPayrollMonth: '2026-12',
  ...overrides,
});

const preview = (
  state: ImportState,
  existing: ExistingEmployee[] = [],
  wb = workbook,
) => {
  const cleaned = cleanSheet({ workbook: wb, state, memory, today });
  if (state.employeeNumberSource === 'generate')
    assignGeneratedNumbers(cleaned, new Set());
  return buildPreview(cleaned, existing, state);
};

describe('sheet and header detection', () => {
  it('picks the payroll sheet and skips the merged title and blank rows', () => {
    const summaries = summarizeSheets(workbook);
    expect(suggestSheet(summaries)).toBe(1);
    expect(summaries[2]).toMatchObject({ name: 'Old staff', hidden: true });
    expect(detectHeaderRow(workbook.sheets[1]!).row).toBe(2);
  });

  it('suggests a mapping that leaves allowance and gross columns out', () => {
    expect(defaultState(workbook, memory).mapping).toEqual([
      'employeeNumber',
      'fullName',
      'nrc',
      'positionTitle',
      'startsOn',
      'salary',
      null,
      null,
      'tpin',
      'bankName',
      'accountNumber',
      'openingTaxableIncome',
      'openingPaye',
    ]);
  });

  it('uses merged group labels above the header as a fallback', () => {
    const grouped = readXlsxWorkbook(
      buildXlsx({
        sheets: [
          {
            name: 'S',
            rows: [
              ['', '', 'Bank account', '', ''],
              ['Emp No', 'Names', 'Name', 'No', 'Branch'],
            ],
            merges: ['C1:E1'],
          },
        ],
      }),
    );
    const state = defaultState(grouped, memory, 0, 1);
    expect(state.mapping.slice(2)).toEqual([
      'accountName',
      'accountNumber',
      'branchCode',
    ]);
  });
});

describe('preview', () => {
  it('blocks until the first payroll month is chosen', () => {
    // The default state has no first payroll month yet.
    const result = preview(defaultState(workbook, memory));
    expect(result.blockers.map((b) => b.code)).toEqual(['first-payroll-month']);
  });

  it('cleans every row, lists automatic changes and skips the totals row', () => {
    const result = preview(ready());
    expect(result.blockers).toEqual([]);
    expect(result.counts).toMatchObject({
      rows: 13,
      create: 12,
      skip: 1,
      needsFixing: 0,
    });
    const totals = result.rows.at(-1)!;
    expect(totals).toMatchObject({ status: 'skip', skipReason: 'total-row' });
    // A skipped totals row has no employee number, and that is not a problem.
    expect(totals.issues).toEqual([]);
    const first = result.rows[0]!;
    expect(first.values).toMatchObject({
      employeeNumber: 'EMP-001',
      givenName: 'Chanda',
      familyName: 'PHIRI',
      positionTitle: 'Teacher',
      startsOn: '2015-01-01',
      salary: '4000.00',
      accountNumber: '1234567',
    });
    expect(first.changes.map((c) => c.rule)).toEqual(
      expect.arrayContaining(['uppercase', 'name-split', 'money-format']),
    );
    expect(first.display.salary).toBe('K 4,000.00');
    expect(result.rows[1]!.values.accountNumber).toBe('0001234568');
    expect(first.issues).toContainEqual(
      expect.objectContaining({ field: 'accountNumber', severity: 'warning' }),
    );
  });

  it('requires explicit zeros for blank opening balances, or the bulk action', () => {
    const enabled = ready({
      opening: {
        enabled: true,
        blanksAsZero: { openingTaxableIncome: false, openingPaye: false },
      },
    });
    const blocked = preview(enabled);
    expect(blocked.counts.needsFixing).toBe(2);
    expect(blocked.rows[0]!.issues).toContainEqual(
      expect.objectContaining({
        field: 'openingPaye',
        message: 'Enter 0 if no PAYE has been paid yet this year.',
      }),
    );
    const zeroed = preview(
      ready({
        opening: {
          enabled: true,
          blanksAsZero: { openingTaxableIncome: true, openingPaye: true },
        },
      }),
    );
    expect(zeroed.counts.needsFixing).toBe(0);
    expect(zeroed.rows[0]!.values).toMatchObject({
      openingTaxableIncome: '0.00',
      openingPaye: '0.00',
    });
    expect(zeroed.rows[0]!.changes).toContainEqual(
      expect.objectContaining({ rule: 'blank-as-zero' }),
    );
    expect(zeroed.openingAsOf).toBe('2026-11-30');
    // The totals row is skipped whole: no blank-as-zero changes are listed for it.
    expect(zeroed.rows.at(-1)!.changes.map((c) => c.rule)).toEqual([
      'total-row',
    ]);
  });

  it('applies typed fixes and skips, marking edited fields', () => {
    const result = preview(
      ready({ fixes: { '4:positionTitle': 'Deputy Head' }, skips: [5] }),
    );
    expect(result.rows[0]).toMatchObject({
      values: { positionTitle: 'Deputy Head' },
      edited: ['positionTitle'],
    });
    expect(result.rows[1]).toMatchObject({
      status: 'skip',
      skipReason: 'user',
    });
  });

  it('reports duplicates within the file', () => {
    const duplicate = readXlsxWorkbook(
      buildXlsx({
        sheets: [
          {
            name: 'S',
            rows: [
              [
                'Emp No',
                'First Name',
                'Surname',
                'Job Title',
                'Start Date',
                'Salary',
                'NRC',
              ],
              [
                'A1',
                'Jane',
                'Banda',
                'Clerk',
                '01/01/2024',
                '5000',
                '111111/11/1',
              ],
              [
                'A1',
                'John',
                'Banda',
                'Clerk',
                '01/01/2024',
                '5000',
                '111111/11/1',
              ],
            ],
          },
        ],
      }),
    );
    const result = preview(
      { ...defaultState(duplicate, memory), firstPayrollMonth: '2026-12' },
      [],
      duplicate,
    );
    expect(result.rows[1]!.issues.map((i) => i.message)).toEqual([
      'Same Employee number as row 2.',
      'Same NRC number as row 2.',
    ]);
  });

  it('asks for the date order only when dates are month-first', () => {
    const us = readXlsxWorkbook(
      buildXlsx({
        sheets: [
          {
            name: 'S',
            rows: [
              ['Emp No', 'Names', 'Job', 'Start Date', 'Salary'],
              ['A1', 'Jane Banda', 'Clerk', '01/25/2024', '5000'],
            ],
          },
        ],
      }),
    );
    const base = { ...defaultState(us, memory), firstPayrollMonth: '2026-12' };
    expect(preview(base, [], us).blockers.map((b) => b.code)).toEqual([
      'date-order',
    ]);
    expect(
      preview({ ...base, dateOrder: 'mdy' }, [], us).rows[0]!.values.startsOn,
    ).toBe('2024-01-25');
  });

  it('generates employee numbers or uses NRC only when chosen', () => {
    const state = ready({
      mapping: ready().mapping.map((f) => (f === 'employeeNumber' ? null : f)),
    });
    expect(preview(state).blockers.map((b) => b.code)).toEqual([
      'employee-number-source',
    ]);
    expect(
      preview({ ...state, employeeNumberSource: 'generate' }).rows[0]!.values
        .employeeNumber,
    ).toBe('EMP-001');
    const nrc = preview({ ...state, employeeNumberSource: 'nrc' }).rows[0]!;
    expect(nrc.values.employeeNumber).toBe(nrc.values.nrc);
    expect(nrc.changes).toContainEqual(
      expect.objectContaining({ rule: 'nrc-as-number' }),
    );
  });

  it('warns about mid-month starts in the first payroll month', () => {
    const late = readXlsxWorkbook(
      buildXlsx({
        sheets: [
          {
            name: 'S',
            rows: [
              ['Emp No', 'Names', 'Job', 'Start Date', 'Salary'],
              [
                'A1',
                'Jane Banda',
                'Clerk',
                { date: serial('2026-12-15') },
                '5000',
              ],
            ],
          },
        ],
      }),
    );
    const result = preview(
      { ...defaultState(late, memory), firstPayrollMonth: '2026-12' },
      [],
      late,
    );
    expect(result.rows[0]!.issues.map((i) => i.message)).toContainEqual(
      expect.stringContaining('partway through your first payroll month'),
    );
  });

  it('warns, without blocking, when a mapped TPIN cell is blank', () => {
    const sheet = (tpin: boolean) =>
      readXlsxWorkbook(
        buildXlsx({
          sheets: [
            {
              name: 'S',
              rows: [
                ['Emp No', 'Names', 'Job', 'Start Date', 'Salary'].concat(
                  tpin ? ['TPIN'] : [],
                ),
                ['A1', 'Jane Banda', 'Clerk', '01/01/2020', '5000'],
                ['A2', 'John Phiri', 'Clerk', '01/01/2020', '5000'].concat(
                  tpin ? ['1000000001'] : [],
                ),
              ],
            },
          ],
        }),
      );
    const withColumn = sheet(true);
    const result = preview(
      { ...defaultState(withColumn, memory), firstPayrollMonth: '2026-12' },
      [],
      withColumn,
    );
    expect(result.counts).toMatchObject({ create: 2, needsFixing: 0 });
    expect(result.rows[0]!.issues).toEqual([
      expect.objectContaining({
        field: 'tpin',
        severity: 'warning',
        message: expect.stringContaining('TPIN is missing'),
      }),
    ]);
    expect(result.rows[1]!.issues).toEqual([]);
    // Without a TPIN column there is nothing to warn about row by row.
    const without = sheet(false);
    expect(
      preview(
        { ...defaultState(without, memory), firstPayrollMonth: '2026-12' },
        [],
        without,
      ).rows[0]!.issues,
    ).toEqual([]);
  });

  it('warns about every blank number payroll approval needs, and says so', () => {
    const book = readXlsxWorkbook(
      buildXlsx({
        sheets: [
          {
            name: 'S',
            rows: [
              [
                'Emp No',
                'Names',
                'Job',
                'Start Date',
                'Salary',
                'TPIN',
                'NAPSA No',
                'NHIMA No',
              ],
              ['A1', 'Jane Banda', 'Clerk', '15/01/2020', '5000', '', '', ''],
              [
                'A2',
                'John Phiri',
                'Clerk',
                '15/01/2020',
                '5000',
                '1000000001',
                '300000001',
                '400000001',
              ],
            ],
          },
        ],
      }),
    );
    const state = {
      ...defaultState(book, memory),
      firstPayrollMonth: '2026-12',
    };
    expect(state.mapping.slice(5)).toEqual([
      'tpin',
      'napsaNumber',
      'nhimaNumber',
    ]);
    const result = preview(state, [], book);
    // Warnings never block: both people can still be imported.
    expect(result.counts).toMatchObject({ create: 2, needsFixing: 0 });
    expect(result.rows[0]!.issues).toEqual(
      (['tpin', 'napsaNumber', 'nhimaNumber'] as const).map((field) =>
        expect.objectContaining({
          field,
          severity: 'warning',
          message: expect.stringContaining(
            "payroll can't be approved until it is added in their profile",
          ),
        }),
      ),
    );
    expect(result.rows[1]!.issues).toEqual([]);
  });

  it('warns when someone already employed this year has zero taxable income so far', () => {
    const book = readXlsxWorkbook(
      buildXlsx({
        sheets: [
          {
            name: 'S',
            rows: [
              [
                'Emp No',
                'Names',
                'Job',
                'Start Date',
                'Salary',
                'YTD Taxable',
                'YTD PAYE',
              ],
              // Paid all year, but the sheet says nothing was earned.
              ['A1', 'Jane Banda', 'Clerk', '15/01/2020', '9000', '0', '0'],
              // A real total: nothing to say.
              ['A2', 'John Phiri', 'Clerk', '15/01/2020', '9000', '99000', '0'],
              // Starts in the first payroll month: zero is expected.
              ['A3', 'Mary Zulu', 'Clerk', '15/12/2026', '9000', '0', '0'],
              // Blank, and the bulk "treat blanks as K 0.00" is ticked.
              ['A4', 'Peter Tembo', 'Clerk', '15/01/2020', '9000', '', ''],
            ],
          },
        ],
      }),
    );
    const state = (month: string) => ({
      ...defaultState(book, memory),
      firstPayrollMonth: month,
      opening: {
        enabled: true,
        blanksAsZero: { openingTaxableIncome: true, openingPaye: true },
      },
    });
    const zeroWarnings = (month: string) =>
      preview(state(month), [], book).rows.map((row) =>
        row.issues
          .filter(
            (i) =>
              i.field === 'openingTaxableIncome' && i.severity === 'warning',
          )
          .map((i) => i.message),
      );
    const december = preview(state('2026-12'), [], book);
    expect(december.counts).toMatchObject({ create: 4, needsFixing: 0 });
    const warned = [
      [expect.stringContaining('their PAYE will be too low')],
      [],
      [],
      [expect.stringContaining('their PAYE will be too low')],
    ];
    expect(zeroWarnings('2026-12')).toEqual(warned);
    // A January start opens a new tax year: nothing was earned in it yet.
    expect(zeroWarnings('2027-01')).toEqual([[], [], [], []]);
  });
});

describe('employee count limit', () => {
  const blockers = (count: number) => {
    const book = readXlsxWorkbook(scaleWorkbook(count));
    return preview(
      { ...defaultState(book, memory), firstPayrollMonth: '2026-03' },
      [],
      book,
    ).blockers;
  };

  it('accepts exactly the limit and blocks one employee more', () => {
    expect(importLimits.employeesPerImport).toBe(300);
    expect(blockers(300)).toEqual([]);
    const over = blockers(301);
    expect(over.map((b) => b.code)).toEqual(['too-many-employees']);
    expect(over[0]!.message).toContain('301 employees');
  });
});

describe('existing employees', () => {
  const existing: ExistingEmployee = {
    id: '6a1d1c6a-0d3c-4a43-9b41-1cfdc1e0aa01',
    employeeNumber: 'EMP-002',
    givenName: 'Mwila',
    familyName: 'Tembo',
    status: 'active',
    version: '3',
    employment: {
      id: '6a1d1c6a-0d3c-4a43-9b41-1cfdc1e0aa02',
      startsOn: '2016-02-01',
      endsOn: null,
      version: '1',
    },
    salary: {
      id: '6a1d1c6a-0d3c-4a43-9b41-1cfdc1e0aa03',
      amount: '4000.00',
      startsOn: '2016-02-01',
      endsOn: null,
      version: '1',
    },
    detailsVersion: 2,
    details: {
      tpin: '',
      napsaNumber: '',
      nhimaNumber: '',
      nrc: '',
      email: '',
      bankName: 'Zanaco',
      accountName: '',
      accountNumber: '999',
      branchCode: '',
      bankCode: '',
      openingAsOf: '',
      openingTaxableIncome: '0.00',
      openingPaye: '0.00',
      openingNapsaEmployee: '0.00',
      openingNapsaEmployer: '0.00',
      openingNapsaEarnings: '0.00',
    },
  };

  it('defaults matches to skip and shows field differences with nothing ticked', () => {
    const row = preview(ready(), [existing]).rows[1]!;
    expect(row).toMatchObject({ status: 'skip', skipReason: 'existing' });
    expect(row.match).toMatchObject({
      employeeNumber: 'EMP-002',
      matchedBy: ['employeeNumber'],
      action: 'skip',
    });
    expect(
      row.match!.fields.find((f) => f.field === 'accountNumber'),
    ).toMatchObject({
      current: '999',
      incoming: '0001234568',
      selected: false,
      updatable: true,
    });
    expect(row.match!.fields.every((f) => !f.selected)).toBe(true);
  });

  it('updates only ticked fields and refuses an empty update', () => {
    const empty = preview(
      ready({ decisions: { '5': { action: 'update', fields: [] } } }),
      [existing],
    ).rows[1]!;
    expect(empty.status).toBe('needs-fixing');
    const state = ready({
      decisions: {
        '5': { action: 'update', fields: ['accountNumber', 'salary'] },
      },
    });
    const result = preview(state, [existing]);
    expect(result.rows[1]!.status).toBe('update');
    const plan = buildCommitPlan(companyId, result, [existing], state);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0]).toMatchObject({
      fields: ['salary', 'accountNumber'],
      salary: { amount: '4250.00', startsOn: '2026-12-01' },
      details: { accountNumber: '0001234568', bankName: 'Zanaco' },
    });
    expect(plan.updates[0]!.names).toBeUndefined();
  });

  it('locks salary and opening balances once payroll is finalized for that month', () => {
    const finalized = { ...existing, lastFinalizedPeriodEnd: '2026-12-31' };
    const state = ready({
      decisions: { '5': { action: 'update', fields: ['salary'] } },
    });
    const row = preview(state, [finalized]).rows[1]!;
    expect(row.status).toBe('needs-fixing');
    expect(row.issues[0]?.message).toContain('already finalized');
  });

  it('blocks rows whose keys point at different employees', () => {
    const nrc = preview(ready()).rows[1]!.values.nrc!;
    const other: ExistingEmployee = {
      ...existing,
      id: '6a1d1c6a-0d3c-4a43-9b41-1cfdc1e0aa09',
      employeeNumber: 'X-9',
      details: { ...existing.details!, nrc },
    };
    const row = preview(ready(), [existing, other]).rows[1]!;
    expect(row.status).toBe('needs-fixing');
    expect(row.issues.at(-1)?.message).toContain(
      '2 different existing employees',
    );
  });
});

describe('digest, commit plan and report', () => {
  it('changes when anything reviewed changes', () => {
    const state = ready();
    const p = preview(state);
    const digest = (s: ImportState, existing: ExistingEmployee[] = []) =>
      previewDigest({
        companyId,
        fileSha256: 'a'.repeat(64),
        state: s,
        existing,
        preview: preview(s, existing),
      });
    expect(digest(state)).toBe(
      previewDigest({
        companyId,
        fileSha256: 'a'.repeat(64),
        state,
        existing: [],
        preview: p,
      }),
    );
    expect(digest(ready({ skips: [4] }))).not.toBe(digest(state));
    expect(digest(ready({ firstPayrollMonth: '2027-01' }))).not.toBe(
      digest(state),
    );
  });

  it('builds domain records with salaries from the first payroll month', () => {
    const state = ready({
      opening: {
        enabled: true,
        blanksAsZero: { openingTaxableIncome: true, openingPaye: true },
      },
    });
    const plan = buildCommitPlan(companyId, preview(state), [], state);
    expect(plan.creates).toHaveLength(12);
    expect(plan.skipped).toEqual([{ row: 16, reason: 'Totals row' }]);
    const first = plan.creates[0]!;
    expect(first.salary.effectivePeriod.startsOn).toBe('2026-12-01');
    expect(first.salary.amount.minorUnits).toBe(400000n);
    expect(first.employment.effectivePeriod.startsOn).toBe('2015-01-01');
    expect(first.details).toMatchObject({
      openingAsOf: '2026-11-30',
      openingTaxableIncome: '0.00',
      nrc: '100000/10/1',
    });
    expect(plan.creates[1]!.details).toMatchObject({
      openingTaxableIncome: '42500.00',
      openingPaye: '8500.00',
    });
  });

  it('describes every row for the import report', () => {
    const lines = reportLines(preview(ready()));
    expect(lines[0]).toMatchObject({
      row: 4,
      employeeNumber: 'EMP-001',
      action: 'created',
    });
    expect(lines[0]!.automaticChanges).toContain('Split full name');
    expect(lines.at(-1)).toMatchObject({
      action: 'skipped',
      detail: 'Totals row',
    });
  });
});

describe('canonical digest input', () => {
  it('ignores object key order, as PostgreSQL jsonb reorders keys', async () => {
    const { canonicalJson } =
      await import('../src/modules/workforce/import/prepare.js');
    expect(
      canonicalJson({ b: 1, a: { d: [1, { f: 2, e: 3 }], c: null } }),
    ).toBe(canonicalJson({ a: { c: null, d: [1, { e: 3, f: 2 }] }, b: 1 }));
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}');
  });
});
