// Types and plain helpers for the employee import wizard. The API is
// authoritative: it parses, cleans and validates; this module only shapes
// what the browser shows and sends.

export type ImportField =
  | 'employeeNumber'
  | 'fullName'
  | 'givenName'
  | 'familyName'
  | 'positionTitle'
  | 'startsOn'
  | 'salary'
  | 'nrc'
  | 'tpin'
  | 'napsaNumber'
  | 'nhimaNumber'
  | 'email'
  | 'bankName'
  | 'accountName'
  | 'accountNumber'
  | 'branchCode'
  | 'bankCode'
  | 'openingTaxableIncome'
  | 'openingPaye';

export type RowField = Exclude<ImportField, 'fullName'>;

export interface FieldDefinition {
  key: ImportField;
  label: string;
  group: 'person' | 'job' | 'statutory' | 'bank' | 'opening';
}

export type PayItemKind = 'allowance' | 'deduction';

/** A column imported as a monthly pay item (ADR 0038). */
export interface PayItemColumn {
  kind: PayItemKind;
  code: string;
  name: string;
}

/** One person's amount for a pay item column. */
export interface RowPayItem extends PayItemColumn {
  column: number;
  amount: string;
  display: string;
}

/** A field an update may touch: a row field or `payItem:<kind>:<code>`. */
export type DecisionField = RowField | `payItem:${PayItemKind}:${string}`;

export interface RowIssue {
  field?: RowField;
  /** The pay item column, for a problem with a pay item amount. */
  column?: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface RowChange {
  field?: RowField;
  column?: number;
  from: string;
  to: string;
  rule: string;
}

export interface FieldDiff {
  field: DecisionField;
  label: string;
  current: string;
  incoming: string;
  selected: boolean;
  updatable: boolean;
  reason?: string;
}

export interface PreviewRow {
  row: number;
  status: 'create' | 'update' | 'skip' | 'needs-fixing';
  skipReason?: 'user' | 'total-row' | 'existing';
  values: Partial<Record<RowField, string>>;
  display: Partial<Record<RowField, string>>;
  payItems: RowPayItem[];
  issues: RowIssue[];
  changes: RowChange[];
  /** Edited fields, and `payItem:<column>` for pay item amounts. */
  edited: string[];
  match?: {
    employeeId: string;
    employeeNumber: string;
    name: string;
    matchedBy: ('employeeNumber' | 'nrc' | 'tpin')[];
    action: 'skip' | 'update';
    fields: FieldDiff[];
  };
}

export interface PreviewColumn {
  index: number;
  letter: string;
  header: string;
  field: ImportField | null;
  payItem?: PayItemColumn;
  suggestion?: {
    field: ImportField;
    confidence: 'high' | 'medium' | 'low';
    reason: 'saved' | 'exact' | 'similar' | 'typo' | 'content';
  };
  note?:
    | 'gross'
    | 'net'
    | 'total'
    | 'allowance'
    | 'deduction'
    | 'varies'
    | 'deduction-amount'
    | 'row-number';
  samples: string[];
}

export interface Blocker {
  code:
    | 'missing-columns'
    | 'employee-number-source'
    | 'date-order'
    | 'first-payroll-month'
    | 'opening-columns'
    | 'too-many-employees'
    | 'sheet-too-long'
    | 'sheet-too-wide'
    | 'nothing-to-import';
  message: string;
}

export interface ImportState {
  sheet: number;
  headerRow: number;
  mapping: (ImportField | null)[];
  payItems?: (PayItemColumn | null)[];
  dateOrder?: 'dmy' | 'mdy';
  nameOrder: 'auto' | 'surname-first' | 'surname-last';
  employeeNumberSource: 'column' | 'nrc' | 'generate';
  firstPayrollMonth?: string;
  opening: {
    enabled: boolean;
    blanksAsZero: { openingTaxableIncome: boolean; openingPaye: boolean };
  };
  fixes: Record<string, string>;
  skips: number[];
  decisions: Record<
    string,
    { action: 'skip' | 'update'; fields: DecisionField[] }
  >;
}

export interface Draft {
  draftId: string;
  revision: number;
  fileName: string;
  kind: 'xlsx' | 'csv' | 'docx' | 'pdf';
  sheets: { index: number; name: string; hidden: boolean; rows: number }[];
  sheetPreview: string[][];
  state: ImportState;
  fields: FieldDefinition[];
  limits: { employeesPerImport: number };
  preview: {
    columns: PreviewColumn[];
    rows: PreviewRow[];
    blockers: Blocker[];
    counts: {
      rows: number;
      create: number;
      update: number;
      skip: number;
      needsFixing: number;
      warnings: number;
      changes: number;
    };
    openingAsOf?: string;
    dateOrderEvidence: { dayFirst: boolean; monthFirst: boolean };
  };
  previewDigest: string;
}

export interface CommitResult {
  batchId: string;
  version: number;
  created: number;
  updated: number;
  skipped: number;
}

export interface ImportBatch {
  id: string;
  status: 'committed' | 'reverted';
  fileName: string;
  committedAt: string;
  created: number;
  updated: number;
  skipped: number;
  version: number;
  undoAvailable: boolean;
}

export interface DraftPatch {
  sheet?: number;
  headerRow?: number;
  mapping?: (ImportField | null)[];
  payItems?: (PayItemColumn | null)[];
  dateOrder?: 'dmy' | 'mdy';
  nameOrder?: ImportState['nameOrder'];
  employeeNumberSource?: ImportState['employeeNumberSource'];
  firstPayrollMonth?: string;
  opening?: ImportState['opening'];
  /** `field` is a row field, or `payItem:<column>` for a pay item amount. */
  fixes?: { row: number; field: string; value: string | null }[];
  skips?: number[];
  decisions?: {
    row: number;
    action: 'skip' | 'update';
    fields: DecisionField[];
  }[];
}

export type WizardStep =
  'upload' | 'sheet' | 'columns' | 'setup' | 'review' | 'confirm' | 'done';

export const wizardSteps: readonly { key: WizardStep; label: string }[] = [
  { key: 'upload', label: 'Upload' },
  { key: 'sheet', label: 'Sheet' },
  { key: 'columns', label: 'Columns' },
  { key: 'setup', label: 'Payroll start' },
  { key: 'review', label: 'Review' },
  { key: 'confirm', label: 'Import' },
];

/** Which step fixes each blocker. */
export const blockerStep: Readonly<Record<Blocker['code'], WizardStep>> = {
  'missing-columns': 'columns',
  'employee-number-source': 'columns',
  'date-order': 'columns',
  'first-payroll-month': 'setup',
  'opening-columns': 'setup',
  'too-many-employees': 'review',
  'sheet-too-long': 'sheet',
  'sheet-too-wide': 'sheet',
  'nothing-to-import': 'review',
};

export const columnBlockers: readonly Blocker['code'][] = [
  'missing-columns',
  'employee-number-source',
  'date-order',
];

export const reasonText: Readonly<
  Record<NonNullable<PreviewColumn['suggestion']>['reason'], string>
> = {
  saved: 'Used last time',
  exact: 'Matched heading',
  similar: 'Similar heading',
  typo: 'Close spelling',
  content: 'Guessed from values',
};

export const noteText: Readonly<
  Record<NonNullable<PreviewColumn['note']>, string>
> = {
  gross:
    'Gross pay includes allowances, so it is not imported. We use it to check that no allowance column is missed.',
  net: 'Net pay is calculated by ZamPayroll, so it is not imported.',
  total: 'A total or a balance, so it is not imported.',
  allowance:
    'Looks like an allowance paid every month. Choose "Monthly allowance" to import it.',
  deduction:
    'Looks like a deduction taken every month. Choose "Monthly deduction" to import it.',
  varies:
    'Changes from month to month, so it is not imported. Add it as a one-off amount in each payroll.',
  'deduction-amount':
    'PAYE, NAPSA and NHIMA are worked out by ZamPayroll, so they are not imported.',
  'row-number': 'A row count, not an employee number, so it is not imported.',
};

export const statusText: Readonly<Record<PreviewRow['status'], string>> = {
  create: 'Ready',
  update: 'Will update',
  skip: 'Skipped',
  'needs-fixing': 'Needs fixing',
};

export const skipText: Readonly<
  Record<NonNullable<PreviewRow['skipReason']>, string>
> = {
  user: 'Skipped by you',
  'total-row': 'Totals row',
  existing: 'Already in ZamPayroll',
};

export const ruleText: Readonly<Record<string, string>> = {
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

/** Fields shown and editable on a review card, in reading order. */
export const reviewFields: readonly RowField[] = [
  'employeeNumber',
  'givenName',
  'familyName',
  'positionTitle',
  'startsOn',
  'salary',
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
  'openingTaxableIncome',
  'openingPaye',
];

export const rowFieldLabel = (
  fields: readonly FieldDefinition[],
  field: RowField,
) => fields.find((f) => f.key === field)?.label ?? field;

export const rowName = (row: PreviewRow) =>
  [row.values.givenName, row.values.familyName].filter(Boolean).join(' ') ||
  row.match?.name ||
  `Row ${row.row}`;

export function firstBlockedStep(draft: Draft): WizardStep | undefined {
  const blocker = draft.preview.blockers[0];
  return blocker ? blockerStep[blocker.code] : undefined;
}

/**
 * The default first payroll month: this month in Zambia's calendar. Most
 * businesses set up before payday, so this month is the one they pay next.
 */
export function thisMonth(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lusaka' })
    .format(now)
    .slice(0, 7);
}

/** The last day of a YYYY-MM month, as YYYY-MM-DD. */
export function monthEnd(month: string): string {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

export interface RulesPeriod {
  effectiveFrom: string;
  effectiveTo: string | null;
}

/** Whether one set of rules covers the whole month (inclusive dates). */
export function rulesCoverMonth(
  month: string,
  periods: readonly RulesPeriod[],
): boolean {
  const start = `${month}-01`;
  const end = monthEnd(month);
  return periods.some(
    (p) =>
      p.effectiveFrom <= start &&
      (p.effectiveTo === null || p.effectiveTo >= end),
  );
}

/** Numbers payroll approval needs for everyone in a run. */
export const payrollNumberFields = [
  ['tpin', 'TPIN'],
  ['napsaNumber', 'NAPSA number'],
  ['nhimaNumber', 'NHIMA number'],
] as const;

/** "TPIN", "TPIN and NHIMA number", "TPIN, NAPSA number or NHIMA number". */
export function listLabels(
  labels: readonly string[],
  conjunction: 'and' | 'or' = 'and',
): string {
  return labels.length < 2
    ? (labels[0] ?? '')
    : `${labels.slice(0, -1).join(', ')} ${conjunction} ${labels.at(-1)}`;
}

export function monthLabel(month: string): string {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, number - 1, 1)));
}

export function dateLabel(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

/** The fix and "edited" key for a pay item amount in one column. */
export const payItemFixKey = (column: number) => `payItem:${column}`;

/** "Housing Allow." → HOUSING_ALLOW, as the API derives codes. */
export function codeFromHeader(header: string): string {
  const words = header
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  let code = '';
  for (const word of words) {
    const next = code ? `${code}_${word}` : word;
    if (next.length > 32) break;
    code = next;
  }
  return code || (words[0] ?? '').slice(0, 32) || 'PAY_ITEM';
}

/** What each kind of pay item is called on screen. */
export const payItemKindLabel: Readonly<Record<PayItemKind, string>> = {
  allowance: 'Monthly allowance',
  deduction: 'Monthly deduction',
};

/**
 * Whether the sheet looks like a payroll, not just a staff list: it has pay
 * items, or gross, net, total or statutory columns ZamPayroll fills each
 * month. Only then is keeping its layout offered (ADR 0038).
 */
export function hasPayrollAmounts(draft: Draft): boolean {
  return draft.preview.columns.some(
    (c) =>
      !c.field &&
      (c.payItem !== undefined ||
        c.note === 'gross' ||
        c.note === 'net' ||
        c.note === 'total' ||
        c.note === 'deduction-amount'),
  );
}
