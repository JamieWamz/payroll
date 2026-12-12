// Subscription billing values (ADR 0033). Pure: no database, clock or I/O.
import { DomainError } from '../../../shared/domain/domain-error.js';
import {
  formatMoney,
  moneyFromMinorUnits,
  parseCurrencyCode,
  parseDecimalMoney,
} from '../../../shared/domain/money.js';
import { parseLocalDate } from '../../../shared/domain/local-date.js';

const zmw = parseCurrencyCode('ZMW');

export const paymentMethods = [
  'bank-transfer',
  'mobile-money',
  'card',
  'cash',
  'other',
] as const;
export type PaymentMethod = (typeof paymentMethods)[number];

export const paymentMethodLabels: Readonly<Record<PaymentMethod, string>> = {
  'bank-transfer': 'Bank transfer',
  'mobile-money': 'Mobile money',
  card: 'Card',
  cash: 'Cash',
  other: 'Other',
};

const invalid = (message: string) =>
  new DomainError('INVALID_BILLING_INPUT', message);

/** A positive ZMW amount such as "450.00" as minor units; never rounded. */
export function parseBillingAmount(value: string): bigint {
  let minorUnits: bigint;
  try {
    minorUnits = parseDecimalMoney(value.trim(), zmw, 2).minorUnits;
  } catch {
    throw invalid(
      'Enter the amount in kwacha with at most two decimals, for example 450.00.',
    );
  }
  if (minorUnits <= 0n) throw invalid('The amount must be more than zero.');
  return minorUnits;
}

/** "1234.50" from minor units, the form the API and documents use. */
export const formatBillingAmount = (minorUnits: bigint) =>
  formatMoney(moneyFromMinorUnits(minorUnits, zmw, 2));

export function parsePaymentMethod(value: string): PaymentMethod {
  if (!(paymentMethods as readonly string[]).includes(value))
    throw invalid(`Use one of: ${paymentMethods.join(', ')}.`);
  return value as PaymentMethod;
}

/** Invoices cover whole months starting on the 1st. */
export function parseBillingPeriodStart(value: string): string {
  const date = parseLocalDate(value);
  if (!date.endsWith('-01'))
    throw invalid('A billing period starts on the first day of a month.');
  return date;
}

export function parseBillingMonths(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 36)
    throw invalid('Bill between 1 and 36 months at a time.');
  return value;
}

export function parseDueDays(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 90)
    throw invalid('Payment is due between 0 and 90 days after the invoice.');
  return value;
}

/** INV-2027-00012 or RCT-2027-00007: per-year sequences. */
export function billingNumber(
  kind: 'invoice' | 'receipt',
  year: number,
  sequence: number,
): string {
  if (sequence < 1 || sequence > 99999)
    throw invalid('The yearly number sequence is full.');
  return `${kind === 'invoice' ? 'INV' : 'RCT'}-${year}-${String(sequence).padStart(5, '0')}`;
}

export type InvoiceStatus = 'open' | 'paid' | 'void';

/** What the customer sees: paid, void, overdue after the due date, or due. */
export function invoiceState(
  status: InvoiceStatus,
  dueOn: string,
  today: string,
): 'paid' | 'void' | 'overdue' | 'due' {
  if (status !== 'open') return status;
  return today > dueOn ? 'overdue' : 'due';
}
