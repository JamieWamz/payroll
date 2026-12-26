// Operator billing actions (ADR 0033): run with the deployment operator
// connection (zampayroll_migrator), never from a customer request. Each
// action is one transaction; emails and in-app notices are queued in the
// same transaction as the invoice or receipt they announce.
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

import type { DataKeyring } from '../../../shared/security/data-encryption.js';
import { enqueueEmail } from '../../notifications/outbox.js';
import { notifyMembers } from '../../notifications/notifications.js';
import {
  billingNumber,
  formatBillingAmount,
  parseBillingAmount,
  parseBillingMonths,
  parseBillingPeriodStart,
  parseDueDays,
  parsePaymentMethod,
} from '../domain/billing.js';

const operatorName = (value: string) => {
  const name = value.trim();
  if (name.length < 2 || name.length > 80)
    throw new Error('Give the operator name (--operator), 2 to 80 characters.');
  return name;
};

async function transaction<T>(
  pool: Pool,
  companyId: string | null,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Email and notices may only be queued inside the company's context.
    if (companyId)
      await client.query(
        "SELECT set_config('app.current_company_id', $1, true)",
        [companyId],
      );
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function nextNumber(
  client: PoolClient,
  kind: 'invoice' | 'receipt',
): Promise<string> {
  const year = (
    await client.query<{ year: number }>(
      "SELECT extract(year FROM statement_timestamp() AT TIME ZONE 'Africa/Lusaka')::int AS year",
    )
  ).rows[0]!.year;
  const { rows } = await client.query<{ last: number }>(
    `INSERT INTO app.billing_number_counters (kind, year, last_number)
     VALUES ($1, $2, 1)
     ON CONFLICT (kind, year)
       DO UPDATE SET last_number = app.billing_number_counters.last_number + 1
     RETURNING last_number AS last`,
    [kind, year],
  );
  return billingNumber(kind, year, rows[0]!.last);
}

async function companyByCode(client: PoolClient, code: string) {
  const { rows } = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM app.companies WHERE code = lower(btrim($1)) AND status = 'active'",
    [code],
  );
  const company = rows[0];
  if (!company) throw new Error(`No active company with code ${code}.`);
  return company;
}

/**
 * Who hears about billing: the subscription's billing email when set, and
 * every active member who manages billing (Owners), in the app and by email.
 */
async function billingRecipients(client: PoolClient, companyId: string) {
  const members = await client.query<{ id: string; email: string }>(
    `SELECT DISTINCT membership.id, account.email
     FROM app.company_memberships AS membership
     JOIN app.user_accounts AS account
       ON account.id = membership.user_account_id AND account.status = 'active'
     JOIN app.membership_roles AS assignment
       ON assignment.company_id = membership.company_id
       AND assignment.membership_id = membership.id
     JOIN app.roles AS role
       ON role.company_id = assignment.company_id
       AND role.id = assignment.role_id AND role.status = 'active'
     JOIN app.standard_role_permissions AS permission
       ON permission.role_code = role.code
       AND permission.permission_key = 'billing.manage'
     WHERE membership.company_id = $1 AND membership.status = 'active'`,
    [companyId],
  );
  const subscription = await client.query<{ email: string | null }>(
    'SELECT billing_email AS email FROM app.company_subscriptions WHERE company_id = $1',
    [companyId],
  );
  const emails = new Set(members.rows.map((row) => row.email.toLowerCase()));
  const billingEmail = subscription.rows[0]?.email;
  if (billingEmail) emails.add(billingEmail.toLowerCase());
  return { membershipIds: members.rows.map((row) => row.id), emails };
}

export interface SellerInput {
  legalName: string;
  address: string;
  email: string;
  paymentInstructions: string;
  tpin?: string | undefined;
  phone?: string | undefined;
}

/** Who issues the invoices; printed on every invoice and receipt. */
export async function setSeller(pool: Pool, seller: SellerInput) {
  await transaction(pool, null, (client) =>
    client.query(
      `INSERT INTO app.billing_seller
         (singleton, legal_name, address, tpin, email, phone, payment_instructions)
       VALUES (true, btrim($1), btrim($2), $3, lower(btrim($4)), $5, btrim($6))
       ON CONFLICT (singleton) DO UPDATE SET
         legal_name = EXCLUDED.legal_name, address = EXCLUDED.address,
         tpin = EXCLUDED.tpin, email = EXCLUDED.email, phone = EXCLUDED.phone,
         payment_instructions = EXCLUDED.payment_instructions,
         updated_at = statement_timestamp()`,
      [
        seller.legalName,
        seller.address,
        seller.tpin || null,
        seller.email,
        seller.phone || null,
        seller.paymentInstructions,
      ],
    ),
  );
}

export async function addPlan(
  pool: Pool,
  plan: { code: string; name: string; monthlyPrice: string },
) {
  const price = parseBillingAmount(plan.monthlyPrice);
  await transaction(pool, null, (client) =>
    client.query(
      'INSERT INTO app.billing_plans (code, name, monthly_price_minor) VALUES ($1, btrim($2), $3)',
      [plan.code, plan.name, price.toString()],
    ),
  );
}

export async function retirePlan(pool: Pool, code: string) {
  const result = await transaction(pool, null, (client) =>
    client.query(
      "UPDATE app.billing_plans SET status = 'retired' WHERE code = $1 AND status = 'active'",
      [code],
    ),
  );
  if (result.rowCount !== 1) throw new Error(`No active plan ${code}.`);
}

/** Puts a company on a plan (or moves it to another one). */
export async function subscribe(
  pool: Pool,
  input: { companyCode: string; planCode: string; billingEmail?: string },
) {
  return transaction(pool, null, async (client) => {
    const company = await companyByCode(client, input.companyCode);
    const plan = await client.query(
      "SELECT 1 FROM app.billing_plans WHERE code = $1 AND status = 'active'",
      [input.planCode],
    );
    if (!plan.rowCount) throw new Error(`No active plan ${input.planCode}.`);
    await client.query(
      `INSERT INTO app.company_subscriptions (company_id, plan_code, billing_email, started_on)
       VALUES ($1, $2, lower(btrim($3)), (statement_timestamp() AT TIME ZONE 'Africa/Lusaka')::date)
       ON CONFLICT (company_id) DO UPDATE SET
         plan_code = EXCLUDED.plan_code,
         billing_email = COALESCE(EXCLUDED.billing_email, app.company_subscriptions.billing_email),
         status = 'active', updated_at = statement_timestamp()`,
      [company.id, input.planCode, input.billingEmail || null],
    );
    return company.id;
  });
}

/**
 * Ends a company's subscription: no further invoices can be issued. Nothing
 * else changes: the company, its users, payroll records, invoices and
 * receipts all stay (a cancellation is never a deletion; company closure is
 * the documented procedure in docs/operations-runbook.md).
 */
export async function cancelSubscription(
  pool: Pool,
  input: { companyCode: string; operator: string },
): Promise<{ openInvoices: number }> {
  operatorName(input.operator);
  return transaction(pool, null, async (client) => {
    const company = await companyByCode(client, input.companyCode);
    const cancelled = await client.query(
      `UPDATE app.company_subscriptions
       SET status = 'cancelled', updated_at = statement_timestamp()
       WHERE company_id = $1 AND status = 'active'`,
      [company.id],
    );
    if (cancelled.rowCount !== 1)
      throw new Error(`${input.companyCode} has no active subscription.`);
    const open = await client.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM app.billing_invoices WHERE company_id = $1 AND status = 'open'",
      [company.id],
    );
    return { openInvoices: open.rows[0]!.count };
  });
}

export interface IssuedInvoice {
  id: string;
  number: string;
  amount: string;
  dueOn: string;
}

/**
 * Issues an invoice for the company's plan from the given month for the
 * given number of months, then tells the people who manage billing.
 */
export async function issueInvoice(
  pool: Pool,
  keyring: DataKeyring,
  input: {
    companyCode: string;
    periodStartsOn: string;
    months?: number;
    dueDays?: number;
    operator: string;
  },
): Promise<IssuedInvoice> {
  const startsOn = parseBillingPeriodStart(input.periodStartsOn);
  const months = parseBillingMonths(input.months ?? 1);
  const dueDays = parseDueDays(input.dueDays ?? 14);
  const operator = operatorName(input.operator);
  const companyId = (
    await transaction(pool, null, (client) =>
      companyByCode(client, input.companyCode),
    )
  ).id;
  return transaction(pool, companyId, async (client) => {
    const seller = (
      await client.query<Record<string, string | null>>(
        `SELECT legal_name AS "legalName", address, tpin, email, phone,
                payment_instructions AS "paymentInstructions"
         FROM app.billing_seller`,
      )
    ).rows[0];
    if (!seller)
      throw new Error('Set the seller details first (billing set-seller).');
    const subscription = (
      await client.query<{
        planCode: string;
        planName: string;
        price: string;
        planStatus: string;
        status: string;
      }>(
        `SELECT subscription.plan_code AS "planCode", plan.name AS "planName",
                plan.monthly_price_minor::text AS price, plan.status AS "planStatus",
                subscription.status
         FROM app.company_subscriptions AS subscription
         JOIN app.billing_plans AS plan ON plan.code = subscription.plan_code
         WHERE subscription.company_id = $1`,
        [companyId],
      )
    ).rows[0];
    if (!subscription || subscription.status !== 'active')
      throw new Error(
        'The company has no active subscription (billing subscribe).',
      );
    const customer = (
      await client.query<Record<string, string | null>>(
        `SELECT company.name, company.code,
                settings.details->>'address' AS address,
                settings.details->>'tpin' AS tpin
         FROM app.companies AS company
         LEFT JOIN app.company_payroll_settings AS settings
           ON settings.company_id = company.id
         WHERE company.id = $1`,
        [companyId],
      )
    ).rows[0]!;
    const number = await nextNumber(client, 'invoice');
    const id = randomUUID();
    const description = `${subscription.planName} subscription, ${months} ${months === 1 ? 'month' : 'months'}`;
    const { rows } = await client.query<{ dueOn: string; amount: string }>(
      `INSERT INTO app.billing_invoices
         (id, company_id, number, plan_code, description, period_starts_on,
          period_ends_on, months, monthly_price_minor, amount_minor, issued_on,
          due_on, seller, customer, issued_by)
       SELECT $1, $2, $3, $4, $5, $6::date,
              ($6::date + make_interval(months => $7) - interval '1 day')::date,
              $7, $8::bigint, $8::bigint * $7, today, today + $9::int,
              $10::jsonb, $11::jsonb, $12
       FROM (SELECT (statement_timestamp() AT TIME ZONE 'Africa/Lusaka')::date AS today) AS now
       RETURNING due_on::text AS "dueOn", amount_minor::text AS amount`,
      [
        id,
        companyId,
        number,
        subscription.planCode,
        description,
        startsOn,
        months,
        subscription.price,
        dueDays,
        JSON.stringify(seller),
        JSON.stringify(customer),
        operator,
      ],
    );
    const issued = rows[0]!;
    const amount = formatBillingAmount(BigInt(issued.amount));
    const recipients = await billingRecipients(client, companyId);
    for (const to of recipients.emails)
      await enqueueEmail(client, keyring, {
        companyId,
        to,
        template: 'billing-invoice',
        params: {
          companyName: customer['name'] ?? '',
          invoiceNumber: number,
          amount,
          dueOn: issued.dueOn,
        },
      });
    await notifyMembers(
      client,
      'billing.invoice-issued',
      recipients.membershipIds,
      {
        invoiceNumber: number,
      },
    );
    return { id, number, amount, dueOn: issued.dueOn };
  });
}

export interface RecordedReceipt {
  id: string;
  number: string;
  invoiceNumber: string;
  invoicePaid: boolean;
  balance: string;
}

/**
 * Records a payment against an invoice and issues its receipt. The database
 * refuses a payment against a paid or void invoice, or more than is owed.
 */
export async function recordPayment(
  pool: Pool,
  keyring: DataKeyring,
  input: {
    invoiceNumber: string;
    amount: string;
    method: string;
    reference: string;
    receivedOn: string;
    operator: string;
  },
): Promise<RecordedReceipt> {
  const amount = parseBillingAmount(input.amount);
  const method = parsePaymentMethod(input.method);
  const operator = operatorName(input.operator);
  const reference = input.reference.trim();
  if (!reference || reference.length > 80)
    throw new Error(
      'Give the payment reference (--reference), up to 80 characters.',
    );
  const invoice = (
    await transaction(pool, null, (client) =>
      client.query<{ id: string; companyId: string }>(
        'SELECT id, company_id AS "companyId" FROM app.billing_invoices WHERE number = upper(btrim($1))',
        [input.invoiceNumber],
      ),
    )
  ).rows[0];
  if (!invoice) throw new Error(`No invoice ${input.invoiceNumber}.`);
  return transaction(pool, invoice.companyId, async (client) => {
    const number = await nextNumber(client, 'receipt');
    const id = randomUUID();
    await client.query(
      `INSERT INTO app.billing_receipts
         (id, company_id, invoice_id, number, amount_minor, method, reference,
          received_on, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9)`,
      [
        id,
        invoice.companyId,
        invoice.id,
        number,
        amount.toString(),
        method,
        reference,
        input.receivedOn,
        operator,
      ],
    );
    const state = (
      await client.query<{
        number: string;
        status: string;
        balance: string;
        companyName: string;
      }>(
        `SELECT invoice.number, invoice.status,
                (invoice.amount_minor - COALESCE(sum(receipt.amount_minor), 0))::text AS balance,
                invoice.customer->>'name' AS "companyName"
         FROM app.billing_invoices AS invoice
         LEFT JOIN app.billing_receipts AS receipt
           ON receipt.company_id = invoice.company_id AND receipt.invoice_id = invoice.id
         WHERE invoice.id = $1
         GROUP BY invoice.id`,
        [invoice.id],
      )
    ).rows[0]!;
    const balance = formatBillingAmount(BigInt(state.balance));
    const recipients = await billingRecipients(client, invoice.companyId);
    for (const to of recipients.emails)
      await enqueueEmail(client, keyring, {
        companyId: invoice.companyId,
        to,
        template: 'billing-receipt',
        params: {
          companyName: state.companyName,
          receiptNumber: number,
          invoiceNumber: state.number,
          amount: formatBillingAmount(amount),
          balance,
        },
      });
    await notifyMembers(
      client,
      'billing.payment-received',
      recipients.membershipIds,
      {
        receiptNumber: number,
        invoiceNumber: state.number,
      },
    );
    return {
      id,
      number,
      invoiceNumber: state.number,
      invoicePaid: state.status === 'paid',
      balance,
    };
  });
}

/** Voids an invoice that was issued in error and has no payments. */
export async function voidInvoice(
  pool: Pool,
  input: { invoiceNumber: string; reason: string; operator: string },
) {
  const operator = operatorName(input.operator);
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 200)
    throw new Error('Give a reason (--reason), 3 to 200 characters.');
  const result = await transaction(pool, null, (client) =>
    client.query(
      `UPDATE app.billing_invoices
       SET status = 'void', voided_at = statement_timestamp(),
           void_reason = $2, version = version + 1
       WHERE number = upper(btrim($1)) AND status = 'open'`,
      [input.invoiceNumber, `${reason} (${operator})`],
    ),
  );
  if (result.rowCount !== 1)
    throw new Error(`No open invoice ${input.invoiceNumber}.`);
}
