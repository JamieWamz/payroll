// Shapes and wording for Company → Billing (GET /billing, ADR 0033).
import { longDate } from './readiness';
import { zmw } from './payslip-types';

export interface BillingInvoice {
  id: string;
  number: string;
  description: string;
  periodStartsOn: string;
  periodEndsOn: string;
  issuedOn: string;
  dueOn: string;
  amount: string;
  paid: string;
  balance: string;
  state: 'paid' | 'void' | 'overdue' | 'due';
  paidOn: string | null;
}

export interface BillingReceipt {
  id: string;
  number: string;
  invoiceNumber: string;
  amount: string;
  method: string;
  reference: string;
  receivedOn: string;
}

export interface BillingOverview {
  subscription: {
    planName: string;
    monthlyPrice: string;
    status: string;
    billingEmail: string | null;
    startedOn: string;
  } | null;
  invoices: BillingInvoice[];
  receipts: BillingReceipt[];
}

const methods: Readonly<Record<string, string>> = {
  'bank-transfer': 'Bank transfer',
  'mobile-money': 'Mobile money',
  card: 'Card',
  cash: 'Cash',
  other: 'Other',
};

export const methodLabel = (method: string) => methods[method] ?? method;

/** "Paid on 5 January 2027", "Due by …", "Overdue since …", "Void". */
export function invoiceStatusText(invoice: BillingInvoice): string {
  const part =
    invoice.paid !== '0.00' && invoice.state !== 'paid'
      ? `, ${zmw(invoice.balance)} left to pay`
      : '';
  switch (invoice.state) {
    case 'paid':
      return invoice.paidOn ? `Paid on ${longDate(invoice.paidOn)}` : 'Paid';
    case 'void':
      return 'Void: nothing to pay';
    case 'overdue':
      return `Overdue since ${longDate(invoice.dueOn)}${part}`;
    default:
      return `Due by ${longDate(invoice.dueOn)}${part}`;
  }
}
