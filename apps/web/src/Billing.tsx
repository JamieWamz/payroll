import { download } from './api';
import { ActionButton, DataTable, Loading } from './components';
import { longDate } from './readiness';
import { zmw } from './payslip-types';
import { EmptyState } from './ui/Feedback';
import { Section } from './ui/Layout';
import { useRemote } from './useRemote';
import './ui/profile.css';
import './ui/billing.css';
import type { CompanyProps } from './Workspace';
import {
  methodLabel,
  invoiceStatusText,
  type BillingOverview,
} from './billing-types';

/**
 * Company → Billing (ADR 0033): the subscription, its invoices and the
 * receipt for every payment. Read-only; figures come from the API.
 */
export function Billing({ base }: CompanyProps) {
  const { data, error } = useRemote<BillingOverview>(`${base}/billing`);
  if (!data) return <Loading error={error} />;
  const { subscription, invoices, receipts } = data;

  return (
    <div className="billing">
      <Section title="Your plan" variant="plain">
        {subscription ? (
          <dl className="detail-values">
            <div>
              <dt>Plan</dt>
              <dd>{subscription.planName}</dd>
            </div>
            <div>
              <dt>Price</dt>
              <dd>{zmw(subscription.monthlyPrice)} a month</dd>
            </div>
            <div>
              <dt>Since</dt>
              <dd>{longDate(subscription.startedOn)}</dd>
            </div>
            <div>
              <dt>Invoices also go to</dt>
              <dd className={subscription.billingEmail ? undefined : 'muted'}>
                {subscription.billingEmail ?? 'Only the company Owner'}
              </dd>
            </div>
            {subscription.status !== 'active' && (
              <div>
                <dt>Status</dt>
                <dd>Cancelled</dd>
              </div>
            )}
          </dl>
        ) : (
          <EmptyState title="No plan yet">
            <p>
              Your plan is set up when you subscribe. Invoices and receipts will
              appear here, and the Owner gets each one by email.
            </p>
          </EmptyState>
        )}
      </Section>

      {(invoices.length > 0 || subscription) && (
        <Section
          title="Invoices"
          variant="plain"
          description="Use the invoice number as your payment reference."
        >
          <DataTable
            caption="Every invoice, newest first"
            empty="No invoices yet."
            phoneColumns={[0, 2, 3]}
            columns={['Invoice', 'Period', 'Amount', '']}
            rows={invoices.map((invoice) => [
              <span className="run-person" key="number">
                <strong>{invoice.number}</strong>
                <small>{invoiceStatusText(invoice)}</small>
              </span>,
              `${longDate(invoice.periodStartsOn)} to ${longDate(invoice.periodEndsOn)}, issued ${longDate(invoice.issuedOn)}`,
              zmw(invoice.amount),
              <ActionButton
                key="download"
                action={() =>
                  download(
                    `${base}/billing/invoices/${invoice.id}/pdf`,
                    `invoice-${invoice.number}.pdf`,
                  )
                }
              >
                Download
              </ActionButton>,
            ])}
          />
        </Section>
      )}

      {receipts.length > 0 && (
        <Section title="Receipts" variant="plain">
          <DataTable
            caption="Every receipt, newest first"
            phoneColumns={[0, 1, 3]}
            columns={['Receipt', 'Amount', 'Paid by', '']}
            rows={receipts.map((receipt) => [
              <span className="run-person" key="number">
                <strong>{receipt.number}</strong>
                <small>
                  For {receipt.invoiceNumber}, received{' '}
                  {longDate(receipt.receivedOn)}
                </small>
              </span>,
              zmw(receipt.amount),
              `${methodLabel(receipt.method)}, ${receipt.reference}`,
              <ActionButton
                key="download"
                action={() =>
                  download(
                    `${base}/billing/receipts/${receipt.id}/pdf`,
                    `receipt-${receipt.number}.pdf`,
                  )
                }
              >
                Download
              </ActionButton>,
            ])}
          />
        </Section>
      )}
    </div>
  );
}
