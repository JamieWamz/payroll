import { fileURLToPath } from 'node:url';

import { documentBrand } from '../../../config/brand.js';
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

// ---------------------------------------------------------------------------
// Employer-cost report
// ---------------------------------------------------------------------------

export const employerCostNote =
  'Employer contributions are exactly those in the finalized payroll, calculated under its pinned, verified statutory rules. Other employer costs, such as any skills development levy, are not included: whether they belong here has not yet been confirmed with an accountant.';

/** "NAPSA-EMPLOYER" → "NAPSA employer". */
const contributionLabel = (code: string) =>
  code
    .replace(/-EMPLOYER$/u, ' employer')
    .replaceAll('_', ' ')
    .replaceAll('-', ' ');

/**
 * Per employee: gross pay, each employer contribution the snapshot holds,
 * and their sum. Contribution columns are the codes present in the run, in
 * first-seen order, so nothing the configuration produced is dropped and
 * nothing is assumed.
 */
export function employerCost(entries: readonly DocumentEntry[]) {
  const codes: string[] = [];
  for (const { outcome } of entries)
    for (const contribution of outcome.employerContributions)
      if (!codes.includes(contribution.code)) codes.push(contribution.code);
  const rows = entries
    .map(({ input, outcome }) => {
      const contributions = codes.map((code) =>
        outcome.employerContributions
          .filter((c) => c.code === code)
          .reduce((sum, c) => sum + c.amount.minorUnits, 0n),
      );
      const gross = outcome.grossPay.minorUnits;
      return {
        employeeNumber: input.identity.employeeNumber,
        name: input.identity.name,
        gross,
        contributions,
        total: contributions.reduce((sum, value) => sum + value, gross),
      };
    })
    .toSorted(byEmployeeNumber);
  const totals = {
    gross: rows.reduce((sum, row) => sum + row.gross, 0n),
    contributions: codes.map((_, index) =>
      rows.reduce((sum, row) => sum + row.contributions[index]!, 0n),
    ),
    total: rows.reduce((sum, row) => sum + row.total, 0n),
  };
  return { codes, rows, totals };
}

function employerCostTable(entries: readonly DocumentEntry[]) {
  const report = employerCost(entries);
  const header = [
    'Employee number',
    'Employee name',
    'Gross pay (ZMW)',
    ...report.codes.map((code) => `${contributionLabel(code)} (ZMW)`),
    'Total employer cost (ZMW)',
  ];
  const amounts = (gross: bigint, contributions: bigint[], total: bigint) =>
    [gross, ...contributions, total].map((value) => decimal(value));
  return {
    report,
    header,
    body: report.rows.map((row) => [
      row.employeeNumber,
      row.name,
      ...amounts(row.gross, row.contributions, row.total),
    ]),
    total: [
      'Total',
      `${report.rows.length} employee${report.rows.length === 1 ? '' : 's'}`,
      ...amounts(
        report.totals.gross,
        report.totals.contributions,
        report.totals.total,
      ),
    ],
  };
}

export function employerCostCsv(entries: readonly DocumentEntry[]): string {
  const table = employerCostTable(entries);
  const amount = (value: string, index: number) =>
    index >= 2 ? { amount: value } : value;
  return csv([
    table.header,
    ...table.body.map((row) => row.map(amount)),
    table.total.map(amount),
    [],
    ['Note', employerCostNote],
  ]);
}

export async function employerCostPdf(
  entries: readonly DocumentEntry[],
  code: string,
): Promise<Buffer> {
  const { default: PDFDocument } = await import('pdfkit');
  const table = employerCostTable(entries);
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 40,
    info: {
      Title: `Employer cost — ${code}`,
      Author: documentBrand.productName,
    },
  });
  doc.registerFont(
    'Payroll',
    fileURLToPath(
      new URL('../../../../assets/fonts/DejaVuSans.ttf', import.meta.url),
    ),
  );
  doc.registerFont(
    'Payroll-Bold',
    fileURLToPath(
      new URL('../../../../assets/fonts/DejaVuSans-Bold.ttf', import.meta.url),
    ),
  );
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const company = entries[0]?.input.identity.companyName ?? '';
  doc.fillColor('#193b34').font('Payroll-Bold').fontSize(17).text(company);
  doc
    .fillColor('#182924')
    .font('Payroll')
    .fontSize(11)
    .text(`EMPLOYER COST · ${code}`)
    .moveDown();
  // Number and name take fixed widths; amounts share the rest equally.
  const left = 40;
  const width = doc.page.width - 80;
  const fixed = [90, 170];
  const amountWidth =
    (width - fixed[0]! - fixed[1]!) / (table.header.length - 2);
  const columns = table.header.map((_, index) => ({
    x:
      left +
      (index < 2
        ? index * fixed[0]!
        : fixed[0]! + fixed[1]! + (index - 2) * amountWidth),
    width: index < 2 ? fixed[index]! : amountWidth,
    align: index < 2 ? ('left' as const) : ('right' as const),
  }));
  const bottom = doc.page.height - 60;
  const line = (cells: readonly string[], bold = false): void => {
    doc.font(bold ? 'Payroll-Bold' : 'Payroll').fontSize(8.5);
    const height = Math.max(
      ...cells.map((cell, index) =>
        doc.heightOfString(cell, { width: columns[index]!.width - 6 }),
      ),
    );
    if (doc.y + height > bottom) {
      doc.addPage();
      // Repeat the column headings at the top of every continuation page.
      if (cells !== table.header) line(table.header, true);
      doc.font(bold ? 'Payroll-Bold' : 'Payroll').fontSize(8.5);
    }
    const y = doc.y;
    cells.forEach((cell, index) =>
      doc.text(cell, columns[index]!.x, y, {
        width: columns[index]!.width - 6,
        align: columns[index]!.align,
      }),
    );
    doc.y = y + height + 5;
  };
  line(table.header, true);
  for (const row of table.body) line(row);
  line(table.total, true);
  doc
    .moveDown()
    .font('Payroll')
    .fontSize(8)
    .fillColor('#53615c')
    .text(
      `Amounts in ZMW, from the finalized payroll record. ${employerCostNote}`,
      left,
      doc.y,
      { width },
    );
  if (documentBrand.documentAttribution)
    doc.moveDown(0.3).text(documentBrand.documentFooter, left, doc.y, {
      width,
    });
  doc.end();
  return result;
}
