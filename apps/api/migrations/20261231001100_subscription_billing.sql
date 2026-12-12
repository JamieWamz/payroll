-- Up Migration
-- ADR 0033: subscription billing records. ZamPayroll invoices each customer
-- company for its plan and issues a receipt for every payment received. No
-- payment provider is connected: an operator issues invoices and records
-- payments (bank transfer, mobile money, card, cash) with the deployment
-- operator connection, as for workspace invitations. Customers see and
-- download their invoices and receipts; nobody edits them.
--
-- Tables:
--   billing_seller          one row: who issues the invoices (operator-set)
--   billing_plans           plans and monthly prices (operator-set, global)
--   company_subscriptions   each company's plan and billing email
--   billing_number_counters the next invoice and receipt number per year
--   billing_invoices        issued invoices with seller and customer snapshots
--   billing_receipts        one receipt per payment, never changed
--
-- Money is bigint minor units of ZMW. No VAT is charged: whether the seller
-- is VAT-registered is an open question (docs/open-questions.md), and no
-- rate is assumed.
--
-- Grants: the runtime role only reads billing_plans (to name a plan),
-- company_subscriptions, billing_invoices and billing_receipts, and those
-- tenant reads need billing.manage (restrictive policies). It has no
-- INSERT, UPDATE or DELETE on any billing table, and no access to the
-- seller row or the counters. Trigger functions are revoked from PUBLIC.

CREATE TABLE app.billing_seller (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  legal_name varchar(120) NOT NULL CHECK (char_length(btrim(legal_name)) BETWEEN 2 AND 120),
  address varchar(300) NOT NULL CHECK (char_length(btrim(address)) BETWEEN 2 AND 300),
  tpin char(10) CHECK (tpin ~ '^[0-9]{10}$'),
  email varchar(254) NOT NULL CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  phone varchar(32),
  payment_instructions varchar(600) NOT NULL
    CHECK (char_length(btrim(payment_instructions)) BETWEEN 5 AND 600),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE TABLE app.billing_plans (
  code varchar(32) PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  name varchar(80) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 80),
  monthly_price_minor bigint NOT NULL CHECK (monthly_price_minor BETWEEN 1 AND 100000000000),
  currency char(3) NOT NULL DEFAULT 'ZMW' CHECK (currency = 'ZMW'),
  status varchar(8) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

-- A plan's name and price never change, so past invoices keep meaning what
-- they said; a new price is a new plan. Only active -> retired is allowed.
CREATE FUNCTION app.guard_billing_plan()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF NEW.code <> OLD.code OR NEW.name <> OLD.name
    OR NEW.monthly_price_minor <> OLD.monthly_price_minor
    OR NEW.currency <> OLD.currency OR NEW.created_at <> OLD.created_at
    OR NOT (OLD.status = 'active' AND NEW.status = 'retired')
  THEN
    RAISE EXCEPTION 'a billing plan can only be retired; add a new plan for a new price'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_billing_plan() FROM PUBLIC;
CREATE TRIGGER billing_plans_guard
  BEFORE UPDATE ON app.billing_plans
  FOR EACH ROW EXECUTE FUNCTION app.guard_billing_plan();

CREATE TABLE app.company_subscriptions (
  company_id uuid PRIMARY KEY REFERENCES app.companies (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  plan_code varchar(32) NOT NULL REFERENCES app.billing_plans (code)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  billing_email varchar(254) CHECK (billing_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  status varchar(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  started_on date NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE TABLE app.billing_number_counters (
  kind varchar(8) NOT NULL CHECK (kind IN ('invoice', 'receipt')),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2999),
  last_number integer NOT NULL CHECK (last_number BETWEEN 1 AND 99999),
  PRIMARY KEY (kind, year)
);

CREATE TABLE app.billing_invoices (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES app.companies (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  number varchar(16) NOT NULL UNIQUE CHECK (number ~ '^INV-[0-9]{4}-[0-9]{5}$'),
  plan_code varchar(32) NOT NULL REFERENCES app.billing_plans (code)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  description varchar(200) NOT NULL CHECK (char_length(btrim(description)) BETWEEN 2 AND 200),
  period_starts_on date NOT NULL,
  period_ends_on date NOT NULL,
  months smallint NOT NULL CHECK (months BETWEEN 1 AND 36),
  monthly_price_minor bigint NOT NULL CHECK (monthly_price_minor > 0),
  amount_minor bigint NOT NULL,
  currency char(3) NOT NULL DEFAULT 'ZMW' CHECK (currency = 'ZMW'),
  issued_on date NOT NULL,
  due_on date NOT NULL,
  seller jsonb NOT NULL CHECK (jsonb_typeof(seller) = 'object'),
  customer jsonb NOT NULL CHECK (jsonb_typeof(customer) = 'object'),
  status varchar(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'void')),
  paid_on date,
  void_reason varchar(300),
  voided_at timestamptz,
  issued_by varchar(80) NOT NULL CHECK (char_length(btrim(issued_by)) BETWEEN 2 AND 80),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  CONSTRAINT billing_invoices_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT billing_invoices_period_check CHECK (period_ends_on >= period_starts_on),
  CONSTRAINT billing_invoices_due_check CHECK (due_on >= issued_on),
  CONSTRAINT billing_invoices_amount_check
    CHECK (amount_minor = monthly_price_minor * months),
  CONSTRAINT billing_invoices_paid_check CHECK ((status = 'paid') = (paid_on IS NOT NULL)),
  CONSTRAINT billing_invoices_void_check CHECK (
    (status = 'void') = (voided_at IS NOT NULL AND void_reason IS NOT NULL)
  )
);
CREATE INDEX billing_invoices_company ON app.billing_invoices (company_id, issued_on DESC);
-- One open or paid invoice per company and period start: no double billing.
CREATE UNIQUE INDEX billing_invoices_one_per_period
  ON app.billing_invoices (company_id, period_starts_on) WHERE status <> 'void';

CREATE TABLE app.billing_receipts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  number varchar(16) NOT NULL UNIQUE CHECK (number ~ '^RCT-[0-9]{4}-[0-9]{5}$'),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL DEFAULT 'ZMW' CHECK (currency = 'ZMW'),
  method varchar(16) NOT NULL
    CHECK (method IN ('bank-transfer', 'mobile-money', 'card', 'cash', 'other')),
  reference varchar(80) NOT NULL CHECK (char_length(btrim(reference)) BETWEEN 1 AND 80),
  received_on date NOT NULL,
  recorded_by varchar(80) NOT NULL CHECK (char_length(btrim(recorded_by)) BETWEEN 2 AND 80),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT billing_receipts_invoice_fk FOREIGN KEY (company_id, invoice_id)
    REFERENCES app.billing_invoices (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX billing_receipts_invoice ON app.billing_receipts (company_id, invoice_id);
-- The same payment reference is recorded once per invoice.
CREATE UNIQUE INDEX billing_receipts_reference
  ON app.billing_receipts (invoice_id, method, lower(btrim(reference)));

-- An invoice changes only by being paid (set by the receipt trigger) or
-- voided while nothing has been paid against it. Its figures never change.
CREATE FUNCTION app.guard_billing_invoice()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id
    OR NEW.number <> OLD.number OR NEW.plan_code <> OLD.plan_code
    OR NEW.description <> OLD.description
    OR NEW.period_starts_on <> OLD.period_starts_on
    OR NEW.period_ends_on <> OLD.period_ends_on OR NEW.months <> OLD.months
    OR NEW.monthly_price_minor <> OLD.monthly_price_minor
    OR NEW.amount_minor <> OLD.amount_minor OR NEW.currency <> OLD.currency
    OR NEW.issued_on <> OLD.issued_on OR NEW.due_on <> OLD.due_on
    OR NEW.seller <> OLD.seller OR NEW.customer <> OLD.customer
    OR NEW.issued_by <> OLD.issued_by OR NEW.created_at <> OLD.created_at
    OR NEW.version <> OLD.version + 1
    OR OLD.status <> 'open'
    OR NEW.status NOT IN ('paid', 'void')
  THEN
    RAISE EXCEPTION 'an issued invoice can only be paid or voided while open'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'void' AND EXISTS (
    SELECT 1 FROM app.billing_receipts AS receipt WHERE receipt.invoice_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'an invoice with payments cannot be voided'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_billing_invoice() FROM PUBLIC;
CREATE TRIGGER billing_invoices_guard
  BEFORE UPDATE ON app.billing_invoices
  FOR EACH ROW EXECUTE FUNCTION app.guard_billing_invoice();

-- A payment goes only against an open invoice, never past what is owed, and
-- the payment that settles the balance marks the invoice paid.
CREATE FUNCTION app.apply_billing_receipt()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
DECLARE
  invoice record;
  paid bigint;
BEGIN
  SELECT status, amount_minor, issued_on INTO invoice
  FROM app.billing_invoices
  WHERE company_id = NEW.company_id AND id = NEW.invoice_id
  FOR UPDATE;
  IF invoice.status IS DISTINCT FROM 'open' THEN
    RAISE EXCEPTION 'payments are recorded only against an open invoice'
      USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(sum(amount_minor), 0) INTO paid
  FROM app.billing_receipts
  WHERE company_id = NEW.company_id AND invoice_id = NEW.invoice_id;
  IF paid + NEW.amount_minor > invoice.amount_minor THEN
    RAISE EXCEPTION 'the payment is more than the invoice balance'
      USING ERRCODE = '23514';
  END IF;
  IF paid + NEW.amount_minor = invoice.amount_minor THEN
    UPDATE app.billing_invoices
    SET status = 'paid', paid_on = NEW.received_on, version = version + 1
    WHERE company_id = NEW.company_id AND id = NEW.invoice_id;
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.apply_billing_receipt() FROM PUBLIC;
CREATE TRIGGER billing_receipts_apply
  BEFORE INSERT ON app.billing_receipts
  FOR EACH ROW EXECUTE FUNCTION app.apply_billing_receipt();

CREATE FUNCTION app.refuse_billing_receipt_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  RAISE EXCEPTION 'a receipt is never changed' USING ERRCODE = '23514';
END
$function$;
REVOKE ALL ON FUNCTION app.refuse_billing_receipt_change() FROM PUBLIC;
-- Removal needs the operator connection (the runtime role has no DELETE),
-- as for invoices, so synthetic test companies can still be cleaned up.
CREATE TRIGGER billing_receipts_immutable
  BEFORE UPDATE ON app.billing_receipts
  FOR EACH ROW EXECUTE FUNCTION app.refuse_billing_receipt_change();

-- Grants. Default privileges would give the runtime role write access, so
-- revoke everything and grant reads only where needed.
REVOKE ALL ON app.billing_seller, app.billing_plans, app.company_subscriptions,
  app.billing_number_counters, app.billing_invoices, app.billing_receipts
  FROM zampayroll_app, PUBLIC;
GRANT SELECT ON app.billing_plans, app.company_subscriptions,
  app.billing_invoices, app.billing_receipts TO zampayroll_app;

ALTER TABLE app.company_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.company_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY company_subscriptions_migrator ON app.company_subscriptions
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY company_subscriptions_tenant ON app.company_subscriptions
  FOR SELECT TO zampayroll_app
  USING (company_id = app.current_company_id());
CREATE POLICY company_subscriptions_read_scope ON app.company_subscriptions
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('billing.manage')));

ALTER TABLE app.billing_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.billing_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_invoices_migrator ON app.billing_invoices
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY billing_invoices_tenant ON app.billing_invoices
  FOR SELECT TO zampayroll_app
  USING (company_id = app.current_company_id());
CREATE POLICY billing_invoices_read_scope ON app.billing_invoices
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('billing.manage')));

ALTER TABLE app.billing_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.billing_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY billing_receipts_migrator ON app.billing_receipts
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY billing_receipts_tenant ON app.billing_receipts
  FOR SELECT TO zampayroll_app
  USING (company_id = app.current_company_id());
CREATE POLICY billing_receipts_read_scope ON app.billing_receipts
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('billing.manage')));

-- Down Migration

DROP TABLE app.billing_receipts;
DROP FUNCTION app.refuse_billing_receipt_change();
DROP FUNCTION app.apply_billing_receipt();
DROP TABLE app.billing_invoices;
DROP FUNCTION app.guard_billing_invoice();
DROP TABLE app.billing_number_counters;
DROP TABLE app.company_subscriptions;
DROP TABLE app.billing_plans;
DROP FUNCTION app.guard_billing_plan();
DROP TABLE app.billing_seller;
