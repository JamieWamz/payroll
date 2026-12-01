import { formatMoney } from '../../../shared/domain/money.js';
import { paymentReference } from '../../banking/payment-reference.js';
import { csv, type DocumentEntry } from './documents.js';
import { money } from './preparation.js';
import { xlsx, type SheetCell } from './spreadsheet.js';

/**
 * Reports built only from finalized payroll snapshots. Nothing here reads
 * the database or recalculates: every figure is copied from the run's
 * immutable input and result snapshots.
 */

const decimal = (minorUnits: bigint) => formatMoney(money(minorUnits));

/** Code-unit order, so files are identical whatever the runtime's locale. */
const byEmployeeNumber = (
  a: { employeeNumber: string },
  b: { employeeNumber: string },
) =>
  a.employeeNumber < b.employeeNumber
    ? -1
    : a.employeeNumber > b.employeeNumber
      ? 1
      : 0;

/** Report cells: text, or an exact amount; `bold` marks headings and totals. */
type ReportCell = SheetCell;

function toCsv(rows: readonly ReportCell[][]): string {
  return csv(
    rows.map((row) =>
      row.map((value) => {
        if (value === null) return '';
        const content =
          typeof value === 'object' && 'bold' in value ? value.bold : value;
        return content;
      }),
    ),
  );
}

// ---------------------------------------------------------------------------
// Universal payment schedule
// ---------------------------------------------------------------------------

export const paymentScheduleColumns = [
  'Employee number',
  'Employee name',
  'Bank',
  'Branch code',
  'Account number',
  'Amount (ZMW)',
  'Reference',
] as const;

export const missingBankDetailsNote =
  'Missing bank details: these employees are not in the total above. The finalized payroll has no complete bank, branch and account for them; confirm their details and pay them separately.';

interface PaymentScheduleRow {
  employeeNumber: string;
  name: string;
  bank: string;
  branch: string;
  account: string;
  amount: bigint;
  reference: string;
}

/**
 * Who to pay, how much and where, for any bank. Employees whose finalized
 * snapshot lacks a bank name, branch code or account number are listed
 * apart, never filled in: the snapshot is immutable, so refusing the whole
 * schedule would block this run's payments for good.
 */
export function paymentSchedule(entries: readonly DocumentEntry[]) {
  const rows: PaymentScheduleRow[] = entries
    .map(({ input, outcome }) => ({
      employeeNumber: input.identity.employeeNumber,
      name: input.identity.name,
      bank: input.identity.details.bankName.trim(),
      branch: input.identity.details.branchCode.trim(),
      account: input.identity.details.accountNumber.trim(),
      amount: outcome.netPay.minorUnits,
      reference: paymentReference(input),
    }))
    .toSorted(byEmployeeNumber);
  const complete = (row: PaymentScheduleRow) =>
    row.bank !== '' && row.branch !== '' && row.account !== '';
  const payable = rows.filter(complete);
  const missing = rows.filter((row) => !complete(row));
  const sum = (list: readonly PaymentScheduleRow[]) =>
    list.reduce((total, row) => total + row.amount, 0n);
  return {
    payable,
    missing,
    payableTotal: sum(payable),
    missingTotal: sum(missing),
    total: sum(rows),
  };
}

function paymentScheduleRows(
  entries: readonly DocumentEntry[],
): ReportCell[][] {
  const schedule = paymentSchedule(entries);
  const line = (row: PaymentScheduleRow): ReportCell[] => [
    row.employeeNumber,
    row.name,
    row.bank,
    row.branch,
    row.account,
    { amount: decimal(row.amount) },
    row.reference,
  ];
  const total = (label: string, detail: string, amount: bigint) => [
    { bold: label },
    detail,
    null,
    null,
    null,
    { bold: { amount: decimal(amount) } },
    null,
  ];
  const count = (n: number, noun: string) =>
    `${n} ${noun}${n === 1 ? '' : 's'}`;
  const rows: ReportCell[][] = [
    paymentScheduleColumns.map((label) => ({ bold: label })),
    ...schedule.payable.map(line),
    total(
      'Total',
      count(schedule.payable.length, 'payment'),
      schedule.payableTotal,
    ),
  ];
  if (schedule.missing.length)
    rows.push(
      [],
      [{ bold: missingBankDetailsNote }],
      ...schedule.missing.map(line),
      total(
        'Total missing details',
        count(schedule.missing.length, 'employee'),
        schedule.missingTotal,
      ),
      [],
      total(
        'Run net pay',
        count(schedule.payable.length + schedule.missing.length, 'employee'),
        schedule.total,
      ),
    );
  return rows;
}

export const paymentScheduleCsv = (entries: readonly DocumentEntry[]) =>
  toCsv(paymentScheduleRows(entries));

export const paymentScheduleXlsx = (entries: readonly DocumentEntry[]) =>
  xlsx('Payment schedule', paymentScheduleRows(entries));
