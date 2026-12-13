import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import {
  canonicalFieldLabels,
  checkDefinition,
  unsafeCellText,
  type BankFormatColumn,
  type BankFormatDefinition,
  type CanonicalField,
  type CompanyValues,
  type DefinitionIssue,
} from './definition.js';

/**
 * One approved net payment, independent of any bank layout. Built from a
 * finalized payroll snapshot; this module never calculates pay.
 */
export interface CanonicalPayment {
  employeeNumber: string;
  employeeName: string;
  beneficiaryName: string;
  accountNumber: string;
  bankName: string;
  bankCode: string;
  branchCode: string;
  amountMinor: bigint;
  currency: string;
  reference: string;
  paymentDate: string;
}

export interface ExcludedPayment {
  employeeNumber: string;
  employeeName: string;
  amount: string;
  reasons: string[];
}

export interface PaymentFilePlan {
  rows: { payment: CanonicalPayment; cells: string[] }[];
  excluded: ExcludedPayment[];
  errors: string[];
  warnings: string[];
  currency: 'ZMW';
  approvedMinor: bigint;
  includedMinor: bigint;
  excludedMinor: bigint;
}

export function formatAmount(
  minor: bigint,
  amount: BankFormatDefinition['amount'],
): string {
  if (minor < 0n) throw new Error('Payment amounts cannot be negative');
  if (amount.style === 'minor_units') return minor.toString();
  const whole = minor / 100n;
  const fraction = (minor % 100n).toString().padStart(2, '0');
  return `${whole}${amount.decimalSeparator}${fraction}`;
}

/** Exact inverse of formatAmount; anything else is not an amount. */
export function parseAmount(
  text: string,
  amount: BankFormatDefinition['amount'],
): bigint | undefined {
  if (amount.style === 'minor_units')
    return /^(0|[1-9]\d{0,17})$/.test(text) ? BigInt(text) : undefined;
  const separator = amount.decimalSeparator === '.' ? '\\.' : ',';
  const match = new RegExp(`^(0|[1-9]\\d{0,15})${separator}(\\d{2})$`).exec(
    text,
  );
  return match ? BigInt(match[1]!) * 100n + BigInt(match[2]!) : undefined;
}

export function formatDate(
  iso: string,
  format: BankFormatDefinition['dateFormat'],
): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error('Payment date must be YYYY-MM-DD');
  const [, y, m, d] = match as unknown as [string, string, string, string];
  switch (format) {
    case 'YYYY-MM-DD':
      return iso;
    case 'DD/MM/YYYY':
      return `${d}/${m}/${y}`;
    case 'DD-MM-YYYY':
      return `${d}-${m}-${y}`;
    case 'YYYYMMDD':
      return `${y}${m}${d}`;
    case 'MM/DD/YYYY':
      return `${m}/${d}/${y}`;
  }
}

function columnLabel(column: BankFormatColumn): string {
  if (column.header.trim()) return column.header.trim();
  if (column.source.kind === 'field')
    return canonicalFieldLabels[column.source.field];
  if (column.source.kind === 'company') return column.source.label;
  return 'Column';
}

function fieldValue(
  field: CanonicalField,
  payment: CanonicalPayment,
  definition: BankFormatDefinition,
): string {
  switch (field) {
    case 'amount':
      return formatAmount(payment.amountMinor, definition.amount);
    case 'paymentDate':
      return formatDate(payment.paymentDate, definition.dateFormat);
    default:
      return payment[field];
  }
}

/** Fields that come from an employee's bank details. */
const bankFields: ReadonlySet<CanonicalField> = new Set([
  'beneficiaryName',
  'accountNumber',
  'bankName',
  'bankCode',
  'branchCode',
]);

const decimal = (minor: bigint) =>
  formatAmount(minor, { style: 'decimal', decimalSeparator: '.' });

/** Last four characters only: enough to find a duplicate, not to copy it. */
const accountHint = (account: string) =>
  `ending ${account.replace(/\s/g, '').slice(-4)}`;

/**
 * Decide, for every approved payment, whether it can go in this file and
 * exactly what each cell holds. Nothing is rounded, truncated or converted:
 * a value the layout cannot hold excludes the payment, with the reason.
 */
export function planPaymentFile(
  definition: BankFormatDefinition,
  companyValues: CompanyValues,
  payments: readonly CanonicalPayment[],
): PaymentFilePlan {
  const errors = checkDefinition(definition, companyValues)
    .filter((issue) => issue.severity === 'error')
    .map((issue) => issue.message);
  const warnings: string[] = [];
  const rows: PaymentFilePlan['rows'] = [];
  const excluded: ExcludedPayment[] = [];
  let approvedMinor = 0n;
  const currencies = new Set(payments.map((p) => p.currency));
  for (const currency of currencies)
    if (currency !== 'ZMW')
      errors.push(
        `This payroll is in ${currency}. Bank payment files are ZMW only, and amounts are never converted.`,
      );
  for (const payment of payments) {
    approvedMinor += payment.amountMinor;
    const reasons: string[] = [];
    if (payment.amountMinor < 0n)
      errors.push(
        `${payment.employeeNumber}: approved net pay is negative. Review the payroll.`,
      );
    if (payment.amountMinor === 0n) reasons.push('No net pay is due.');
    // With no bank details at all, say so once rather than once per column.
    const noBankDetails = !payment.accountNumber.trim();
    if (noBankDetails)
      reasons.push('No bank account number in the finalized payroll.');
    const cells = definition.columns.map((column) => {
      const source = column.source;
      const value =
        source.kind === 'field'
          ? fieldValue(source.field, payment, definition)
          : source.kind === 'fixed'
            ? source.value
            : source.kind === 'company'
              ? (companyValues[source.key] ?? '')
              : '';
      const label = columnLabel(column);
      if (
        column.required &&
        value.trim() === '' &&
        !(
          noBankDetails &&
          source.kind === 'field' &&
          bankFields.has(source.field)
        )
      )
        reasons.push(`${label} is missing.`);
      if (
        value !== '' &&
        column.maxLength &&
        [...value].length > column.maxLength
      )
        reasons.push(
          `${label} is ${[...value].length} characters; the bank allows ${column.maxLength}.`,
        );
      if (
        value !== '' &&
        column.characters === 'digits' &&
        !/^\d+$/.test(value)
      )
        reasons.push(`${label} must contain digits only.`);
      if (
        value !== '' &&
        column.characters === 'alphanumeric' &&
        !/^[A-Za-z0-9 ]+$/.test(value)
      )
        reasons.push(`${label} must contain only letters, digits and spaces.`);
      if (unsafeCellText(value))
        reasons.push(
          `${label} starts with = + - or @, or holds a line break, which spreadsheets can run as a formula.`,
        );
      return value;
    });
    if (reasons.length)
      excluded.push({
        employeeNumber: payment.employeeNumber,
        employeeName: payment.employeeName,
        amount: decimal(payment.amountMinor < 0n ? 0n : payment.amountMinor),
        reasons: [...new Set(reasons)],
      });
    else rows.push({ payment, cells });
  }
  const byAccount = new Map<string, string[]>();
  for (const { payment } of rows) {
    const key = `${payment.bankCode.trim()}|${payment.branchCode.trim()}|${payment.accountNumber.replace(/[\s-]/g, '')}`;
    byAccount.set(key, [...(byAccount.get(key) ?? []), payment.employeeNumber]);
  }
  for (const [key, employees] of byAccount)
    if (employees.length > 1)
      warnings.push(
        `${employees.join(', ')} are paid into the same account (${accountHint(key.split('|')[2]!)}). Confirm this is intended.`,
      );
  const references = new Set<string>();
  for (const { payment } of rows) {
    if (references.has(payment.reference))
      errors.push(
        `Payment reference ${payment.reference} appears twice. Reconcile this payroll manually.`,
      );
    references.add(payment.reference);
  }
  if (payments.length && !rows.length)
    errors.push('No employee can be paid with this file.');
  const includedMinor = rows.reduce((t, r) => t + r.payment.amountMinor, 0n);
  return {
    rows,
    excluded,
    errors,
    warnings,
    currency: 'ZMW',
    approvedMinor,
    includedMinor,
    excludedMinor: approvedMinor - includedMinor,
  };
}

export function renderPaymentFile(
  definition: BankFormatDefinition,
  plan: Pick<PaymentFilePlan, 'rows'>,
): string {
  const records = plan.rows.map((row) => row.cells);
  if (definition.headerRow)
    records.unshift(definition.columns.map((column) => column.header));
  return stringify(records, {
    delimiter: definition.delimiter,
    record_delimiter: definition.lineEnding === 'crlf' ? 'windows' : 'unix',
    quoted: definition.quoting === 'all',
    quoted_empty: definition.quoting === 'all',
    bom: definition.encoding === 'utf-8-bom',
  });
}

export interface FileReconciliation {
  balanced: boolean;
  fileRows: number;
  fileTotalMinor: bigint;
  problems: string[];
}

/**
 * Read the generated file back with the same CSV library and prove that it
 * says exactly what was planned: the rows, each account and reference byte
 * for byte, and every amount, adding up to the included net pay.
 */
export function reconcilePaymentFile(
  definition: BankFormatDefinition,
  plan: Pick<PaymentFilePlan, 'rows' | 'includedMinor'>,
  file: string,
): FileReconciliation {
  const problems: string[] = [];
  let records: string[][];
  try {
    records = parse(file, {
      delimiter: definition.delimiter,
      bom: true,
      relax_column_count: false,
      skip_empty_lines: false,
    }) as string[][];
  } catch {
    return {
      balanced: false,
      fileRows: 0,
      fileTotalMinor: 0n,
      problems: ['The generated file could not be read back as CSV.'],
    };
  }
  if (definition.headerRow) {
    const header = records.shift() ?? [];
    if (
      header.length !== definition.columns.length ||
      header.some((cell, i) => cell !== definition.columns[i]!.header)
    )
      problems.push('The heading row does not match the bank layout.');
  }
  const position = (field: CanonicalField) =>
    definition.columns.findIndex(
      (c) => c.source.kind === 'field' && c.source.field === field,
    );
  const amountAt = position('amount');
  const accountAt = position('accountNumber');
  const referenceAt = position('reference');
  if (records.length !== plan.rows.length)
    problems.push(
      `The file holds ${records.length} payments; ${plan.rows.length} were planned.`,
    );
  let total = 0n;
  records.forEach((record, index) => {
    const planned = plan.rows[index];
    if (record.length !== definition.columns.length)
      problems.push(`Row ${index + 1} has the wrong number of columns.`);
    const amount = parseAmount(record[amountAt] ?? '', definition.amount);
    if (amount === undefined) {
      problems.push(`Row ${index + 1}: the amount cannot be read back.`);
      return;
    }
    total += amount;
    if (!planned) return;
    if (amount !== planned.payment.amountMinor)
      problems.push(
        `Row ${index + 1}: the amount differs from approved net pay.`,
      );
    if (record[accountAt] !== planned.payment.accountNumber)
      problems.push(
        `Row ${index + 1}: the account number changed in the file.`,
      );
    if (record[referenceAt] !== planned.payment.reference)
      problems.push(
        `Row ${index + 1}: the payment reference changed in the file.`,
      );
  });
  if (total !== plan.includedMinor)
    problems.push(
      `The file totals ${decimal(total)}, but included net pay is ${decimal(plan.includedMinor)}.`,
    );
  return {
    balanced: problems.length === 0,
    fileRows: records.length,
    fileTotalMinor: total,
    problems,
  };
}

/**
 * Structural validation (status "structurally validated"): the layout's own
 * rules pass, and a file built from fictional payments reads back exactly,
 * including a leading-zero account and a name with a comma and quotes where
 * the layout allows them. It says nothing about whether a bank accepts it.
 */
export function validateStructure(
  definition: BankFormatDefinition,
  companyValues: CompanyValues,
): DefinitionIssue[] {
  const issues = checkDefinition(definition, companyValues);
  if (issues.some((issue) => issue.severity === 'error')) return issues;
  const sample = (field: CanonicalField, fallback: string, rich?: string) => {
    const column = definition.columns.find(
      (c) => c.source.kind === 'field' && c.source.field === field,
    );
    let value = column?.characters === 'any' && rich ? rich : fallback;
    if (column?.characters === 'digits')
      value = value.replace(/\D/g, '') || '1';
    if (column?.maxLength)
      value = [...value].slice(0, column.maxLength).join('');
    return value;
  };
  const payments: CanonicalPayment[] = [0, 1].map((n) => ({
    employeeNumber: sample('employeeNumber', `TEST${n + 1}`),
    employeeName: 'Fictional payee',
    beneficiaryName: sample(
      'beneficiaryName',
      n ? 'Test Payee Two' : 'Test Payee One',
      n ? 'Payee, "Test" Two' : undefined,
    ),
    accountNumber: sample('accountNumber', n ? '0098765432' : '0001234567'),
    bankName: sample('bankName', 'Test Bank'),
    bankCode: sample('bankCode', '01'),
    branchCode: sample('branchCode', n ? '000002' : '000001'),
    amountMinor: n ? 5n : 1234550n,
    currency: 'ZMW',
    reference: sample('reference', n ? 'ZPTEST0002' : 'ZPTEST0001'),
    paymentDate: '2026-01-30',
  }));
  const plan = planPaymentFile(definition, companyValues, payments);
  for (const item of plan.excluded)
    issues.push({
      severity: 'error',
      message: `A test payment could not be written: ${item.reasons.join(' ')}`,
    });
  for (const message of plan.errors)
    issues.push({ severity: 'error', message });
  if (plan.excluded.length || plan.errors.length) return issues;
  const check = reconcilePaymentFile(
    definition,
    plan,
    renderPaymentFile(definition, plan),
  );
  for (const message of check.problems)
    issues.push({ severity: 'error', message: `Test file: ${message}` });
  return issues;
}
