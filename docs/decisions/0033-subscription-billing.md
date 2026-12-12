# ADR 0033: Subscription billing, invoices and receipts

- Status: Accepted
- Date: 2026-12-12

## Context

ZamPayroll charges customer companies a subscription. ADR 0016 listed a
billing module as deferred, and only the `billing.manage` permission (Owner
only) existed. Customers need an invoice before they pay and a receipt after,
by email and on record, and the owner needs both to be numbered, unchangeable
and easy to find.

Three things are not decided yet and must not be guessed:

- **Payment provider.** No card, mobile-money or bank collection service is
  connected, and CLAUDE.md forbids a live adapter without the provider's
  approved specification and credentials.
- **Prices and plans.** Not set by the owner yet.
- **VAT.** Whether the seller is VAT-registered, and whether its invoices must
  go through ZRA Smart Invoice, is not confirmed (open question P41).

## Decision

1. **Operator-run, provider-neutral.** An operator, with the deployment
   operator connection (as for workspace invitations), sets the seller details,
   adds plans, subscribes a company, issues invoices and records payments with
   `npm run billing --workspace @zampayroll/api -- <command>` (runbook section
   9). A future payment provider would call the same `recordPayment` step from
   a verified webhook; nothing else changes.
2. **Plans are immutable.** A plan has a code, a name and a monthly price in
   minor units. Its name and price never change (a trigger allows only
   retiring it), so past invoices keep meaning what they said; a new price is
   a new plan.
3. **Invoices.** An invoice bills a company's current plan for whole months
   from the 1st of a month (1 to 36 months), due 0 to 90 days after issue
   (default 14). It is numbered `INV-<year>-<5 digits>` from a per-year
   counter, and snapshots the seller and the customer (name, code, address,
   TPIN from the company's payroll settings). One open or paid invoice per
   company and period start: no double billing. Its figures never change; it
   is only paid (by the receipt trigger) or voided while nothing has been paid
   against it, with a reason.
4. **Receipts.** Every payment gets a receipt numbered `RCT-<year>-<5
digits>`: amount, method (bank transfer, mobile money, card, cash, other),
   reference, date received and who recorded it. The database refuses a
   payment against an invoice that is not open, a payment above the balance,
   and the same reference twice for an invoice; the payment that settles the
   balance marks the invoice paid. Receipts are never changed or removed.
5. **Who hears about it.** Issuing an invoice or recording a payment queues an
   email (`billing-invoice`, `billing-receipt`) to every active member with
   `billing.manage` (the Owner) and to the subscription's billing email, and
   an in-app notice to those members, in the same transaction. Emails carry
   the numbers, amounts and due date, and link to **Company → Billing**; the
   PDFs are downloaded there.
6. **Who sees it.** `GET /billing`, `GET /billing/invoices/:id/pdf` and
   `GET /billing/receipts/:id/pdf` need `billing.manage`. The runtime role may
   only read the billing tables (restrictive RLS on `billing.manage`); it has
   no write privilege on any of them and no access to the seller row or the
   counters. Downloads append `billing.document-downloaded`.
7. **No VAT.** Invoices and receipts charge no VAT and say so, until P41 is
   answered. Adding VAT later means a verified, effective-dated rate and new
   invoice fields, not a change to issued invoices.

## Consequences

- Customers get numbered invoices and receipts by email and in the app, with
  nothing to configure.
- Every invoice and payment is an operator step until a provider is chosen;
  the runbook covers it.
- Partial payments work; credit notes and refunds do not exist yet. A wrong
  invoice with no payments is voided and reissued; one with payments needs a
  credit-note workflow (not built).
- Invoices and receipts are in ZMW only.
