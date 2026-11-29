export const importFieldKeys = [
  'employeeNumber',
  'fullName',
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
] as const;

export type ImportField = (typeof importFieldKeys)[number];

export type ImportFieldGroup =
  'person' | 'job' | 'statutory' | 'bank' | 'opening';

export interface ImportFieldDefinition {
  readonly key: ImportField;
  readonly label: string;
  readonly group: ImportFieldGroup;
}

export const importFields: readonly ImportFieldDefinition[] = Object.freeze([
  { key: 'employeeNumber', label: 'Employee number', group: 'person' },
  { key: 'fullName', label: 'Full name (we split it)', group: 'person' },
  { key: 'givenName', label: 'First name(s)', group: 'person' },
  { key: 'familyName', label: 'Surname', group: 'person' },
  { key: 'positionTitle', label: 'Job title', group: 'job' },
  { key: 'startsOn', label: 'Start date', group: 'job' },
  { key: 'salary', label: 'Monthly basic salary (ZMW)', group: 'job' },
  { key: 'nrc', label: 'NRC number', group: 'statutory' },
  { key: 'tpin', label: 'TPIN', group: 'statutory' },
  { key: 'napsaNumber', label: 'NAPSA number', group: 'statutory' },
  { key: 'nhimaNumber', label: 'NHIMA number', group: 'statutory' },
  { key: 'email', label: 'Email', group: 'person' },
  { key: 'bankName', label: 'Bank name', group: 'bank' },
  { key: 'accountName', label: 'Account name', group: 'bank' },
  { key: 'accountNumber', label: 'Account number', group: 'bank' },
  { key: 'branchCode', label: 'Branch code', group: 'bank' },
  { key: 'bankCode', label: 'Bank code', group: 'bank' },
  {
    key: 'openingTaxableIncome',
    label: 'Taxable income so far this year (ZMW)',
    group: 'opening',
  },
  {
    key: 'openingPaye',
    label: 'PAYE paid so far this year (ZMW)',
    group: 'opening',
  },
]);

export const fieldLabel = (field: string) =>
  importFields.find((f) => f.key === field)?.label ?? field;

/** Payroll-detail fields stored in app.employee_payroll_details. */
export const detailFields = [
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
] as const;
export type DetailField = (typeof detailFields)[number];

/** Fields an import may update on an existing employee, only when ticked. */
export const updatableFields = [
  'givenName',
  'familyName',
  'salary',
  ...detailFields,
  'openingTaxableIncome',
  'openingPaye',
] as const;
export type UpdatableField = (typeof updatableFields)[number];

export const isImportField = (value: string): value is ImportField =>
  (importFieldKeys as readonly string[]).includes(value);
