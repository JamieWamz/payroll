/*
 * Deterministic, FICTIONAL employee workbooks for import tests and timing.
 *
 * Every name is invented from a short built-in list, every NRC starts with
 * 999 (no real NRC uses that prefix in these fixtures) and every TPIN starts
 * with 999. Nothing here describes a real person or a real payroll.
 */
import { buildXlsx, serial, type FixtureCell } from './build-workbooks.js';

const givenNames = [
  'Chanda',
  'Mwila',
  'Natasha',
  'Bwalya',
  'Mutale',
  'Thandiwe',
  'Kabwe',
  'Lubasi',
  'Nalukui',
  'Chipo',
  'Musonda',
  'Mapalo',
  'Kondwani',
  'Luyando',
  'Taonga',
  'Chilufya',
];
const familyNames = [
  'Phiri',
  'Banda',
  'Mwanza',
  'Tembo',
  'Zulu',
  'Lungu',
  'Mulenga',
  'Sakala',
  'Daka',
  'Ngoma',
  'Chileshe',
  'Kunda',
  'Mumba',
  'Siame',
];
const titles = [
  'Teacher',
  'Bursar',
  'Driver',
  'Cook',
  'Shop Assistant',
  'Accounts Clerk',
  'Security Guard',
  'Storekeeper',
];
const banks = ['Fictional Bank A', 'Fictional Bank B', 'Fictional Bank C'];

const pad = (n: number, width: number) => String(n).padStart(width, '0');

/** Fictional NRC: 999xxx/yy/1, unique for i below 90,000. */
export const fictionalNrc = (i: number) =>
  `999${pad(i % 1000, 3)}/${pad(10 + Math.floor(i / 1000), 2)}/1`;
/** Fictional 10-digit TPIN starting 999, unique for i below 10,000,000. */
export const fictionalTpin = (i: number) => `999${pad(i, 7)}`;
export const scaleEmployeeNumber = (i: number) => `FX-${pad(i + 1, 4)}`;

export const scaleHeader = [
  'Employee No',
  'First Name',
  'Surname',
  'Job Title',
  'Start Date',
  'Basic Salary',
  'NRC No',
  'TPIN',
  'NAPSA No',
  'Bank Name',
  'Account No',
  'Branch Code',
] as const;

/**
 * One clean, valid row per fictional employee, with the date and money
 * formats a real export mixes. Start dates are always the 1st of a month
 * before 2026, so no row needs fixing.
 */
export function scaleRows(count: number, offset = 0): FixtureCell[][] {
  const rows: FixtureCell[][] = [[...scaleHeader]];
  for (let n = 0; n < count; n++) {
    const i = n + offset;
    const year = 2010 + (i % 15);
    const month = (i % 12) + 1;
    const startIso = `${year}-${pad(month, 2)}-01`;
    const basic = 3000 + ((i * 37) % 400) * 50;
    rows.push([
      scaleEmployeeNumber(i),
      givenNames[i % givenNames.length]!,
      familyNames[(i * 7) % familyNames.length]!,
      titles[i % titles.length]!,
      i % 2 ? { date: serial(startIso) } : `01/${pad(month, 2)}/${year}`,
      i % 3 === 0 ? `K${basic.toLocaleString('en-US')}.00` : { money: basic },
      fictionalNrc(i),
      fictionalTpin(i),
      `999${pad(i, 6)}`,
      banks[i % banks.length]!,
      `99${pad(i, 8)}`,
      pad(i % 90, 3),
    ]);
  }
  return rows;
}

/** A single-sheet workbook of `count` fictional employees. */
export function scaleWorkbook(count: number, offset = 0): Uint8Array {
  return buildXlsx({
    sheets: [{ name: 'Employees', rows: scaleRows(count, offset) }],
  });
}

export type EdgeOutcome =
  | { readonly status: 'create'; readonly note?: string }
  | { readonly status: 'skip'; readonly reason: 'existing' | 'total-row' }
  | { readonly status: 'needs-fixing'; readonly field?: string };

export interface EdgeCase {
  readonly key: string;
  readonly description: string;
  /** Null for a blank row, which the preview leaves out. */
  readonly cells: readonly FixtureCell[] | null;
  readonly expect?: EdgeOutcome;
  /** Cleaned values the preview must show for this row. */
  readonly values?: Readonly<Record<string, string>>;
  /** Change rules that must be listed for this row. */
  readonly rules?: readonly string[];
  /** Text that must appear in one of this row's issues. */
  readonly issue?: string;
  readonly warning?: string;
}

export const edgeHeader = [
  'Emp No',
  'Full Name ',
  'nrc no',
  'TPIN',
  'JOB TITLE',
  'date joined',
  'Basic Pay',
  'Shoe Size',
  'Comments',
] as const;

/** An employee number the edge-case test creates before uploading. */
export const existingEmployeeNumber = 'FX-0900';

const row = (
  number: FixtureCell,
  name: FixtureCell,
  nrc: FixtureCell,
  tpin: FixtureCell,
  title: FixtureCell,
  start: FixtureCell,
  salary: FixtureCell,
  extra: FixtureCell[] = ['', ''],
): FixtureCell[] => [number, name, nrc, tpin, title, start, salary, ...extra];

const blank: EdgeCase = {
  key: 'blank',
  description: 'Blank row (left out of the preview)',
  cells: null,
};

/**
 * The messy shapes real payroll workbooks have. The first payroll month for
 * this sheet is March 2026.
 */
export const edgeCases: readonly EdgeCase[] = [
  {
    key: 'baseline',
    description: 'A clean row',
    cells: row(
      'FX-0001',
      'Chanda Phiri',
      '999001/11/1',
      '9990000001',
      'Teacher',
      { date: serial('2020-01-01') },
      12500,
    ),
    expect: { status: 'create' },
    values: { startsOn: '2020-01-01', salary: '12500.00' },
  },
  {
    key: 'money-k-prefix',
    description: 'Salary written as K12,500.00',
    cells: row(
      'FX-0002',
      'Mwila Banda',
      '999002/11/1',
      '9990000002',
      'Bursar',
      '01/02/2021',
      'K12,500.00',
    ),
    expect: { status: 'create' },
    values: { salary: '12500.00' },
    rules: ['money-format'],
  },
  {
    key: 'money-space-thousands',
    description: 'Salary written as 12 500',
    cells: row(
      'FX-0003',
      'Natasha Mwanza',
      '999003/11/1',
      '9990000003',
      'Driver',
      '01/02/2021',
      '12 500',
    ),
    expect: { status: 'create' },
    values: { salary: '12500.00' },
    rules: ['money-format'],
  },
  {
    key: 'money-zmw-prefix',
    description: 'Salary written as ZMW 12,500',
    cells: row(
      'FX-0004',
      'Bwalya Tembo',
      '999004/11/1',
      '9990000004',
      'Cook',
      '01/02/2021',
      'ZMW 12,500',
    ),
    expect: { status: 'create' },
    values: { salary: '12500.00' },
    rules: ['money-format'],
  },
  {
    key: 'money-slash-dash',
    description: 'Salary written as 12,500/- (whole kwacha)',
    cells: row(
      'FX-0005',
      'Mutale Zulu',
      '999005/11/1',
      '9990000005',
      'Cook',
      '01/02/2021',
      '12,500/-',
    ),
    expect: { status: 'create' },
    values: { salary: '12500.00' },
    rules: ['money-format'],
  },
  {
    key: 'date-long-text',
    description: 'Start date written as 1 March 2026',
    cells: row(
      'FX-0006',
      'Thandiwe Lungu',
      '999006/11/1',
      '9990000006',
      'Teacher',
      '1 March 2026',
      5000,
    ),
    expect: { status: 'create' },
    values: { startsOn: '2026-03-01' },
    rules: ['date-format'],
  },
  {
    key: 'date-slashes',
    description: 'Start date written as 01/03/2026 (day first)',
    cells: row(
      'FX-0007',
      'Kabwe Mulenga',
      '999007/11/1',
      '9990000007',
      'Teacher',
      '01/03/2026',
      5000,
    ),
    expect: { status: 'create' },
    values: { startsOn: '2026-03-01' },
    rules: ['date-format'],
  },
  {
    key: 'date-serial-number',
    description: 'Start date stored as a plain Excel serial number',
    cells: row(
      'FX-0008',
      'Lubasi Sakala',
      '999008/11/1',
      '9990000008',
      'Teacher',
      serial('2019-06-01'),
      5000,
    ),
    expect: { status: 'create' },
    values: { startsOn: '2019-06-01' },
    rules: ['excel-date'],
  },
  {
    key: 'mid-month-text',
    description: 'Mid-month starter, 15/03/2026',
    cells: row(
      'FX-0009',
      'Nalukui Daka',
      '999009/11/1',
      '9990000009',
      'Storekeeper',
      '15/03/2026',
      6000,
    ),
    expect: { status: 'create', note: 'mid-month' },
    values: { startsOn: '2026-03-15' },
    warning: 'partway through your first payroll month',
  },
  {
    key: 'mid-month-date-cell',
    description: 'Mid-month starter, a date cell for 20 March 2026',
    cells: row(
      'FX-0010',
      'Chipo Ngoma',
      '999010/11/1',
      '9990000010',
      'Storekeeper',
      { date: serial('2026-03-20') },
      6000,
    ),
    expect: { status: 'create', note: 'mid-month' },
    values: { startsOn: '2026-03-20' },
    warning: 'partway through your first payroll month',
  },
  blank,
  {
    key: 'missing-tpin',
    description: 'TPIN left blank',
    cells: row(
      'FX-0011',
      'Musonda Chileshe',
      '999011/11/1',
      null,
      'Driver',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'create' },
    warning: 'TPIN is missing',
  },
  {
    key: 'nrc-no-slashes',
    description: 'NRC typed without slashes',
    cells: row(
      'FX-0012',
      'Mapalo Kunda',
      '999012111',
      '9990000012',
      'Driver',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'create' },
    values: { nrc: '999012/11/1' },
    rules: ['identifier-separators'],
  },
  {
    key: 'nrc-spaced-slashes',
    description: 'NRC with spaces around the slashes',
    cells: row(
      'FX-0013',
      'Kondwani Mumba',
      '999013 / 11 / 1',
      '9990000013',
      'Driver',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'create' },
    values: { nrc: '999013/11/1' },
    rules: ['identifier-separators'],
  },
  {
    key: 'trailing-spaces',
    description: 'Trailing and doubled spaces in text',
    cells: row(
      'FX-0014 ',
      '  Luyando   Siame ',
      '999014/11/1',
      '999-000-0014',
      'Accounts  Clerk   ',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'create' },
    values: {
      employeeNumber: 'FX-0014',
      positionTitle: 'Accounts Clerk',
      givenName: 'Luyando',
      familyName: 'Siame',
      tpin: '9990000014',
    },
    rules: ['spaces', 'identifier-separators'],
  },
  {
    key: 'duplicate-first',
    description: 'First of two rows with the same employee number',
    cells: row(
      'FX-0020',
      'Taonga Phiri',
      '999020/11/1',
      '9990000020',
      'Teacher',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'create' },
  },
  {
    key: 'duplicate-second',
    description: 'Same employee number as an earlier row, lower case',
    cells: row(
      'fx-0020',
      'Chilufya Banda',
      '999021/11/1',
      '9990000021',
      'Teacher',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'needs-fixing', field: 'employeeNumber' },
    issue: 'Same Employee number as row',
  },
  {
    key: 'duplicate-nrc',
    description: 'Same NRC as an earlier row',
    cells: row(
      'FX-0022',
      'Chanda Mwanza',
      '999020/11/1',
      '9990000022',
      'Teacher',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'needs-fixing', field: 'nrc' },
    issue: 'Same NRC number as row',
  },
  {
    key: 'existing-employee',
    description: 'Employee number already in ZamPayroll',
    cells: row(
      existingEmployeeNumber,
      'Mwila Tembo',
      '999900/11/1',
      '9990000900',
      'Teacher',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'skip', reason: 'existing' },
  },
  {
    key: 'zero-salary',
    description: 'Salary of zero',
    cells: row(
      'FX-0030',
      'Natasha Zulu',
      '999030/11/1',
      '9990000030',
      'Cook',
      '01/02/2021',
      0,
    ),
    expect: { status: 'needs-fixing', field: 'salary' },
    issue: 'more than zero',
  },
  {
    key: 'negative-salary',
    description: 'Negative salary',
    cells: row(
      'FX-0031',
      'Bwalya Lungu',
      '999031/11/1',
      '9990000031',
      'Cook',
      '01/02/2021',
      '-5000',
    ),
    expect: { status: 'needs-fixing', field: 'salary' },
    issue: "can't be negative",
  },
  {
    key: 'bracket-salary',
    description: 'Salary in accounting brackets',
    cells: row(
      'FX-0032',
      'Mutale Mulenga',
      '999032/11/1',
      '9990000032',
      'Cook',
      '01/02/2021',
      '(5,000.00)',
    ),
    expect: { status: 'needs-fixing', field: 'salary' },
    issue: "can't be negative",
  },
  {
    key: 'over-precise-salary',
    description: 'Salary with three decimal places',
    cells: row(
      'FX-0033',
      'Thandiwe Sakala',
      '999033/11/1',
      '9990000033',
      'Cook',
      '01/02/2021',
      '4500.505',
    ),
    expect: { status: 'needs-fixing', field: 'salary' },
    issue: 'more than 2 decimal places',
  },
  {
    key: 'comma-decimal-salary',
    description: 'Salary that could be 12.50 or 1,250',
    cells: row(
      'FX-0034',
      'Kabwe Daka',
      '999034/11/1',
      '9990000034',
      'Cook',
      '01/02/2021',
      '12,50',
    ),
    expect: { status: 'needs-fixing', field: 'salary' },
    issue: 'Check the commas',
  },
  {
    key: 'missing-salary',
    description: 'No salary',
    cells: row(
      'FX-0035',
      'Lubasi Ngoma',
      '999035/11/1',
      '9990000035',
      'Cook',
      '01/02/2021',
      null,
    ),
    expect: { status: 'needs-fixing', field: 'salary' },
    issue: 'Monthly basic salary is missing',
  },
  {
    key: 'impossible-date',
    description: 'Start date 31/02/2026',
    cells: row(
      'FX-0036',
      'Nalukui Chileshe',
      '999036/11/1',
      '9990000036',
      'Cook',
      '31/02/2026',
      4500,
    ),
    expect: { status: 'needs-fixing', field: 'startsOn' },
    issue: "isn't a real calendar date",
  },
  {
    key: 'unreadable-date',
    description: 'Start date written in words',
    cells: row(
      'FX-0037',
      'Chipo Kunda',
      '999037/11/1',
      '9990000037',
      'Cook',
      'start of term',
      4500,
    ),
    expect: { status: 'needs-fixing', field: 'startsOn' },
    issue: "couldn't read this date",
  },
  {
    key: 'short-tpin',
    description: 'TPIN with nine digits',
    cells: row(
      'FX-0038',
      'Musonda Mumba',
      '999038/11/1',
      '999000038',
      'Cook',
      '01/02/2021',
      4500,
    ),
    expect: { status: 'needs-fixing', field: 'tpin' },
    issue: 'TPIN must have 10 digits',
  },
  blank,
  blank,
  {
    key: 'totals',
    description: 'Totals row',
    cells: ['', 'TOTAL', '', '', '', '', { money: 99999 }],
    expect: { status: 'skip', reason: 'total-row' },
  },
];

/** Sheet row number (1-based) of the first data row in the edge workbook. */
export const edgeFirstDataRow = 4;

export const edgeRowNumber = (key: string) => {
  const index = edgeCases.findIndex((e) => e.key === key);
  if (index < 0) throw new Error(`Unknown edge case ${key}`);
  return edgeFirstDataRow + index;
};

/**
 * Edge-case workbook: a title row, a blank row, mixed-case headers with
 * synonyms and trailing spaces, two unknown columns, then the cases above.
 */
export function edgeCaseWorkbook(): Uint8Array {
  return buildXlsx({
    sheets: [
      {
        name: 'Payroll March 2026',
        rows: [
          ['Fictional Traders Ltd payroll, March 2026 (FICTIONAL TEST DATA)'],
          [],
          [...edgeHeader],
          ...edgeCases.map((edge) => (edge.cells ? [...edge.cells] : [])),
        ],
        merges: ['A1:I1'],
      },
    ],
  });
}
