import { documentBrand } from '../../../config/brand.js';
import { fileURLToPath } from 'node:url';
import { paymentReference } from '../../banking/payment-reference.js';
import type { PreparedInput } from './preparation.js';
import { money } from './preparation.js';
import type { PayrollCalculationOutcome } from '../calculation/types.js';
import { formatMoney } from '../../../shared/domain/money.js';
import { neutraliseFormula } from './spreadsheet.js';

export interface DocumentEntry {
  input: PreparedInput;
  outcome: PayrollCalculationOutcome;
}
export type DocumentKind =
  'register' | 'paye' | 'napsa' | 'nhima' | 'payments' | 'payslips';

/** Snapshot fields that identify where money is paid (P12). */
export const bankDetailFields = [
  'bankName',
  'accountName',
  'accountNumber',
  'branchCode',
  'bankCode',
] as const;

/**
 * The entry with every bank field blanked. Documents built for anyone
 * without `payments.export` go through this, so no generator can print an
 * account number by accident. Tax numbers (TPIN, NAPSA, NHIMA) stay.
 */
export function withoutBankDetails(entry: DocumentEntry): DocumentEntry {
  const details = { ...entry.input.identity.details };
  for (const field of bankDetailFields) details[field] = '';
  return {
    input: {
      ...entry.input,
      identity: { ...entry.input.identity, details },
    },
    outcome: entry.outcome,
  };
}
export function csv(rows: (string | { amount: string })[][]): string {
  return (
    rows
      .map((row) =>
        row
          .map((value) => {
            const numeric = typeof value !== 'string';
            const text = numeric ? value.amount : neutraliseFormula(value);
            return `"${text.replaceAll('"', '""')}"`;
          })
          .join(','),
      )
      .join('\r\n') + '\r\n'
  );
}
export function reportCsv(kind: DocumentKind, entries: DocumentEntry[]) {
  const base = ['Employee number', 'Employee name'];
  const headers =
    kind === 'paye'
      ? [...base, 'TPIN', 'Taxable income (ZMW)', 'PAYE (ZMW)']
      : kind === 'napsa' || kind === 'nhima'
        ? [
            ...base,
            `${kind.toUpperCase()} number`,
            'Employee contribution (ZMW)',
            'Employer contribution (ZMW)',
          ]
        : kind === 'payments'
          ? [
              ...base,
              'Bank',
              'Account name',
              'Account number',
              'Branch code',
              'Payment date',
              'Net pay (ZMW)',
              'Payment reference',
            ]
          : [
              ...base,
              'Gross (ZMW)',
              'Taxable (ZMW)',
              'PAYE (ZMW)',
              'NAPSA (ZMW)',
              'NHIMA (ZMW)',
              'Other deductions (ZMW)',
              'Net pay (ZMW)',
              'Employer contributions (ZMW)',
              'Employer cost (ZMW)',
            ];
  const rows = entries.map(({ input: i, outcome: o }) => {
    const identity = [i.identity.employeeNumber, i.identity.name];
    const amount = (minor: bigint) => ({ amount: formatMoney(money(minor)) });
    const employer = o.employerContributions.reduce(
      (s, c) => s + c.amount.minorUnits,
      0n,
    );
    if (kind === 'paye')
      return [
        ...identity,
        i.identity.details.tpin,
        amount(o.taxableIncome.minorUnits),
        amount(o.paye.minorUnits),
      ];
    if (kind === 'napsa' || kind === 'nhima')
      return [
        ...identity,
        i.identity.details[kind === 'napsa' ? 'napsaNumber' : 'nhimaNumber'],
        amount(o[kind].minorUnits),
        amount(
          o.employerContributions.find(
            (c) => c.code === `${kind.toUpperCase()}-EMPLOYER`,
          )?.amount.minorUnits ?? 0n,
        ),
      ];
    if (kind === 'payments')
      return [
        ...identity,
        i.identity.details.bankName,
        i.identity.details.accountName,
        i.identity.details.accountNumber,
        i.identity.details.branchCode,
        i.period.paymentDate,
        amount(o.netPay.minorUnits),
        paymentReference(i),
      ];
    return [
      ...identity,
      ...(
        [
          'grossPay',
          'taxableIncome',
          'paye',
          'napsa',
          'nhima',
          'otherDeductions',
          'netPay',
        ] as const
      ).map((k) => amount(o[k].minorUnits)),
      amount(employer),
      amount(employer + o.grossPay.minorUnits),
    ];
  });
  return csv([headers, ...rows]);
}
/**
 * "Prorated: 18 of 30 calendar days" for a line allocated to part of the
 * month (ADR 0018); undefined for full-month lines and older snapshots.
 */
export function prorationNote(
  input: PreparedInput,
  code: string,
  kind: string,
): string | undefined {
  const proration = input.proration;
  if (!proration || (kind !== 'earning' && kind !== 'other_deduction'))
    return undefined;
  const allocated = proration.allocated.find(
    (a) =>
      a.code === code &&
      a.kind === (kind === 'earning' ? 'earning' : 'deduction'),
  );
  if (!allocated?.prorated) return undefined;
  return `Prorated: ${allocated.coveredDays} of ${proration.basisDays} ${proration.method === 'working-days' ? 'working' : 'calendar'} days`;
}
export interface PayrollPdfOptions {
  /**
   * 'employee' is the employee's own copy: it leaves out employer
   * contributions, which are the employer's cost, not the employee's pay.
   */
  audience?: 'employer' | 'employee';
}

/** The breakdown sections a payslip shows, in order. */
export function payslipSections(audience: 'employer' | 'employee') {
  return audience === 'employee'
    ? (['earning', 'statutory_deduction', 'other_deduction'] as const)
    : ([
        'earning',
        'statutory_deduction',
        'other_deduction',
        'employer_contribution',
      ] as const);
}

export async function payrollPdf(
  kind: 'payslips' | 'register',
  entries: DocumentEntry[],
  code: string,
  options: PayrollPdfOptions = {},
): Promise<Buffer> {
  const { default: PDFDocument } = await import('pdfkit');
  const groups = payslipSections(options.audience ?? 'employer');
  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    autoFirstPage: false,
    info: {
      Title: `${kind === 'payslips' ? 'Payslips' : 'Payroll register'} — ${code}`,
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
  // The employer's name leads; the ZamPayroll logo sits top right when
  // brand.config.json enables document branding. PDFKit can't draw SVG, so
  // the PNG export is used; it is embedded once however many pages there are.
  const logo = documentBrand.documentAttribution
    ? fileURLToPath(
        new URL(
          '../../../../assets/brand/zampayroll-logo.png',
          import.meta.url,
        ),
      )
    : undefined;
  const logoHeight = 20;
  const logoWidth = (logoHeight * 2000) / 420;
  for (const { input: i, outcome: o } of entries) {
    doc.addPage();
    const textWidth = doc.page.width - 96 - (logo ? logoWidth + 16 : 0);
    if (logo) {
      const top = doc.y;
      doc.image(logo, doc.page.width - 48 - logoWidth, top, {
        height: logoHeight,
      });
      doc.y = top;
    }
    doc
      .fillColor('#193b34')
      .font('Payroll-Bold')
      .fontSize(19)
      .text(i.identity.companyName, { width: textWidth });
    doc
      .fillColor('#53615c')
      .font('Payroll')
      .fontSize(10)
      .text(i.identity.employerDetails.address ?? '', { width: textWidth });
    doc
      .moveDown()
      .fontSize(10)
      .text(
        kind === 'payslips'
          ? 'CONFIDENTIAL · EMPLOYEE PAYSLIP'
          : 'PAYROLL REGISTER · EMPLOYEE DETAIL',
      );
    doc.fillColor('#182924').fontSize(16).text(code).moveDown();
    doc.fontSize(11).font('Payroll-Bold').text(i.identity.name).font('Payroll');
    doc.text(`${i.identity.employeeNumber} · ${i.identity.positionTitle}`);
    doc.text(
      `Period: ${i.period.startsOn} to ${i.period.endsOn}    Pay date: ${i.period.paymentDate}`,
    );
    doc
      .fontSize(9)
      .text(
        `TPIN: ${i.identity.details.tpin || 'Not recorded'}   NAPSA: ${i.identity.details.napsaNumber || 'Not recorded'}   NHIMA: ${i.identity.details.nhimaNumber || 'Not recorded'}`,
      );
    doc.moveDown();
    for (const group of groups) {
      const lines = o.breakdown.filter((line) => line.kind === group);
      doc.x = 48;
      if (!lines.length) continue;
      if (doc.y > 650) doc.addPage();
      doc
        .font('Payroll-Bold')
        .fontSize(10)
        .text(
          {
            earning: 'EARNINGS',
            statutory_deduction: 'STATUTORY DEDUCTIONS',
            other_deduction: 'OTHER DEDUCTIONS',
            employer_contribution: 'EMPLOYER CONTRIBUTIONS',
          }[group],
        )
        .moveDown(0.35);
      for (const line of lines) {
        if (doc.y > 710) doc.addPage();
        const y = doc.y;
        const note = prorationNote(i, line.code, line.kind);
        doc
          .font('Payroll')
          .text(
            `${line.code.replaceAll('_', ' ').replaceAll('-', ' ')}${note ? ` (${note})` : ''}`,
            48,
            y,
            { width: 350 },
          );
        doc.text(`ZMW ${formatMoney(line.amount)}`, 400, y, {
          width: 145,
          align: 'right',
        });
        doc.y = Math.max(doc.y, y + 18);
      }
      doc.moveDown(0.5);
    }
    if (doc.y > 630) doc.addPage();
    doc.moveTo(48, doc.y).lineTo(547, doc.y).strokeColor('#cbd4ce').stroke();
    doc.moveDown();
    doc.x = 48;
    doc
      .font('Payroll-Bold')
      .fontSize(12)
      .text(`Gross pay: ZMW ${formatMoney(o.grossPay)}`);
    doc.fontSize(17).text(`Net pay: ZMW ${formatMoney(o.netPay)}`);
    doc
      .moveDown()
      .font('Payroll')
      .fontSize(8)
      .fillColor('#53615c')
      .text(
        `Finalized payroll record · Rules ${o.statutoryConfigurationVersion} · ${o.calculationVersion}. This document records payroll calculations; it is not proof of payment or statutory submission.`,
      );
    if (documentBrand.documentAttribution)
      doc.moveDown(0.3).text(documentBrand.documentFooter);
  }
  doc.end();
  return result;
}
