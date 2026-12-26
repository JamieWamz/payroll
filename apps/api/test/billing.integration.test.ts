import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  addPlan,
  cancelSubscription,
  issueInvoice,
  recordPayment,
  setSeller,
  subscribe,
  voidInvoice,
} from '../src/modules/billing/application/billing-operations.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';
import { unusedDatabaseUrl } from './helpers/unused-database.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

describe.runIf(url && migrationUrl)('subscription billing (ADR 0033)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let runtime: Pool;
  const keyring = createDataKeyring(
    `test:${randomBytes(32).toString('base64')}`,
  );
  const environment = loadEnvironment({
    DATABASE_URL: url ?? unusedDatabaseUrl,
    NODE_ENV: 'test',
  });
  const marker = `bill-${randomUUID().slice(0, 8)}`;
  const ownerEmail = `${marker}-owner@example.com`;
  const accountsEmail = `${marker}-accounts@example.com`;
  const password = 'Correct horse battery staple 2026!';
  let companyId: string;
  let owner: Session;
  let administrator: Session;
  let ip = 0;
  const remoteAddress = () => `203.0.113.${(ip += 1) % 250}`;
  const sessionOf = (response: {
    cookies: { name: string; value: string }[];
    json: () => { csrfToken: string };
  }): Session => ({
    cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    csrf: response.json().csrfToken,
  });
  const read = (path: string, session: Session) =>
    app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie },
    });
  const billing = async () => {
    const response = await read('/billing', owner);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<{
      subscription: { planName: string; monthlyPrice: string } | null;
      invoices: {
        id: string;
        number: string;
        amount: string;
        paid: string;
        balance: string;
        state: string;
        paidOn: string | null;
      }[];
      receipts: { id: string; number: string; invoiceNumber: string }[];
    }>();
  };
  let invoiceNumber = '';

  beforeAll(async () => {
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
      keyring,
      emailSender: createMemoryEmailSender(),
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 2 });
    runtime = new Pool({ connectionString: url, max: 1 });
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: remoteAddress(),
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Billing Fixture Academy',
        displayName: 'Fixture Owner',
        email: ownerEmail,
        password,
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    companyId = registration.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
    owner = sessionOf(registration);
    const invitation = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/team/invitations`,
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      payload: { email: `${marker}-admin@example.com`, role: 'administrator' },
    });
    expect(invitation.statusCode, invitation.body).toBe(201);
    const joined = await app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      remoteAddress: remoteAddress(),
      payload: {
        token: invitation.json<{ token: string }>().token,
        displayName: 'Fixture Administrator',
        password,
      },
    });
    expect(joined.statusCode, joined.body).toBe(201);
    administrator = sessionOf(joined);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
    await runtime?.end();
  });

  it('will not invoice a company without a subscription', async () => {
    await setSeller(migrator, {
      legalName: 'Fixture Software Ltd',
      address: 'Plot 1, Fixture Road, Lusaka',
      email: 'billing@example.com',
      paymentInstructions:
        'Bank transfer to Fixture Bank, account 0000000000, or mobile money to 0970000000.',
    });
    await expect(
      issueInvoice(migrator, keyring, {
        companyCode: marker,
        periodStartsOn: '2027-01-01',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow('no active subscription');
    expect((await billing()).subscription).toBeNull();
  });

  it('issues an invoice and tells the Owner and the billing email', async () => {
    await addPlan(migrator, {
      code: marker,
      name: 'Fixture Standard',
      monthlyPrice: '450.00',
    });
    await subscribe(migrator, {
      companyCode: marker,
      planCode: marker,
      billingEmail: accountsEmail,
    });
    await expect(
      issueInvoice(migrator, keyring, {
        companyCode: marker,
        periodStartsOn: '2027-01-15',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow('first day of a month');
    const issued = await issueInvoice(migrator, keyring, {
      companyCode: marker,
      periodStartsOn: '2027-01-01',
      months: 3,
      operator: 'Fixture Operator',
    });
    invoiceNumber = issued.number;
    expect(issued.number).toMatch(/^INV-\d{4}-\d{5}$/);
    expect(issued.amount).toBe('1350.00');

    const emails = await migrator.query<{ to: string; params: unknown }>(
      `SELECT to_address AS to, params FROM app.email_outbox
       WHERE company_id = $1 AND template = 'billing-invoice' ORDER BY to_address`,
      [companyId],
    );
    expect(emails.rows.map((row) => row.to)).toEqual(
      [accountsEmail, ownerEmail].sort(),
    );
    expect(emails.rows[0]!.params).toMatchObject({
      invoiceNumber: issued.number,
      amount: '1350.00',
    });
    const notices = await migrator.query(
      `SELECT 1 FROM app.notifications
       WHERE company_id = $1 AND kind = 'billing.invoice-issued'`,
      [companyId],
    );
    // Only the Owner manages billing.
    expect(notices.rowCount).toBe(1);

    const overview = await billing();
    expect(overview.subscription).toMatchObject({
      planName: 'Fixture Standard',
      monthlyPrice: '450.00',
    });
    expect(overview.invoices).toEqual([
      expect.objectContaining({
        number: issued.number,
        amount: '1350.00',
        paid: '0.00',
        balance: '1350.00',
        state: 'due',
      }),
    ]);
    // No double billing for the same period.
    await expect(
      issueInvoice(migrator, keyring, {
        companyCode: marker,
        periodStartsOn: '2027-01-01',
        operator: 'Fixture Operator',
      }),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('keeps billing to the Owner', async () => {
    expect((await read('/billing', administrator)).statusCode).toBe(403);
    // Directly, the runtime role sees nothing and writes nothing.
    await expect(
      runtime.query(
        `INSERT INTO app.billing_receipts (id, company_id, invoice_id, number, amount_minor, method, reference, received_on, recorded_by)
         VALUES ($1, $2, $1, 'RCT-2027-99999', 1, 'cash', 'x', '2027-01-01', 'xx')`,
        [randomUUID(), companyId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(
      (await runtime.query('SELECT 1 FROM app.billing_invoices')).rowCount,
    ).toBe(0);
    await expect(
      runtime.query('SELECT 1 FROM app.billing_seller'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('issues a receipt for each payment and marks the invoice paid when settled', async () => {
    const first = await recordPayment(migrator, keyring, {
      invoiceNumber,
      amount: '1000.00',
      method: 'mobile-money',
      reference: 'MM-FIXTURE-1',
      receivedOn: '2027-01-05',
      operator: 'Fixture Operator',
    });
    expect(first).toMatchObject({ invoicePaid: false, balance: '350.00' });
    expect(first.number).toMatch(/^RCT-\d{4}-\d{5}$/);
    // Never more than is owed, and the same reference only once.
    await expect(
      recordPayment(migrator, keyring, {
        invoiceNumber,
        amount: '400.00',
        method: 'bank-transfer',
        reference: 'BT-FIXTURE-1',
        receivedOn: '2027-01-06',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow('more than the invoice balance');
    await expect(
      recordPayment(migrator, keyring, {
        invoiceNumber,
        amount: '1.00',
        method: 'mobile-money',
        reference: ' mm-fixture-1 ',
        receivedOn: '2027-01-06',
        operator: 'Fixture Operator',
      }),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      recordPayment(migrator, keyring, {
        invoiceNumber,
        amount: '350.005',
        method: 'cash',
        reference: 'CASH-1',
        receivedOn: '2027-01-06',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow('two decimals');
    const second = await recordPayment(migrator, keyring, {
      invoiceNumber,
      amount: '350.00',
      method: 'bank-transfer',
      reference: 'BT-FIXTURE-1',
      receivedOn: '2027-01-08',
      operator: 'Fixture Operator',
    });
    expect(second).toMatchObject({ invoicePaid: true, balance: '0.00' });
    await expect(
      recordPayment(migrator, keyring, {
        invoiceNumber,
        amount: '1.00',
        method: 'cash',
        reference: 'CASH-2',
        receivedOn: '2027-01-09',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow('only against an open invoice');

    const receipts = await migrator.query<{ to: string; params: unknown }>(
      `SELECT to_address AS to, params FROM app.email_outbox
       WHERE company_id = $1 AND template = 'billing-receipt'
       ORDER BY created_at, to_address`,
      [companyId],
    );
    expect(receipts.rowCount).toBe(4);
    expect(receipts.rows.at(-1)!.params).toMatchObject({
      receiptNumber: second.number,
      amount: '350.00',
      balance: '0.00',
    });

    const overview = await billing();
    expect(overview.invoices[0]).toMatchObject({
      state: 'paid',
      paid: '1350.00',
      balance: '0.00',
      paidOn: '2027-01-08',
    });
    expect(overview.receipts.map((receipt) => receipt.number)).toEqual([
      second.number,
      first.number,
    ]);
  });

  it('downloads invoices and receipts as PDFs, audited', async () => {
    const overview = await billing();
    const invoice = await read(
      `/billing/invoices/${overview.invoices[0]!.id}/pdf`,
      owner,
    );
    expect(invoice.statusCode, invoice.body).toBe(200);
    expect(invoice.headers['content-type']).toBe('application/pdf');
    expect(invoice.headers['content-disposition']).toBe(
      `attachment; filename="invoice-${invoiceNumber}.pdf"`,
    );
    expect(invoice.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const receipt = await read(
      `/billing/receipts/${overview.receipts[0]!.id}/pdf`,
      owner,
    );
    expect(receipt.statusCode, receipt.body).toBe(200);
    expect(receipt.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const audit = await migrator.query<{ targetType: string }>(
      `SELECT target_type AS "targetType" FROM app.audit_events
       WHERE company_id = $1 AND event_type = 'billing.document-downloaded'
       ORDER BY occurred_at`,
      [companyId],
    );
    expect(audit.rows.map((row) => row.targetType)).toEqual([
      'billing-invoice',
      'billing-receipt',
    ]);
    expect(
      (await read(`/billing/invoices/${randomUUID()}/pdf`, owner)).statusCode,
    ).toBe(404);
    expect(
      (
        await read(
          `/billing/receipts/${overview.receipts[0]!.id}/pdf`,
          administrator,
        )
      ).statusCode,
    ).toBe(403);
  });

  it('never changes an issued invoice or receipt, and voids only unpaid ones', async () => {
    await expect(
      migrator.query(
        'UPDATE app.billing_invoices SET amount_minor = 1, version = version + 1 WHERE number = $1',
        [invoiceNumber],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      migrator.query(
        'UPDATE app.billing_receipts SET reference = $2 WHERE company_id = $1',
        [companyId, 'changed'],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      voidInvoice(migrator, {
        invoiceNumber,
        reason: 'Issued in error',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow('No open invoice');
    const second = await issueInvoice(migrator, keyring, {
      companyCode: marker,
      periodStartsOn: '2027-04-01',
      operator: 'Fixture Operator',
    });
    await voidInvoice(migrator, {
      invoiceNumber: second.number,
      reason: 'Issued in error',
      operator: 'Fixture Operator',
    });
    const overview = await billing();
    expect(
      overview.invoices.find((invoice) => invoice.number === second.number),
    ).toMatchObject({ state: 'void' });
  });

  it('cancels a subscription without removing anything, and stops new invoices', async () => {
    const before = await billing();
    const result = await cancelSubscription(migrator, {
      companyCode: marker,
      operator: 'Fixture Operator',
    });
    expect(result.openInvoices).toBe(0);
    const after = await billing();
    expect(after.invoices).toEqual(before.invoices);
    expect(after.receipts).toEqual(before.receipts);
    expect(after.subscription).toMatchObject({ planName: 'Fixture Standard' });
    await expect(
      issueInvoice(migrator, keyring, {
        companyCode: marker,
        periodStartsOn: '2027-07-01',
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow('no active subscription');
    await expect(
      cancelSubscription(migrator, {
        companyCode: marker,
        operator: 'Fixture Operator',
      }),
    ).rejects.toThrow('no active subscription');
    // The company and its people are untouched.
    expect((await read('/billing', owner)).statusCode).toBe(200);
  });
});
