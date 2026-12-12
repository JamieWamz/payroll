import { fileURLToPath } from 'node:url';

import { documentBrand } from '../../../config/brand.js';
import { formatMoney } from '../../../shared/domain/money.js';
import type { PayrollCalculationOutcome } from '../calculation/types.js';
import { summarizePayYears } from './employee-payslip.js';
import type { PreparedInput } from './preparation.js';

interface Entry {
  input: PreparedInput;
  outcome: PayrollCalculationOutcome;
}

const columns = [
  { label: 'Month', x: 48, width: 92, align: 'left' },
  { label: 'Gross pay', x: 140, width: 76, align: 'right' },
  { label: 'PAYE', x: 216, width: 66, align: 'right' },
  { label: 'NAPSA', x: 282, width: 62, align: 'right' },
  { label: 'NHIMA', x: 344, width: 56, align: 'right' },
  { label: 'Other', x: 400, width: 64, align: 'right' },
  { label: 'Net pay', x: 464, width: 83, align: 'right' },
] as const;

const monthLabel = (startsOn: string) =>
  new Intl.DateTimeFormat('en-ZM', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${startsOn}T00:00:00Z`));

/**
 * The employee's own pay for one tax year as a PDF: one row per finalized
 * payslip and the year's totals, all taken from the payslips' immutable
 * snapshots. Employer contributions are left out. It is a summary the
 * employee can give a bank or landlord, not an official ZRA form.
 */
export async function payYearPdf(
  year: string,
  entries: readonly Entry[],
): Promise<Buffer> {
  const inYear = entries
    .filter((entry) => entry.input.period.startsOn.slice(0, 4) === year)
    .sort((a, b) =>
      a.input.period.startsOn.localeCompare(b.input.period.startsOn),
    );
  const totals = summarizePayYears(inYear)[0];
  const latest = inYear.at(-1);
  if (!totals || !latest) throw new Error('No payslips in this tax year');

  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    info: {
      Title: `Pay summary — tax year ${year}`,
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

  const identity = latest.input.identity;
  doc
    .fillColor('#193b34')
    .font('Payroll-Bold')
    .fontSize(19)
    .text(identity.companyName);
  doc
    .fillColor('#53615c')
    .font('Payroll')
    .fontSize(10)
    .text(identity.employerDetails.address ?? '');
  doc.moveDown().text('CONFIDENTIAL · PAY SUMMARY');
  doc
    .fillColor('#182924')
    .fontSize(16)
    .text(`Tax year ${year} (January to December)`)
    .moveDown();
  doc.fontSize(11).font('Payroll-Bold').text(identity.name).font('Payroll');
  doc.text(`${identity.employeeNumber} · ${identity.positionTitle}`);
  doc
    .fontSize(9)
    .text(
      `TPIN: ${identity.details.tpin || 'Not recorded'}   NAPSA: ${identity.details.napsaNumber || 'Not recorded'}   NHIMA: ${identity.details.nhimaNumber || 'Not recorded'}`,
    )
    .moveDown();

  const row = (cells: readonly string[], bold = false) => {
    if (doc.y > 740) doc.addPage();
    const y = doc.y;
    doc.font(bold ? 'Payroll-Bold' : 'Payroll').fontSize(9);
    columns.forEach((column, index) =>
      doc.text(cells[index] ?? '', column.x, y, {
        width: column.width,
        align: column.align,
      }),
    );
    doc.y = y + 18;
  };
  const rule = () => {
    doc.moveTo(48, doc.y).lineTo(547, doc.y).strokeColor('#cbd4ce').stroke();
    doc.y += 6;
  };

  row(
    columns.map((column) => column.label),
    true,
  );
  rule();
  for (const { input, outcome } of inYear)
    row([
      monthLabel(input.period.startsOn),
      formatMoney(outcome.grossPay),
      formatMoney(outcome.paye),
      formatMoney(outcome.napsa),
      formatMoney(outcome.nhima),
      formatMoney(outcome.otherDeductions),
      formatMoney(outcome.netPay),
    ]);
  rule();
  row(
    [
      'Total',
      totals.grossPay,
      totals.paye,
      totals.napsa,
      totals.nhima,
      totals.otherDeductions,
      totals.netPay,
    ],
    true,
  );

  doc.x = 48;
  doc
    .moveDown()
    .font('Payroll')
    .fontSize(9)
    .fillColor('#182924')
    .text(
      `Amounts in ZMW from ${totals.payslips} finalized ${totals.payslips === 1 ? 'payslip' : 'payslips'}. Taxable income for the year: ZMW ${totals.taxableIncome}.`,
      { width: 499 },
    );
  doc
    .moveDown()
    .fontSize(8)
    .fillColor('#53615c')
    .text(
      'This summary adds up finalized payslips. It is not an official ZRA, NAPSA or NHIMA form, and it is not proof of payment or of statutory submission. Ask your employer for anything that needs their signature.',
      { width: 499 },
    );
  if (documentBrand.documentAttribution)
    doc.moveDown(0.3).text(documentBrand.documentFooter);
  doc.end();
  return result;
}
