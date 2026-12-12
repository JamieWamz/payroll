// Invoice and receipt PDFs (ADR 0033). Everything printed comes from the
// invoice's own snapshots and the receipt rows; nothing is recalculated.
import { fileURLToPath } from 'node:url';

import { documentBrand } from '../../../config/brand.js';
import {
  formatBillingAmount,
  paymentMethodLabels,
  type PaymentMethod,
} from '../domain/billing.js';

export interface BillingParty {
  legalName?: string | null;
  name?: string | null;
  code?: string | null;
  address?: string | null;
  tpin?: string | null;
  email?: string | null;
  phone?: string | null;
  paymentInstructions?: string | null;
}

export interface InvoiceDocument {
  number: string;
  description: string;
  periodStartsOn: string;
  periodEndsOn: string;
  months: number;
  monthlyPriceMinor: bigint;
  amountMinor: bigint;
  issuedOn: string;
  dueOn: string;
  status: 'open' | 'paid' | 'void';
  paidOn: string | null;
  seller: BillingParty;
  customer: BillingParty;
  paidMinor: bigint;
}

export interface ReceiptDocument {
  number: string;
  amountMinor: bigint;
  method: PaymentMethod;
  reference: string;
  receivedOn: string;
  invoice: InvoiceDocument;
}

const kwacha = (minorUnits: bigint) => `ZMW ${formatBillingAmount(minorUnits)}`;

const longDate = (iso: string) =>
  new Intl.DateTimeFormat('en-ZM', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));

async function start(title: string) {
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    info: { Title: title, Author: documentBrand.productName },
  });
  doc.registerFont(
    'Body',
    fileURLToPath(
      new URL('../../../../assets/fonts/DejaVuSans.ttf', import.meta.url),
    ),
  );
  doc.registerFont(
    'Bold',
    fileURLToPath(
      new URL('../../../../assets/fonts/DejaVuSans-Bold.ttf', import.meta.url),
    ),
  );
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, done };
}

type Doc = Awaited<ReturnType<typeof start>>['doc'];

function heading(doc: Doc, kind: string, number: string, seller: BillingParty) {
  doc
    .fillColor('#193b34')
    .font('Bold')
    .fontSize(19)
    .text(seller.legalName ?? documentBrand.productName);
  doc.fillColor('#53615c').font('Body').fontSize(9);
  if (seller.address) doc.text(seller.address);
  const contact = [seller.email, seller.phone].filter(Boolean).join('   ');
  if (contact) doc.text(contact);
  if (seller.tpin) doc.text(`TPIN ${seller.tpin}`);
  doc
    .moveDown()
    .fillColor('#182924')
    .font('Bold')
    .fontSize(16)
    .text(`${kind} ${number}`);
  doc.font('Body').fontSize(10).moveDown(0.5);
}

function party(doc: Doc, label: string, customer: BillingParty) {
  doc.font('Bold').fontSize(10).text(label);
  doc.font('Body').text(customer.name ?? '');
  if (customer.address) doc.text(customer.address);
  if (customer.tpin) doc.text(`TPIN ${customer.tpin}`);
  doc.moveDown();
}

function line(doc: Doc, label: string, value: string, bold = false) {
  const y = doc.y;
  doc.font(bold ? 'Bold' : 'Body').fontSize(bold ? 12 : 10);
  doc.text(label, 48, y, { width: 330 });
  doc.text(value, 380, y, { width: 167, align: 'right' });
  doc.y = Math.max(doc.y, y + (bold ? 20 : 16));
}

function rule(doc: Doc) {
  doc.moveTo(48, doc.y).lineTo(547, doc.y).strokeColor('#cbd4ce').stroke();
  doc.y += 8;
}

function footer(doc: Doc, text: string) {
  doc.x = 48;
  doc.moveDown().font('Body').fontSize(8).fillColor('#53615c').text(text, {
    width: 499,
  });
  if (documentBrand.documentAttribution)
    doc.moveDown(0.3).text(documentBrand.documentFooter);
}

const notTaxInvoice =
  'No VAT is charged on this invoice. Amounts are in Zambian kwacha (ZMW).';

export async function invoicePdf(invoice: InvoiceDocument): Promise<Buffer> {
  const { doc, done } = await start(`Invoice ${invoice.number}`);
  heading(doc, 'Invoice', invoice.number, invoice.seller);
  doc.text(
    `Issued ${longDate(invoice.issuedOn)}    Due ${longDate(invoice.dueOn)}`,
  );
  if (invoice.status === 'paid' && invoice.paidOn)
    doc
      .font('Bold')
      .text(`Paid in full on ${longDate(invoice.paidOn)}`)
      .font('Body');
  if (invoice.status === 'void')
    doc
      .font('Bold')
      .text('VOID: nothing is owed on this invoice.')
      .font('Body');
  doc.moveDown();
  party(doc, 'Bill to', invoice.customer);

  line(doc, 'Description', 'Amount', true);
  rule(doc);
  line(
    doc,
    `${invoice.description}\n${longDate(invoice.periodStartsOn)} to ${longDate(invoice.periodEndsOn)}\n${invoice.months} × ${kwacha(invoice.monthlyPriceMinor)} a month`,
    kwacha(invoice.amountMinor),
  );
  doc.moveDown(2);
  rule(doc);
  line(doc, 'Total', kwacha(invoice.amountMinor), true);
  if (invoice.paidMinor > 0n) {
    line(doc, 'Paid', kwacha(invoice.paidMinor));
    line(
      doc,
      'Balance due',
      kwacha(invoice.amountMinor - invoice.paidMinor),
      true,
    );
  }
  if (invoice.status === 'open' && invoice.seller.paymentInstructions) {
    doc.moveDown();
    doc.x = 48;
    doc.font('Bold').fontSize(10).text('How to pay', 48);
    doc.font('Body').text(invoice.seller.paymentInstructions, { width: 499 });
    doc.text(`Use ${invoice.number} as the payment reference.`);
  }
  footer(doc, notTaxInvoice);
  doc.end();
  return done;
}

export async function receiptPdf(receipt: ReceiptDocument): Promise<Buffer> {
  const { invoice } = receipt;
  const { doc, done } = await start(`Receipt ${receipt.number}`);
  heading(doc, 'Receipt', receipt.number, invoice.seller);
  doc.text(`Payment received ${longDate(receipt.receivedOn)}`).moveDown();
  party(doc, 'Received from', invoice.customer);

  line(
    doc,
    `Payment for invoice ${invoice.number}`,
    kwacha(receipt.amountMinor),
    true,
  );
  rule(doc);
  line(doc, 'Payment method', paymentMethodLabels[receipt.method]);
  line(doc, 'Payment reference', receipt.reference);
  line(doc, 'Invoice total', kwacha(invoice.amountMinor));
  line(doc, 'Paid to date', kwacha(invoice.paidMinor));
  line(
    doc,
    'Balance due',
    kwacha(invoice.amountMinor - invoice.paidMinor),
    true,
  );
  footer(
    doc,
    `${notTaxInvoice} This receipt confirms a payment of ${kwacha(receipt.amountMinor)} towards ${invoice.description.toLowerCase()}.`,
  );
  doc.end();
  return done;
}
