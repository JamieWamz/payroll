import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import {
  invoicePdf,
  receiptPdf,
  type BillingParty,
  type InvoiceDocument,
} from '../modules/billing/application/billing-documents.js';
import {
  formatBillingAmount,
  invoiceState,
  type InvoiceStatus,
  type PaymentMethod,
} from '../modules/billing/domain/billing.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

const companyParams = z.object({ companyId: z.uuid() });
const invoiceParams = z.object({ companyId: z.uuid(), invoiceId: z.uuid() });
const receiptParams = z.object({ companyId: z.uuid(), receiptId: z.uuid() });
const noQuery = z.object({}).strict();
const notFound = 'Invoice or receipt not found';

interface InvoiceRow {
  id: string;
  number: string;
  description: string;
  periodStartsOn: string;
  periodEndsOn: string;
  months: number;
  monthlyPrice: string;
  amount: string;
  paid: string;
  issuedOn: string;
  dueOn: string;
  status: InvoiceStatus;
  paidOn: string | null;
  seller: BillingParty;
  customer: BillingParty;
}

/**
 * The company's invoices with what has been paid against each. RLS already
 * limits rows to this company and to members with billing.manage.
 */
async function loadInvoices(
  tx: TenantTransaction,
  invoiceId?: string,
  paidUpToReceiptId?: string,
): Promise<InvoiceRow[]> {
  const { rows } = await tx.query<InvoiceRow>(
    `SELECT invoice.id, invoice.number, invoice.description,
            invoice.period_starts_on::text AS "periodStartsOn",
            invoice.period_ends_on::text AS "periodEndsOn",
            invoice.months, invoice.monthly_price_minor::text AS "monthlyPrice",
            invoice.amount_minor::text AS amount,
            COALESCE((
              SELECT sum(receipt.amount_minor) FROM app.billing_receipts AS receipt
              WHERE receipt.company_id = invoice.company_id
                AND receipt.invoice_id = invoice.id
                AND ($3::uuid IS NULL OR receipt.created_at <= (
                  SELECT upto.created_at FROM app.billing_receipts AS upto
                  WHERE upto.id = $3::uuid))
            ), 0)::text AS paid,
            invoice.issued_on::text AS "issuedOn", invoice.due_on::text AS "dueOn",
            invoice.status, invoice.paid_on::text AS "paidOn",
            invoice.seller, invoice.customer
     FROM app.billing_invoices AS invoice
     WHERE invoice.company_id = app.current_company_id()
       AND ($1::uuid IS NULL OR invoice.id = $1::uuid)
     ORDER BY invoice.issued_on DESC, invoice.number DESC
     LIMIT $2`,
    [invoiceId ?? null, invoiceId ? 1 : 240, paidUpToReceiptId ?? null],
  );
  return rows;
}

const toDocument = (row: InvoiceRow): InvoiceDocument => ({
  number: row.number,
  description: row.description,
  periodStartsOn: row.periodStartsOn,
  periodEndsOn: row.periodEndsOn,
  months: row.months,
  monthlyPriceMinor: BigInt(row.monthlyPrice),
  amountMinor: BigInt(row.amount),
  issuedOn: row.issuedOn,
  dueOn: row.dueOn,
  status: row.status,
  paidOn: row.paidOn,
  seller: row.seller,
  customer: row.customer,
  paidMinor: BigInt(row.paid),
});

const today = async (tx: TenantTransaction) =>
  (
    await tx.query<{ today: string }>(
      "SELECT ((statement_timestamp() AT TIME ZONE 'Africa/Lusaka')::date)::text AS today",
    )
  ).rows[0]!.today;

const pdfReply = (reply: FastifyReply, fileName: string, file: Buffer) =>
  reply
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('content-disposition', `attachment; filename="${fileName}"`)
    .type('application/pdf')
    .send(file);

/** Billing (ADR 0033): the subscription, invoices and receipts. Read-only. */
export const billingRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  const authorize = <Result>(
    request: Parameters<typeof withAuthorizedCompanyTransaction>[1]['request'],
    companyId: string,
    operation: Parameters<typeof withAuthorizedCompanyTransaction<Result>>[2],
  ) =>
    withAuthorizedCompanyTransaction(
      options.database,
      {
        companyId,
        environment: options.environment,
        request,
        permission: 'billing.manage',
      },
      operation,
    );

  app.get(
    '/companies/:companyId/billing',
    { config: { permission: 'billing.manage' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      parse(noQuery, request.query);
      const result = await authorize(request, companyId, async (tx) => {
        const now = await today(tx);
        const subscription = await tx.query<{
          planName: string;
          monthlyPrice: string;
          status: string;
          billingEmail: string | null;
          startedOn: string;
        }>(
          `SELECT plan.name AS "planName", plan.monthly_price_minor::text AS "monthlyPrice",
                  subscription.status, subscription.billing_email AS "billingEmail",
                  subscription.started_on::text AS "startedOn"
           FROM app.company_subscriptions AS subscription
           JOIN app.billing_plans AS plan ON plan.code = subscription.plan_code
           WHERE subscription.company_id = app.current_company_id()`,
        );
        const receipts = await tx.query<{
          id: string;
          number: string;
          invoiceNumber: string;
          amount: string;
          method: PaymentMethod;
          reference: string;
          receivedOn: string;
        }>(
          `SELECT receipt.id, receipt.number, invoice.number AS "invoiceNumber",
                  receipt.amount_minor::text AS amount, receipt.method,
                  receipt.reference, receipt.received_on::text AS "receivedOn"
           FROM app.billing_receipts AS receipt
           JOIN app.billing_invoices AS invoice
             ON invoice.company_id = receipt.company_id AND invoice.id = receipt.invoice_id
           WHERE receipt.company_id = app.current_company_id()
           ORDER BY receipt.received_on DESC, receipt.number DESC
           LIMIT 240`,
        );
        const current = subscription.rows[0];
        return {
          subscription: current
            ? {
                ...current,
                monthlyPrice: formatBillingAmount(BigInt(current.monthlyPrice)),
              }
            : null,
          invoices: (await loadInvoices(tx)).map((row) => ({
            id: row.id,
            number: row.number,
            description: row.description,
            periodStartsOn: row.periodStartsOn,
            periodEndsOn: row.periodEndsOn,
            issuedOn: row.issuedOn,
            dueOn: row.dueOn,
            amount: formatBillingAmount(BigInt(row.amount)),
            paid: formatBillingAmount(BigInt(row.paid)),
            balance: formatBillingAmount(BigInt(row.amount) - BigInt(row.paid)),
            state: invoiceState(row.status, row.dueOn, now),
            paidOn: row.paidOn,
          })),
          receipts: receipts.rows.map((row) => ({
            ...row,
            amount: formatBillingAmount(BigInt(row.amount)),
          })),
        };
      });
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.get(
    '/companies/:companyId/billing/invoices/:invoiceId/pdf',
    { config: { permission: 'billing.manage' } },
    async (request, reply) => {
      const { companyId, invoiceId } = parse(invoiceParams, request.params);
      parse(noQuery, request.query);
      const invoice = await authorize(
        request,
        companyId,
        async (tx, principal) => {
          const found = (await loadInvoices(tx, invoiceId))[0];
          if (!found) throw new ApiError(404, notFound);
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'billing.document-downloaded',
            targetType: 'billing-invoice',
            targetId: found.id,
            metadata: { kind: 'invoice', format: 'pdf' },
          });
          return found;
        },
      );
      return pdfReply(
        reply,
        `invoice-${invoice.number}.pdf`,
        await invoicePdf(toDocument(invoice)),
      );
    },
  );

  app.get(
    '/companies/:companyId/billing/receipts/:receiptId/pdf',
    { config: { permission: 'billing.manage' } },
    async (request, reply) => {
      const { companyId, receiptId } = parse(receiptParams, request.params);
      parse(noQuery, request.query);
      const document = await authorize(
        request,
        companyId,
        async (tx, principal) => {
          const receipt = (
            await tx.query<{
              id: string;
              number: string;
              invoiceId: string;
              amount: string;
              method: PaymentMethod;
              reference: string;
              receivedOn: string;
            }>(
              `SELECT id, number, invoice_id AS "invoiceId", amount_minor::text AS amount,
                    method, reference, received_on::text AS "receivedOn"
             FROM app.billing_receipts
             WHERE company_id = app.current_company_id() AND id = $1`,
              [receiptId],
            )
          ).rows[0];
          if (!receipt) throw new ApiError(404, notFound);
          // "Paid to date" on a receipt counts payments up to and including it.
          const invoice = (
            await loadInvoices(tx, receipt.invoiceId, receipt.id)
          )[0]!;
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'billing.document-downloaded',
            targetType: 'billing-receipt',
            targetId: receipt.id,
            metadata: { kind: 'receipt', format: 'pdf' },
          });
          return { receipt, invoice };
        },
      );
      return pdfReply(
        reply,
        `receipt-${document.receipt.number}.pdf`,
        await receiptPdf({
          number: document.receipt.number,
          amountMinor: BigInt(document.receipt.amount),
          method: document.receipt.method,
          reference: document.receipt.reference,
          receivedOn: document.receipt.receivedOn,
          invoice: toDocument(document.invoice),
        }),
      );
    },
  );
};
