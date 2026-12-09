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

export interface RowIssue {
  field?: RowField;
  severity: 'error' | 'warning';
  message: string;
}

export interface RowChange {
  field?: RowField;
  from: string;
  to: string;
  rule: string;
}

export interface FieldDiff {
  field: RowField;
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
  issues: RowIssue[];
  changes: RowChange[];
  edited: RowField[];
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
  suggestion?: {
    field: ImportField;
    confidence: 'high' | 'medium' | 'low';
    reason: 'saved' | 'exact' | 'similar' | 'typo' | 'content';
  };
  note?: 'gross' | 'net' | 'allowance' | 'deduction-amount' | 'row-number';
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
  decisions: Record<string, { action: 'skip' | 'update'; fields: RowField[] }>;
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
  dateOrder?: 'dmy' | 'mdy';
  nameOrder?: ImportState['nameOrder'];
  employeeNumberSource?: ImportState['employeeNumberSource'];
  firstPayrollMonth?: string;
  opening?: ImportState['opening'];
  fixes?: { row: number; field: RowField; value: string | null }[];
  skips?: number[];
  decisions?: { row: number; action: 'skip' | 'update'; fields: RowField[] }[];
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
    'Gross pay includes allowances. Choose your basic salary column instead.',
  net: 'Net pay is calculated by ZamPayroll, so it is not imported.',
  allowance:
    'Allowances are not imported yet. Add them in each employee profile.',
  'deduction-amount':
    'Monthly deduction amounts are calculated by ZamPayroll, so they are not imported.',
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

/** A sensible default first payroll month: next month in Zambia's calendar. */
export function nextMonth(now = new Date()): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lusaka',
  }).format(now);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  return month === 12
    ? `${year + 1}-01`
    : `${year}-${String(month + 1).padStart(2, '0')}`;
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
