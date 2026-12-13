import { z } from 'zod';

/**
 * Bank payment file structure (ADR 0036). A definition says how each column
 * of a bank's CSV is filled. It holds structure only: column headings,
 * mappings and formatting rules. Company-specific values (a debit account,
 * a customer code) are never part of it; they live in the company
 * configuration's own `company_values`.
 */

/** The canonical payment: what ZamPayroll pays, independent of any layout. */
export const canonicalFields = [
  'beneficiaryName',
  'accountNumber',
  'bankName',
  'bankCode',
  'branchCode',
  'amount',
  'currency',
  'reference',
  'paymentDate',
  'employeeNumber',
] as const;
export type CanonicalField = (typeof canonicalFields)[number];

export const canonicalFieldLabels: Readonly<Record<CanonicalField, string>> = {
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
};

/** Every usable layout must carry these, each exactly once. */
export const mandatoryFields: readonly CanonicalField[] = [
  'beneficiaryName',
  'accountNumber',
  'amount',
  'reference',
];

export const dateFormats = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'DD-MM-YYYY',
  'YYYYMMDD',
  'MM/DD/YYYY',
] as const;
export type DateFormat = (typeof dateFormats)[number];

export const formatStatuses = [
  'unverified',
  'structurally_validated',
  'bank_tested',
  'deprecated',
] as const;
export type FormatStatus = (typeof formatStatuses)[number];

/** Text a spreadsheet would run as a formula, or that breaks a CSV line. */
export function unsafeCellText(value: string): boolean {
  return /^[=+\-@\t\r]/u.test(value) || /\p{Cc}/u.test(value);
}

const cellText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !unsafeCellText(value), {
      message: 'Text cannot start with = + - @ or contain tabs or line breaks.',
    });

const slotKey = z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/);

export const columnSourceSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('field'), field: z.enum(canonicalFields) })
    .strict(),
  z.object({ kind: z.literal('blank') }).strict(),
  // Same text on every row, part of the shared structure (for example
  // "SALARY"). Account-like numbers belong in a company value instead.
  z
    .object({
      kind: z.literal('fixed'),
      value: cellText(60)
        .refine((value) => value.trim() !== '', 'Enter the fixed text.')
        .refine((value) => !/\d{5,}/.test(value), {
          message:
            'Fixed text cannot hold long numbers. Use a company value for account numbers.',
        }),
    })
    .strict(),
  // A value each company supplies once (for example its debit account).
  // The definition names the slot; the value never enters it.
  z
    .object({
      kind: z.literal('company'),
      key: slotKey,
      label: z.string().trim().min(1).max(60),
    })
    .strict(),
]);
export type ColumnSource = z.infer<typeof columnSourceSchema>;

export const columnSchema = z
  .object({
    header: cellText(100),
    source: columnSourceSchema,
    required: z.boolean(),
    maxLength: z.number().int().min(1).max(500).optional(),
    characters: z.enum(['any', 'digits', 'alphanumeric']).default('any'),
  })
  .strict();
export type BankFormatColumn = z.infer<typeof columnSchema>;

export const definitionSchema = z
  .object({
    delimiter: z.enum([',', ';']),
    encoding: z.enum(['utf-8', 'utf-8-bom']),
    lineEnding: z.enum(['crlf', 'lf']),
    headerRow: z.boolean(),
    quoting: z.enum(['as_needed', 'all']),
    amount: z
      .object({
        style: z.enum(['decimal', 'minor_units']),
        decimalSeparator: z.enum(['.', ',']),
      })
      .strict(),
    dateFormat: z.enum(dateFormats),
    columns: z.array(columnSchema).min(1).max(60),
  })
  .strict();
export type BankFormatDefinition = z.infer<typeof definitionSchema>;

export const companyValuesSchema = z.record(slotKey, cellText(100));
export type CompanyValues = z.infer<typeof companyValuesSchema>;

export interface DefinitionIssue {
  severity: 'error' | 'warning';
  message: string;
  column?: number;
}

/**
 * Rules a definition must meet before anything is saved: mandatory fields
 * mapped exactly once, separators that cannot collide, company slots that
 * are named once. `companyValues`, when given, must fill every slot.
 */
export function checkDefinition(
  definition: BankFormatDefinition,
  companyValues?: CompanyValues,
): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const counts = new Map<CanonicalField, number>();
  const slots = new Set<string>();
  definition.columns.forEach((column, index) => {
    const at = `Column ${index + 1}${column.header ? ` (${column.header})` : ''}`;
    if (column.source.kind === 'field')
      counts.set(
        column.source.field,
        (counts.get(column.source.field) ?? 0) + 1,
      );
    if (column.source.kind === 'company') {
      if (slots.has(column.source.key))
        issues.push({
          severity: 'error',
          column: index,
          message: `${at}: the company value "${column.source.label}" is used twice.`,
        });
      slots.add(column.source.key);
      const value = companyValues?.[column.source.key];
      if (companyValues && column.required && !value?.trim())
        issues.push({
          severity: 'error',
          column: index,
          message: `${at}: enter your company's ${column.source.label}.`,
        });
      if (value && column.maxLength && value.length > column.maxLength)
        issues.push({
          severity: 'error',
          column: index,
          message: `${at}: ${column.source.label} is longer than ${column.maxLength} characters.`,
        });
    }
    if (column.source.kind === 'blank' && column.required)
      issues.push({
        severity: 'error',
        column: index,
        message: `${at} is required by the bank but is left empty.`,
      });
    if (
      column.source.kind === 'field' &&
      column.source.field === 'amount' &&
      column.characters === 'digits' &&
      definition.amount.style === 'decimal'
    )
      issues.push({
        severity: 'error',
        column: index,
        message: `${at}: digits-only amounts need the "whole ngwee" amount style.`,
      });
  });
  for (const field of mandatoryFields) {
    const count = counts.get(field) ?? 0;
    if (count === 0)
      issues.push({
        severity: 'error',
        message: `Map a column to ${canonicalFieldLabels[field]}.`,
      });
  }
  for (const [field, count] of counts)
    if (count > 1)
      issues.push({
        severity: 'error',
        message: `${canonicalFieldLabels[field]} is mapped to ${count} columns. Map it once.`,
      });
  if (
    definition.amount.style === 'decimal' &&
    definition.amount.decimalSeparator === definition.delimiter
  )
    issues.push({
      severity: 'error',
      message:
        'The decimal separator is the same as the column separator. Use a semicolon-separated file for comma decimals.',
    });
  if (definition.headerRow) {
    const headers = definition.columns.map((c) =>
      c.header.trim().toLowerCase(),
    );
    if (headers.some((header) => header === ''))
      issues.push({
        severity: 'warning',
        message:
          'Some columns have no heading. They are written empty-headed, as in the bank template.',
      });
    if (
      new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length
    )
      issues.push({
        severity: 'warning',
        message:
          'Two columns share a heading. Columns are matched by position, so check the order.',
      });
  }
  return issues;
}

/** Text that looks like an account number, phone number or email address. */
const identifierLike = /\d{5,}|[^\s@]+@[^\s@]+/;

/**
 * Before a layout goes to the shared library (submission and approval):
 * every piece of text in it must be structure, not a company's details.
 * Headings, fixed text and company-value labels may not carry account-like
 * numbers or email addresses. Company values themselves never enter it.
 */
export function libraryTextIssues(
  definition: BankFormatDefinition,
  productName?: string,
): string[] {
  const issues: string[] = [];
  if (productName !== undefined && identifierLike.test(productName))
    issues.push(
      'The product name cannot contain long numbers or email addresses.',
    );
  definition.columns.forEach((column, index) => {
    const at = `Column ${index + 1}`;
    if (identifierLike.test(column.header))
      issues.push(
        `${at}: its heading contains a long number or email address, so it cannot be shared.`,
      );
    if (
      column.source.kind === 'fixed' &&
      identifierLike.test(column.source.value)
    )
      issues.push(
        `${at}: its fixed text contains a long number or email address, so it cannot be shared.`,
      );
    if (
      column.source.kind === 'company' &&
      identifierLike.test(column.source.label)
    )
      issues.push(
        `${at}: the name of the company value contains a long number or email address. Put the value in the field, not in its name.`,
      );
  });
  return issues;
}
