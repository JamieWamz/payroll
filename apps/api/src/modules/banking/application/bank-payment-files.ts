import { createHash } from 'node:crypto';
import type { TenantTransaction } from '../../../infrastructure/database.js';
import { ApiError } from '../../../routes/api-error.js';
import type { DocumentEntry } from '../../payroll/application/documents.js';
import { paymentReference } from '../payment-reference.js';
import {
  companyValuesSchema,
  definitionSchema,
  type BankFormatDefinition,
  type CompanyValues,
  type FormatStatus,
} from '../payment-files/definition.js';
import {
  formatAmount,
  planPaymentFile,
  reconcilePaymentFile,
  renderPaymentFile,
  type CanonicalPayment,
} from '../payment-files/payment-file.js';

/** Formats a company may adopt from the global library. */
export const usableStatuses: readonly FormatStatus[] = [
  'structurally_validated',
  'bank_tested',
];

export interface StoredConfiguration {
  id: string;
  lineageId: string;
  version: number;
  name: string;
  bankName: string;
  formatId: string | null;
  status: FormatStatus;
  definition: BankFormatDefinition;
  companyValues: CompanyValues;
}

export async function loadConfiguration(
  tx: TenantTransaction,
  id: string,
): Promise<StoredConfiguration> {
  const row = (
    await tx.query<
      Omit<StoredConfiguration, 'definition' | 'companyValues'> & {
        definition: unknown;
        companyValues: unknown;
      }
    >(
      `SELECT id, lineage_id AS "lineageId", version, name, bank_name AS "bankName",
              format_id AS "formatId", status, definition, company_values AS "companyValues"
         FROM app.bank_payment_configurations
        WHERE company_id = app.current_company_id() AND id = $1`,
      [id],
    )
  ).rows[0];
  if (!row) throw new ApiError(404, 'Bank payment template was not found.');
  return {
    ...row,
    definition: definitionSchema.parse(row.definition),
    companyValues: companyValuesSchema.parse(row.companyValues),
  };
}

/** The canonical payment for one finalized snapshot. Never recalculated. */
export function toCanonicalPayment(entry: DocumentEntry): CanonicalPayment {
  const { input, outcome } = entry;
  const details = input.identity.details;
  return {
    employeeNumber: input.identity.employeeNumber,
    employeeName: input.identity.name,
    beneficiaryName: (details.accountName || '').trim(),
    accountNumber: (details.accountNumber || '').trim(),
    bankName: (details.bankName || '').trim(),
    bankCode: (details.bankCode || '').trim(),
    branchCode: (details.branchCode || '').trim(),
    amountMinor: BigInt(outcome.netPay.minorUnits),
    currency: outcome.netPay.currency,
    reference: paymentReference(input),
    paymentDate: input.period.paymentDate,
  };
}

/**
 * Net pay from the run's normalized component lines: earnings less
 * statutory and other deductions. An independent record of the same
 * approved figure the snapshots hold; both must agree before any file.
 */
async function netPayFromLines(
  tx: TenantTransaction,
  runId: string,
): Promise<{ total: bigint; currencies: string[] }> {
  const row = (
    await tx.query<{ total: string | null; currencies: string[] | null }>(
      `SELECT sum(CASE kind WHEN 'earning' THEN amount_minor_units
                            WHEN 'statutory_deduction' THEN -amount_minor_units
                            WHEN 'other_deduction' THEN -amount_minor_units
                            ELSE 0 END)::text AS total,
              array_agg(DISTINCT currency) AS currencies
         FROM app.payroll_run_components
        WHERE company_id = app.current_company_id() AND payroll_run_id = $1`,
      [runId],
    )
  ).rows[0];
  return {
    total: BigInt(row?.total ?? '0'),
    currencies: row?.currencies ?? [],
  };
}

const decimal = (minor: bigint) =>
  formatAmount(minor, { style: 'decimal', decimalSeparator: '.' });

export type PaymentFileResult = Awaited<ReturnType<typeof preparePaymentFile>>;

/**
 * Everything shown before a download, and the file itself when it may be
 * downloaded. The file exists only when there are no errors and it reads
 * back balanced against approved net pay.
 */
export async function preparePaymentFile(
  tx: TenantTransaction,
  run: { id: string; code: string; entries: DocumentEntry[] },
  configuration: StoredConfiguration,
) {
  const format = configuration.formatId
    ? (
        await tx.query<{
          id: string;
          productName: string;
          version: number;
          status: FormatStatus;
        }>(
          `SELECT id, product_name AS "productName", version, status
             FROM app.bank_formats WHERE id = $1`,
          [configuration.formatId],
        )
      ).rows[0]
    : undefined;
  // Same order as the payment schedule: by employee number, so the file
  // and its review are stable between downloads.
  const payments = run.entries
    .map(toCanonicalPayment)
    .toSorted((a, b) =>
      a.employeeNumber < b.employeeNumber
        ? -1
        : a.employeeNumber > b.employeeNumber
          ? 1
          : 0,
    );
  const plan = planPaymentFile(
    configuration.definition,
    configuration.companyValues,
    payments,
  );
  const errors = [...plan.errors];
  if (configuration.status === 'deprecated')
    errors.push(
      'This bank template was replaced or retired. Choose its current version.',
    );
  const lines = await netPayFromLines(tx, run.id);
  const problems: string[] = [];
  if (lines.total !== plan.approvedMinor)
    problems.push(
      `Approved net pay differs between the payroll snapshots (${decimal(plan.approvedMinor)}) and its pay lines (${decimal(lines.total)}).`,
    );
  if (lines.currencies.some((currency) => currency !== 'ZMW'))
    errors.push('This payroll has pay lines in a currency other than ZMW.');
  let file: string | undefined;
  let fileTotalMinor = 0n;
  if (!errors.length && !problems.length) {
    const rendered = renderPaymentFile(configuration.definition, plan);
    const check = reconcilePaymentFile(
      configuration.definition,
      plan,
      rendered,
    );
    fileTotalMinor = check.fileTotalMinor;
    problems.push(...check.problems);
    if (check.balanced && fileTotalMinor + plan.excludedMinor === lines.total)
      file = rendered;
    else if (check.balanced)
      problems.push(
        'File total plus excluded pay does not equal approved net pay.',
      );
  }
  const reconciliation = {
    status: problems.length
      ? ('failed' as const)
      : errors.length
        ? ('not_run' as const)
        : plan.excluded.length
          ? ('balanced_with_exclusions' as const)
          : ('balanced' as const),
    approvedNetPay: decimal(plan.approvedMinor),
    fileTotal: decimal(fileTotalMinor),
    excludedTotal: decimal(plan.excludedMinor),
    problems,
  };
  return {
    summary: {
      run: { id: run.id, code: run.code },
      configuration: {
        id: configuration.id,
        name: configuration.name,
        bankName: configuration.bankName,
        version: configuration.version,
        status: configuration.status,
      },
      format: format ?? null,
      currency: plan.currency,
      employees: payments.length,
      paymentCount: plan.rows.length,
      excludedCount: plan.excluded.length,
      total: decimal(plan.includedMinor),
      excluded: plan.excluded,
      errors,
      warnings: plan.warnings,
      reconciliation,
      canDownload: file !== undefined,
      requiresAcknowledgement:
        plan.excluded.length > 0 || plan.warnings.length > 0,
    },
    file,
    includedMinor: plan.includedMinor,
    excludedMinor: plan.excludedMinor,
    sha256: file ? createHash('sha256').update(file).digest('hex') : undefined,
  };
}
