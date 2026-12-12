-- Up Migration
-- ADR 0023: previous-payroll comparison. A company uploads the payroll its
-- old system produced for a month and compares it, person by person, with
-- the same month's ZamPayroll run.
--
-- The uploaded cell grid is kept only while the comparison is open for
-- review (30 days) and is then cleared by app.purge_expired_payroll_comparisons(),
-- which the API runs hourly with the import-draft purge. The column choice
-- and the summary counts stay as the record of what was compared.
--
-- Grants: the runtime role may SELECT, INSERT and UPDATE (never DELETE).
-- Reads need payroll.view, writes payroll.create, through restrictive
-- policies on top of the tenant policy. The purge function is SECURITY
-- DEFINER, revoked from PUBLIC and granted to the runtime role only.

CREATE TABLE app.payroll_comparisons (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  payroll_run_id uuid NOT NULL,
  created_by_membership_id uuid NOT NULL,
  file_name varchar(160) NOT NULL CHECK (length(file_name) > 0),
  file_sha256 char(64) NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_kind varchar(8) NOT NULL CHECK (file_kind IN ('xlsx', 'csv', 'docx', 'pdf')),
  workbook jsonb CHECK (
    workbook IS NULL
    OR (jsonb_typeof(workbook) = 'object' AND octet_length(workbook::text) < 8388608)
  ),
  state jsonb NOT NULL CHECK (
    jsonb_typeof(state) = 'object' AND octet_length(state::text) < 65536
  ),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (
    jsonb_typeof(summary) = 'object' AND octet_length(summary::text) < 4096
  ),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT payroll_comparisons_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT payroll_comparisons_run_fk FOREIGN KEY (company_id, payroll_run_id)
    REFERENCES app.payroll_runs (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payroll_comparisons_creator_fk FOREIGN KEY (company_id, created_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payroll_comparisons_time_order
    CHECK (updated_at >= created_at AND expires_at > created_at)
);
CREATE INDEX payroll_comparisons_run ON app.payroll_comparisons (company_id, payroll_run_id, created_at DESC);
CREATE INDEX payroll_comparisons_expiry ON app.payroll_comparisons (expires_at)
  WHERE workbook IS NOT NULL;

ALTER TABLE app.payroll_comparisons ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payroll_comparisons FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_comparisons_migrator ON app.payroll_comparisons
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY payroll_comparisons_tenant ON app.payroll_comparisons TO zampayroll_app
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());
CREATE POLICY payroll_comparisons_read_scope ON app.payroll_comparisons
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('payroll.view')));
CREATE POLICY payroll_comparisons_insert_scope ON app.payroll_comparisons
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK ((SELECT app.has_permission('payroll.create')));
CREATE POLICY payroll_comparisons_update_scope ON app.payroll_comparisons
  AS RESTRICTIVE FOR UPDATE TO zampayroll_app
  USING ((SELECT app.has_permission('payroll.create')))
  WITH CHECK ((SELECT app.has_permission('payroll.create')));

REVOKE ALL ON app.payroll_comparisons FROM PUBLIC, zampayroll_app;
GRANT SELECT, INSERT, UPDATE ON app.payroll_comparisons TO zampayroll_app;

-- Clears expired grids for every company. Reads and writes nothing else and
-- returns only a count.
CREATE FUNCTION app.purge_expired_payroll_comparisons()
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  WITH purged AS (
    UPDATE app.payroll_comparisons
    SET workbook = NULL, updated_at = statement_timestamp()
    WHERE workbook IS NOT NULL AND expires_at < statement_timestamp()
    RETURNING 1
  )
  SELECT count(*)::integer FROM purged;
$function$;

REVOKE ALL ON FUNCTION app.purge_expired_payroll_comparisons() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_expired_payroll_comparisons() TO zampayroll_app;

-- Down Migration
DO $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.payroll_comparisons) THEN
    RAISE EXCEPTION 'payroll comparisons exist; they cannot be dropped by a down migration';
  END IF;
END
$function$;
DROP FUNCTION app.purge_expired_payroll_comparisons();
DROP TABLE app.payroll_comparisons;
