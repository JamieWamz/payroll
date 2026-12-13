-- Up Migration
-- ADR 0036: bank payment templates. CSV salary files built from finalized
-- net pay, in a layout the company's bank accepts. No bank is connected and
-- nothing is sent: the company downloads the file and authorises payment in
-- its own banking channel.
--
-- Tables:
--   bank_formats                 GLOBAL library of approved, reusable layouts.
--                                Structure only (headings, mappings, rules):
--                                never a company value, employee or account.
--                                Written only by an operator (migrator
--                                connection, npm run bank-formats); read by
--                                every company.
--   bank_format_submissions      a company's layout offered to the library.
--                                Tenant data. It reaches the library only when
--                                an operator validates and approves it; the
--                                approved copy is a new bank_formats row.
--   bank_payment_configurations  a company's own versioned layout plus its
--                                company values (for example a debit
--                                account). Pinned copy of the structure, so a
--                                library change never alters it.
--   bank_payment_exports         one row per downloaded file: which run, which
--                                configuration version, how many payments and
--                                the exact total. No account numbers.
--
-- Status (formats and configurations): unverified -> structurally_validated
-- -> bank_tested -> deprecated, forward only. Bank tested needs evidence:
-- for a library format the operator's evidence note, for a configuration a
-- bank reference recorded after at least one file was exported with it.
-- Structure is immutable once saved; a change is a new version.
--
-- Grants: the runtime role only reads bank_formats. It reads and inserts
-- submissions, configurations and exports for its own company, and updates
-- only a configuration's status columns (trigger-enforced). No DELETE on any
-- of them. Restrictive policies require payments.export for every tenant
-- read and write. Trigger functions are revoked from PUBLIC.

CREATE TABLE app.bank_formats (
  id uuid PRIMARY KEY,
  format_key varchar(64) NOT NULL CHECK (format_key ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000),
  bank_name varchar(80) NOT NULL CHECK (char_length(btrim(bank_name)) BETWEEN 2 AND 80),
  product_name varchar(100) NOT NULL CHECK (char_length(btrim(product_name)) BETWEEN 2 AND 100),
  origin varchar(24) NOT NULL CHECK (origin IN ('zampayroll', 'customer_submission')),
  status varchar(24) NOT NULL CHECK (status IN ('unverified', 'structurally_validated', 'bank_tested', 'deprecated')),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND octet_length(definition::text) <= 32768),
  evidence varchar(1000),
  approved_by varchar(120) NOT NULL CHECK (char_length(btrim(approved_by)) BETWEEN 2 AND 120),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  bank_tested_at timestamptz,
  deprecated_at timestamptz,
  CONSTRAINT bank_formats_key_version_unique UNIQUE (format_key, version),
  CONSTRAINT bank_formats_tested_evidence CHECK (
    status NOT IN ('bank_tested') OR (bank_tested_at IS NOT NULL AND char_length(btrim(coalesce(evidence, ''))) >= 10)
  ),
  CONSTRAINT bank_formats_deprecated_at CHECK ((status = 'deprecated') = (deprecated_at IS NOT NULL))
);

CREATE TABLE app.bank_format_submissions (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  submitted_by_membership_id uuid NOT NULL,
  bank_name varchar(80) NOT NULL CHECK (char_length(btrim(bank_name)) BETWEEN 2 AND 80),
  product_name varchar(100) NOT NULL CHECK (char_length(btrim(product_name)) BETWEEN 2 AND 100),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND octet_length(definition::text) <= 32768),
  review_status varchar(12) NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected')),
  review_note varchar(500),
  reviewed_by varchar(120),
  reviewed_at timestamptz,
  approved_format_id uuid REFERENCES app.bank_formats (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT bank_format_submissions_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT bank_format_submissions_company_fk FOREIGN KEY (company_id)
    REFERENCES app.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_format_submissions_submitter_fk FOREIGN KEY (company_id, submitted_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_format_submissions_review CHECK (
    (review_status = 'pending' AND reviewed_at IS NULL AND reviewed_by IS NULL AND approved_format_id IS NULL)
    OR (review_status = 'approved' AND reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL AND approved_format_id IS NOT NULL)
    OR (review_status = 'rejected' AND reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL AND approved_format_id IS NULL
        AND char_length(btrim(coalesce(review_note, ''))) >= 5)
  )
);
CREATE INDEX bank_format_submissions_pending_idx
  ON app.bank_format_submissions (created_at) WHERE review_status = 'pending';

CREATE TABLE app.bank_payment_configurations (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  lineage_id uuid NOT NULL,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000),
  name varchar(80) NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  bank_name varchar(80) NOT NULL CHECK (char_length(btrim(bank_name)) BETWEEN 2 AND 80),
  format_id uuid REFERENCES app.bank_formats (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  submission_id uuid,
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object' AND octet_length(definition::text) <= 32768),
  company_values jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(company_values) = 'object' AND octet_length(company_values::text) <= 8192),
  status varchar(24) NOT NULL CHECK (status IN ('unverified', 'structurally_validated', 'bank_tested', 'deprecated')),
  bank_test_reference varchar(120),
  bank_tested_by_membership_id uuid,
  bank_tested_at timestamptz,
  deprecated_at timestamptz,
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT bank_payment_configurations_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT bank_payment_configurations_lineage_version_unique UNIQUE (company_id, lineage_id, version),
  CONSTRAINT bank_payment_configurations_company_fk FOREIGN KEY (company_id)
    REFERENCES app.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_payment_configurations_creator_fk FOREIGN KEY (company_id, created_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_payment_configurations_tester_fk FOREIGN KEY (company_id, bank_tested_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_payment_configurations_submission_fk FOREIGN KEY (company_id, submission_id)
    REFERENCES app.bank_format_submissions (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_payment_configurations_tested CHECK (
    (bank_tested_at IS NULL) = (bank_test_reference IS NULL)
    AND (bank_tested_at IS NULL) = (bank_tested_by_membership_id IS NULL)
    AND (status <> 'bank_tested' OR bank_tested_at IS NOT NULL)
  ),
  CONSTRAINT bank_payment_configurations_deprecated_at CHECK ((status = 'deprecated') = (deprecated_at IS NOT NULL))
);
-- At most one usable version per lineage.
CREATE UNIQUE INDEX bank_payment_configurations_one_current
  ON app.bank_payment_configurations (company_id, lineage_id) WHERE status <> 'deprecated';

CREATE TABLE app.bank_payment_exports (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  payroll_run_id uuid NOT NULL,
  configuration_id uuid NOT NULL,
  configuration_version integer NOT NULL CHECK (configuration_version >= 1),
  format_id uuid REFERENCES app.bank_formats (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  payment_count integer NOT NULL CHECK (payment_count >= 1),
  excluded_count integer NOT NULL CHECK (excluded_count >= 0),
  total_minor bigint NOT NULL CHECK (total_minor > 0),
  excluded_minor bigint NOT NULL CHECK (excluded_minor >= 0),
  currency char(3) NOT NULL CHECK (currency = 'ZMW'),
  file_sha256 char(64) NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT bank_payment_exports_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT bank_payment_exports_company_fk FOREIGN KEY (company_id)
    REFERENCES app.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_payment_exports_run_fk FOREIGN KEY (company_id, payroll_run_id)
    REFERENCES app.payroll_runs (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_payment_exports_configuration_fk FOREIGN KEY (company_id, configuration_id)
    REFERENCES app.bank_payment_configurations (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT bank_payment_exports_creator_fk FOREIGN KEY (company_id, created_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX bank_payment_exports_run_idx
  ON app.bank_payment_exports (company_id, payroll_run_id, created_at DESC);
CREATE INDEX bank_payment_exports_configuration_idx
  ON app.bank_payment_exports (company_id, configuration_id);

-- Library formats: structure, origin and approval never change; status
-- only moves forward.
CREATE FUNCTION app.guard_bank_format()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF NEW.id <> OLD.id OR NEW.format_key <> OLD.format_key OR NEW.version <> OLD.version
    OR NEW.bank_name <> OLD.bank_name OR NEW.product_name <> OLD.product_name
    OR NEW.origin <> OLD.origin OR NEW.definition <> OLD.definition
    OR NEW.approved_by <> OLD.approved_by OR NEW.created_at <> OLD.created_at
  THEN
    RAISE EXCEPTION 'a bank format never changes; add a new version'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'unverified' AND NEW.status IN ('structurally_validated', 'deprecated'))
    OR (OLD.status = 'structurally_validated' AND NEW.status IN ('bank_tested', 'deprecated'))
    OR (OLD.status = 'bank_tested' AND NEW.status = 'deprecated')
  ) THEN
    RAISE EXCEPTION 'bank format status % cannot become %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_bank_format() FROM PUBLIC;
CREATE TRIGGER bank_formats_guard
  BEFORE UPDATE ON app.bank_formats
  FOR EACH ROW EXECUTE FUNCTION app.guard_bank_format();

-- Submissions: what was submitted never changes; review happens once.
CREATE FUNCTION app.guard_bank_format_submission()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id
    OR NEW.submitted_by_membership_id <> OLD.submitted_by_membership_id
    OR NEW.bank_name <> OLD.bank_name OR NEW.product_name <> OLD.product_name
    OR NEW.definition <> OLD.definition OR NEW.created_at <> OLD.created_at
    OR OLD.review_status <> 'pending'
  THEN
    RAISE EXCEPTION 'a bank format submission is reviewed once and never changed'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_bank_format_submission() FROM PUBLIC;
CREATE TRIGGER bank_format_submissions_guard
  BEFORE UPDATE ON app.bank_format_submissions
  FOR EACH ROW EXECUTE FUNCTION app.guard_bank_format_submission();

-- Configurations start structurally validated (the API validates before
-- saving). Structure and company values never change; a new version is a
-- new row. Bank tested needs an exported file first.
CREATE FUNCTION app.guard_bank_payment_configuration()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'structurally_validated' OR NEW.bank_tested_at IS NOT NULL
      OR NEW.deprecated_at IS NOT NULL
    THEN
      RAISE EXCEPTION 'a new bank payment configuration starts structurally validated'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id OR NEW.lineage_id <> OLD.lineage_id
    OR NEW.version <> OLD.version OR NEW.name <> OLD.name OR NEW.bank_name <> OLD.bank_name
    OR NEW.format_id IS DISTINCT FROM OLD.format_id
    OR NEW.submission_id IS DISTINCT FROM OLD.submission_id
    OR NEW.definition <> OLD.definition OR NEW.company_values <> OLD.company_values
    OR NEW.created_by_membership_id <> OLD.created_by_membership_id
    OR NEW.created_at <> OLD.created_at
    OR (OLD.bank_tested_at IS NOT NULL AND (
      NEW.bank_tested_at IS DISTINCT FROM OLD.bank_tested_at
      OR NEW.bank_test_reference IS DISTINCT FROM OLD.bank_test_reference
      OR NEW.bank_tested_by_membership_id IS DISTINCT FROM OLD.bank_tested_by_membership_id))
  THEN
    RAISE EXCEPTION 'a bank payment configuration never changes; save a new version'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'structurally_validated' AND NEW.status IN ('bank_tested', 'deprecated'))
    OR (OLD.status = 'bank_tested' AND NEW.status = 'deprecated')
  ) THEN
    RAISE EXCEPTION 'configuration status % cannot become %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;
  -- Whoever records the bank test is the signed-in member, never another.
  IF OLD.bank_tested_at IS NULL AND NEW.bank_tested_at IS NOT NULL
    AND app.current_membership_id() IS NOT NULL
    AND NEW.bank_tested_by_membership_id IS DISTINCT FROM app.current_membership_id()
  THEN
    RAISE EXCEPTION 'a bank test is recorded by the signed-in member'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'bank_tested' AND OLD.status <> 'bank_tested' AND NOT EXISTS (
    SELECT 1 FROM app.bank_payment_exports e
    WHERE e.company_id = NEW.company_id AND e.configuration_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'export a file with this configuration before recording a bank test'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_bank_payment_configuration() FROM PUBLIC;
CREATE TRIGGER bank_payment_configurations_guard
  BEFORE INSERT OR UPDATE ON app.bank_payment_configurations
  FOR EACH ROW EXECUTE FUNCTION app.guard_bank_payment_configuration();

-- The generic layout ZamPayroll defines itself. Structurally validated by
-- the test suite's round trip; no bank has tested it.
INSERT INTO app.bank_formats
  (id, format_key, version, bank_name, product_name, origin, status, definition, approved_by)
VALUES (
  '6f1c2a5e-8d1b-4b7e-9a3f-1b2c3d4e5f60',
  'zampayroll-standard-salary-csv', 1, 'Any bank', 'ZamPayroll standard salary CSV',
  'zampayroll', 'structurally_validated',
  '{"delimiter":",","encoding":"utf-8","lineEnding":"crlf","headerRow":true,"quoting":"as_needed",
    "amount":{"style":"decimal","decimalSeparator":"."},"dateFormat":"YYYY-MM-DD",
    "columns":[
      {"header":"Beneficiary name","source":{"kind":"field","field":"beneficiaryName"},"required":true,"characters":"any"},
      {"header":"Account number","source":{"kind":"field","field":"accountNumber"},"required":true,"characters":"any"},
      {"header":"Bank","source":{"kind":"field","field":"bankName"},"required":false,"characters":"any"},
      {"header":"Branch code","source":{"kind":"field","field":"branchCode"},"required":false,"characters":"any"},
      {"header":"Amount","source":{"kind":"field","field":"amount"},"required":true,"characters":"any"},
      {"header":"Currency","source":{"kind":"field","field":"currency"},"required":true,"characters":"any"},
      {"header":"Reference","source":{"kind":"field","field":"reference"},"required":true,"characters":"any"},
      {"header":"Payment date","source":{"kind":"field","field":"paymentDate"},"required":true,"characters":"any"},
      {"header":"Employee number","source":{"kind":"field","field":"employeeNumber"},"required":false,"characters":"any"}
    ]}'::jsonb,
  'ZamPayroll'
);

-- Grants. Default privileges would give the runtime role more, so revoke
-- everything and grant only what the API needs.
REVOKE ALL ON app.bank_formats, app.bank_format_submissions,
  app.bank_payment_configurations, app.bank_payment_exports
  FROM zampayroll_app, PUBLIC;
GRANT SELECT ON app.bank_formats TO zampayroll_app;
GRANT SELECT, INSERT ON app.bank_format_submissions, app.bank_payment_exports TO zampayroll_app;
GRANT SELECT, INSERT ON app.bank_payment_configurations TO zampayroll_app;
GRANT UPDATE (status, bank_test_reference, bank_tested_by_membership_id, bank_tested_at, deprecated_at)
  ON app.bank_payment_configurations TO zampayroll_app;

ALTER TABLE app.bank_format_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.bank_format_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY bank_format_submissions_migrator ON app.bank_format_submissions
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY bank_format_submissions_tenant ON app.bank_format_submissions TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
CREATE POLICY bank_format_submissions_read_scope ON app.bank_format_submissions
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('payments.export')));
CREATE POLICY bank_format_submissions_insert_scope ON app.bank_format_submissions
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK ((SELECT app.has_permission('payments.export'))
              AND submitted_by_membership_id = app.current_membership_id()
              AND review_status = 'pending');

ALTER TABLE app.bank_payment_configurations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.bank_payment_configurations FORCE ROW LEVEL SECURITY;
CREATE POLICY bank_payment_configurations_migrator ON app.bank_payment_configurations
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY bank_payment_configurations_tenant ON app.bank_payment_configurations TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
CREATE POLICY bank_payment_configurations_read_scope ON app.bank_payment_configurations
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('payments.export')));
CREATE POLICY bank_payment_configurations_insert_scope ON app.bank_payment_configurations
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK ((SELECT app.has_permission('payments.export'))
              AND created_by_membership_id = app.current_membership_id());
CREATE POLICY bank_payment_configurations_update_scope ON app.bank_payment_configurations
  AS RESTRICTIVE FOR UPDATE TO zampayroll_app
  USING ((SELECT app.has_permission('payments.export')))
  WITH CHECK ((SELECT app.has_permission('payments.export')));

ALTER TABLE app.bank_payment_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.bank_payment_exports FORCE ROW LEVEL SECURITY;
CREATE POLICY bank_payment_exports_migrator ON app.bank_payment_exports
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY bank_payment_exports_tenant ON app.bank_payment_exports TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
CREATE POLICY bank_payment_exports_read_scope ON app.bank_payment_exports
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('payments.export')));
CREATE POLICY bank_payment_exports_insert_scope ON app.bank_payment_exports
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK ((SELECT app.has_permission('payments.export'))
              AND created_by_membership_id = app.current_membership_id());

-- Down Migration

DROP TABLE app.bank_payment_exports;
DROP TRIGGER bank_payment_configurations_guard ON app.bank_payment_configurations;
DROP FUNCTION app.guard_bank_payment_configuration();
DROP TABLE app.bank_payment_configurations;
DROP TABLE app.bank_format_submissions;
DROP FUNCTION app.guard_bank_format_submission();
DROP TABLE app.bank_formats;
DROP FUNCTION app.guard_bank_format();
