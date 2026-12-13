// Bank payment templates (ADR 0036): shapes shared by the screens.

export const canonicalFields = {
  beneficiaryName: 'Beneficiary name',
  accountNumber: 'Account number',
  bankName: 'Bank name',
  bankCode: 'Bank code',
  branchCode: 'Branch or sort code',
  amount: 'Amount',
  currency: 'Currency',
  reference: 'Payment reference',
  paymentDate: 'Payment date',
  employeeNumber: 'Employee number',
} as const;
export type CanonicalField = keyof typeof canonicalFields;
export const mandatoryFields: readonly CanonicalField[] = [
  'beneficiaryName',
  'accountNumber',
  'amount',
  'reference',
];

export type ColumnSource =
  | { kind: 'field'; field: CanonicalField }
  | { kind: 'blank' }
  | { kind: 'fixed'; value: string }
  | { kind: 'company'; key: string; label: string };

export interface FormatColumn {
  header: string;
  source: ColumnSource;
  required: boolean;
  maxLength?: number;
  characters?: 'any' | 'digits' | 'alphanumeric';
}

export interface Definition {
  delimiter: ',' | ';';
  encoding: 'utf-8' | 'utf-8-bom';
  lineEnding: 'crlf' | 'lf';
  headerRow: boolean;
  quoting: 'as_needed' | 'all';
  amount: { style: 'decimal' | 'minor_units'; decimalSeparator: '.' | ',' };
  dateFormat: string;
  columns: FormatColumn[];
}

export type FormatStatus =
  'unverified' | 'structurally_validated' | 'bank_tested' | 'deprecated';

export const statusLabels: Record<FormatStatus, string> = {
  unverified: 'Unverified',
  structurally_validated: 'Structurally validated',
  bank_tested: 'Bank tested',
  deprecated: 'Deprecated',
};
export const statusTones: Record<
  FormatStatus,
  'neutral' | 'info' | 'success' | 'warning'
> = {
  unverified: 'warning',
  structurally_validated: 'info',
  bank_tested: 'success',
  deprecated: 'neutral',
};

export interface LibraryFormat {
  id: string;
  formatKey: string;
  version: number;
  bankName: string;
  productName: string;
  origin: 'zampayroll' | 'customer_submission';
  status: FormatStatus;
  definition: Definition;
}

export interface Configuration {
  id: string;
  lineageId: string;
  version: number;
  name: string;
  bankName: string;
  formatId: string | null;
  submissionId: string | null;
  status: FormatStatus;
  definition: Definition;
  companyValues: Record<string, string>;
  bankTestReference: string | null;
  bankTestedAt: string | null;
  createdAt: string;
  exports: number;
}

export interface Submission {
  id: string;
  bankName: string;
  productName: string;
  reviewStatus: 'pending' | 'approved' | 'rejected';
  reviewNote: string | null;
}

export interface BankPaymentLibrary {
  banks: string[];
  libraryBank: string;
  formats: LibraryFormat[];
  configurations: Configuration[];
  submissions: Submission[];
}

export interface Analysis {
  encoding: Definition['encoding'];
  delimiter: Definition['delimiter'];
  headerRow: boolean;
  sampleRows: number;
  columns: {
    index: number;
    header: string;
    duplicateHeader: boolean;
    shape: string;
    suggestion: { field?: CanonicalField; confidence: string; reason: string };
  }[];
  issues: { severity: 'error' | 'warning'; message: string }[];
  definition: Definition;
}

export interface Issue {
  severity: 'error' | 'warning';
  message: string;
}

export interface PaymentFilePreview {
  run: { id: string; code: string };
  configuration: {
    id: string;
    name: string;
    bankName: string;
    version: number;
    status: FormatStatus;
  };
  format: { productName: string; version: number; status: FormatStatus } | null;
  currency: 'ZMW';
  employees: number;
  paymentCount: number;
  excludedCount: number;
  total: string;
  excluded: {
    employeeNumber: string;
    employeeName: string;
    amount: string;
    reasons: string[];
  }[];
  errors: string[];
  warnings: string[];
  reconciliation: {
    status: 'balanced' | 'balanced_with_exclusions' | 'failed' | 'not_run';
    approvedNetPay: string;
    fileTotal: string;
    excludedTotal: string;
    problems: string[];
  };
  canDownload: boolean;
  requiresAcknowledgement: boolean;
}

export const shapeLabels: Record<string, string> = {
  empty: 'No sample values',
  digits: 'Numbers',
  digits_leading_zero: 'Numbers with leading zeros',
  amount_dot: 'Amounts (2500.00)',
  amount_comma: 'Amounts (2500,00)',
  date: 'Dates',
  currency_code: 'Currency codes',
  text: 'Text',
};

export const dateFormats = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'DD-MM-YYYY',
  'YYYYMMDD',
  'MM/DD/YYYY',
] as const;
