import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Billing } from './Billing';
import { invoiceStatusText, type BillingInvoice } from './billing-types';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

// Fictional billing records.
const invoice = (overrides: Partial<BillingInvoice> = {}): BillingInvoice => ({
  id: 'i-1',
  number: 'INV-2027-00001',
  description: 'Fixture Standard subscription, 3 months',
  periodStartsOn: '2027-01-01',
  periodEndsOn: '2027-03-31',
  issuedOn: '2027-01-02',
  dueOn: '2027-01-16',
  amount: '1350.00',
  paid: '0.00',
  balance: '1350.00',
  state: 'due',
  paidOn: null,
  ...overrides,
});

describe('billing', () => {
  it('shows the plan, invoices with their state and receipts to download', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          subscription: {
            planName: 'Fixture Standard',
            monthlyPrice: '450.00',
            status: 'active',
            billingEmail: null,
            startedOn: '2027-01-01',
          },
          invoices: [
            invoice({
              paid: '1350.00',
              balance: '0.00',
              state: 'paid',
              paidOn: '2027-01-08',
            }),
          ],
          receipts: [
            {
              id: 'r-1',
              number: 'RCT-2027-00001',
              invoiceNumber: 'INV-2027-00001',
              amount: '1350.00',
              method: 'mobile-money',
              reference: 'MM-1',
              receivedOn: '2027-01-08',
            },
          ],
        }),
      ),
    );
    render(<Billing base="/companies/c" csrf="t" />);
    expect(await screen.findByText('Fixture Standard')).toBeInTheDocument();
    expect(screen.getByText('K 450.00 a month')).toBeInTheDocument();
    expect(screen.getByText('Only the company Owner')).toBeInTheDocument();
    const invoices = screen.getByRole('region', { name: 'Invoices' });
    expect(
      within(invoices).getAllByText('Paid on 8 January 2027')[0],
    ).toBeInTheDocument();
    const receipts = screen.getByRole('region', { name: 'Receipts' });
    expect(
      within(receipts).getAllByText('Mobile money, MM-1')[0],
    ).toBeInTheDocument();
    expect(
      within(receipts).getAllByRole('button', { name: 'Download' }).length,
    ).toBeGreaterThan(0);
  });

  it('says when there is no plan yet', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({ subscription: null, invoices: [], receipts: [] }),
      ),
    );
    render(<Billing base="/companies/c" csrf="t" />);
    expect(
      await screen.findByRole('heading', { name: 'No plan yet' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Invoices' })).toBeNull();
  });

  it('words each invoice state, with what is left after a part payment', () => {
    expect(invoiceStatusText(invoice())).toBe('Due by 16 January 2027');
    expect(
      invoiceStatusText(
        invoice({ state: 'overdue', paid: '1000.00', balance: '350.00' }),
      ),
    ).toBe('Overdue since 16 January 2027, K 350.00 left to pay');
    expect(invoiceStatusText(invoice({ state: 'void' }))).toBe(
      'Void: nothing to pay',
    );
  });
});
