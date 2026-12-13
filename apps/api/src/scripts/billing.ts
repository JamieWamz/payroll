// Operator billing commands (ADR 0033). Run with the deployment operator
// connection; see docs/operations-runbook.md section 9.
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Pool } from 'pg';

import {
  addPlan,
  cancelSubscription,
  issueInvoice,
  recordPayment,
  retirePlan,
  setSeller,
  subscribe,
  voidInvoice,
} from '../modules/billing/application/billing-operations.js';
import { createDataKeyring } from '../shared/security/data-encryption.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    address: { type: 'string' },
    email: { type: 'string' },
    tpin: { type: 'string' },
    phone: { type: 'string' },
    'payment-instructions': { type: 'string' },
    code: { type: 'string' },
    'monthly-price': { type: 'string' },
    'company-code': { type: 'string' },
    plan: { type: 'string' },
    'billing-email': { type: 'string' },
    'period-start': { type: 'string' },
    months: { type: 'string' },
    'due-days': { type: 'string' },
    invoice: { type: 'string' },
    amount: { type: 'string' },
    method: { type: 'string' },
    reference: { type: 'string' },
    'received-on': { type: 'string' },
    reason: { type: 'string' },
    operator: { type: 'string' },
  },
});

const required = (name: keyof typeof values) => {
  const value = values[name];
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`Missing --${name}`);
  return value;
};
const whole = (name: keyof typeof values) => {
  const value = values[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value))
    throw new Error(`--${name} must be a whole number`);
  return Number(value);
};

async function main() {
  if (!process.env.DATABASE_MIGRATION_URL)
    throw new Error(
      'DATABASE_MIGRATION_URL is required. Use the deployment operator connection.',
    );
  const pool = new Pool({
    connectionString: process.env.DATABASE_MIGRATION_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  // Billing emails carry no one-time secrets, so the key is never used to
  // encrypt anything; the environment key is used when it is set.
  const keyring = createDataKeyring(
    process.env.DATA_ENCRYPTION_KEY ??
      `operator:${randomBytes(32).toString('base64')}`,
  );
  try {
    switch (positionals[0]) {
      case 'set-seller':
        await setSeller(pool, {
          legalName: required('name'),
          address: required('address'),
          email: required('email'),
          paymentInstructions: required('payment-instructions'),
          tpin: values.tpin,
          phone: values.phone,
        });
        console.info('Seller details saved. They appear on new invoices.');
        break;
      case 'add-plan':
        await addPlan(pool, {
          code: required('code'),
          name: required('name'),
          monthlyPrice: required('monthly-price'),
        });
        console.info('Plan added.');
        break;
      case 'retire-plan':
        await retirePlan(pool, required('code'));
        console.info('Plan retired. Companies on it keep it until moved.');
        break;
      case 'subscribe':
        await subscribe(pool, {
          companyCode: required('company-code'),
          planCode: required('plan'),
          ...(values['billing-email']
            ? { billingEmail: values['billing-email'] }
            : {}),
        });
        console.info('Subscription saved.');
        break;
      case 'cancel-subscription': {
        const result = await cancelSubscription(pool, {
          companyCode: required('company-code'),
          operator: required('operator'),
        });
        console.info(
          `Subscription cancelled. No data was removed. Open invoices still to settle or void: ${result.openInvoices}.`,
        );
        break;
      }
      case 'issue-invoice': {
        const months = whole('months');
        const dueDays = whole('due-days');
        const invoice = await issueInvoice(pool, keyring, {
          companyCode: required('company-code'),
          periodStartsOn: required('period-start'),
          operator: required('operator'),
          ...(months === undefined ? {} : { months }),
          ...(dueDays === undefined ? {} : { dueDays }),
        });
        console.info(
          `Invoice ${invoice.number} issued: K ${invoice.amount}, due ${invoice.dueOn}. The Owner was emailed.`,
        );
        break;
      }
      case 'record-payment': {
        const receipt = await recordPayment(pool, keyring, {
          invoiceNumber: required('invoice'),
          amount: required('amount'),
          method: required('method'),
          reference: required('reference'),
          receivedOn: required('received-on'),
          operator: required('operator'),
        });
        console.info(
          `Receipt ${receipt.number} issued for ${receipt.invoiceNumber}. ${receipt.invoicePaid ? 'The invoice is paid in full.' : `K ${receipt.balance} is still due.`} The Owner was emailed.`,
        );
        break;
      }
      case 'void-invoice':
        await voidInvoice(pool, {
          invoiceNumber: required('invoice'),
          reason: required('reason'),
          operator: required('operator'),
        });
        console.info('Invoice voided.');
        break;
      default:
        throw new Error(
          'Use set-seller, add-plan, retire-plan, subscribe, cancel-subscription, issue-invoice, record-payment or void-invoice. See docs/operations-runbook.md section 9.',
        );
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  // Database errors can embed customer data; print only our own messages,
  // and the database's refusal text for billing rules.
  const message =
    error instanceof Error && !('code' in error)
      ? error.message
      : error instanceof Error &&
          'code' in error &&
          (error as { code?: string }).code === '23514'
        ? error.message
        : error instanceof Error &&
            'code' in error &&
            (error as { code?: string }).code === '23505'
          ? 'That already exists: a plan code, an invoice for that period, or the same payment reference.'
          : 'Billing command failed. Check operator access and the values given.';
  console.error(message);
  process.exitCode = 1;
});
