-- Up Migration
-- Excel employee import wizard: short-lived review drafts, committed import
-- batches with per-employee items for an undo, and per-company column memory.
-- See docs/decisions/0015-employee-import-wizard.md.

CREATE TABLE app.employee_import_drafts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  created_by_membership_id uuid NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'committed', 'cancelled', 'expired')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  file_name varchar(160) NOT NULL CHECK (length(file_name) > 0),
  file_sha256 char(64) NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_kind varchar(8) NOT NULL CHECK (file_kind IN ('xlsx', 'csv')),
  -- Extracted cell grids. Cleared on commit, cancellation and expiry.
  workbook jsonb CHECK (
    workbook IS NULL
    OR (jsonb_typeof(workbook) = 'object' AND octet_length(workbook::text) < 8388608)
  ),
  state jsonb NOT NULL CHECK (
    jsonb_typeof(state) = 'object' AND octet_length(state::text) < 1048576
  ),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT employee_import_drafts_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT employee_import_drafts_company_fk FOREIGN KEY (company_id)
    REFERENCES app.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_import_drafts_creator_fk FOREIGN KEY (company_id, created_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_import_drafts_grid_only_while_open
    CHECK (status = 'open' OR workbook IS NULL),
  CONSTRAINT employee_import_drafts_time_order
    CHECK (updated_at >= created_at AND expires_at > created_at)
);
CREATE INDEX employee_import_drafts_expiry ON app.employee_import_drafts (expires_at)
  WHERE workbook IS NOT NULL;

CREATE TABLE app.employee_import_batches (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  committed_by_membership_id uuid NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  status varchar(16) NOT NULL DEFAULT 'committed'
    CHECK (status IN ('committed', 'reverted')),
  reverted_by_membership_id uuid,
  reverted_at timestamptz,
  file_name varchar(160) NOT NULL,
  file_sha256 char(64) NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  created_count integer NOT NULL CHECK (created_count >= 0),
  updated_count integer NOT NULL CHECK (updated_count >= 0),
  skipped_count integer NOT NULL CHECK (skipped_count >= 0),
  report jsonb NOT NULL CHECK (
    jsonb_typeof(report) = 'object' AND octet_length(report::text) < 4194304
  ),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  CONSTRAINT employee_import_batches_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT employee_import_batches_one_per_draft UNIQUE (company_id, draft_id),
  CONSTRAINT employee_import_batches_draft_fk FOREIGN KEY (company_id, draft_id)
    REFERENCES app.employee_import_drafts (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_import_batches_committer_fk FOREIGN KEY (company_id, committed_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_import_batches_reverter_fk FOREIGN KEY (company_id, reverted_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_import_batches_revert_fields CHECK (
    (status = 'committed' AND reverted_by_membership_id IS NULL AND reverted_at IS NULL)
    OR (status = 'reverted' AND reverted_by_membership_id IS NOT NULL AND reverted_at >= committed_at)
  )
);
CREATE INDEX employee_import_batches_history
  ON app.employee_import_batches (company_id, committed_at DESC);

-- What a batch wrote, so an undo can prove nothing changed since.
-- employee_id deliberately has no foreign key: an undo removes created
-- employees while the batch history remains.
CREATE TABLE app.employee_import_batch_items (
  company_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  action varchar(8) NOT NULL CHECK (action IN ('created', 'updated')),
  employee_number varchar(64) NOT NULL,
  written jsonb NOT NULL CHECK (jsonb_typeof(written) = 'object' AND octet_length(written::text) < 4096),
  before jsonb CHECK (
    before IS NULL OR (jsonb_typeof(before) = 'object' AND octet_length(before::text) < 32768)
  ),
  PRIMARY KEY (company_id, batch_id, employee_id),
  CONSTRAINT employee_import_batch_items_batch_fk FOREIGN KEY (company_id, batch_id)
    REFERENCES app.employee_import_batches (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_import_batch_items_before_for_updates
    CHECK ((action = 'created') = (before IS NULL))
);

-- Header text a company mapped before, never cell values.
CREATE TABLE app.employee_import_column_memory (
  company_id uuid NOT NULL,
  normalized_header varchar(200) NOT NULL CHECK (length(normalized_header) > 0),
  field varchar(40) NOT NULL CHECK (field ~ '^[A-Za-z]+$'),
  updated_by_membership_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (company_id, normalized_header),
  CONSTRAINT employee_import_column_memory_company_fk FOREIGN KEY (company_id)
    REFERENCES app.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_import_column_memory_member_fk FOREIGN KEY (company_id, updated_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
);

ALTER TABLE app.employee_import_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.employee_import_drafts FORCE ROW LEVEL SECURITY;
ALTER TABLE app.employee_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.employee_import_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE app.employee_import_batch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.employee_import_batch_items FORCE ROW LEVEL SECURITY;
ALTER TABLE app.employee_import_column_memory ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.employee_import_column_memory FORCE ROW LEVEL SECURITY;

CREATE POLICY employee_import_drafts_migrator ON app.employee_import_drafts
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY employee_import_batches_migrator ON app.employee_import_batches
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY employee_import_batch_items_migrator ON app.employee_import_batch_items
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY employee_import_column_memory_migrator ON app.employee_import_column_memory
  TO zampayroll_migrator USING (true) WITH CHECK (true);

CREATE POLICY employee_import_drafts_tenant ON app.employee_import_drafts TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
CREATE POLICY employee_import_batches_tenant_select ON app.employee_import_batches FOR SELECT TO zampayroll_app
  USING (company_id = app.current_company_id());
CREATE POLICY employee_import_batches_tenant_insert ON app.employee_import_batches FOR INSERT TO zampayroll_app
  WITH CHECK (company_id = app.current_company_id());
CREATE POLICY employee_import_batch_items_tenant_select ON app.employee_import_batch_items FOR SELECT TO zampayroll_app
  USING (company_id = app.current_company_id());
CREATE POLICY employee_import_batch_items_tenant_insert ON app.employee_import_batch_items FOR INSERT TO zampayroll_app
  WITH CHECK (company_id = app.current_company_id());
CREATE POLICY employee_import_column_memory_tenant ON app.employee_import_column_memory TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());

-- Runtime privileges: no deletes anywhere; batches and items are append-only
-- for the runtime role and change only through app.revert_employee_import.
REVOKE ALL ON TABLE
  app.employee_import_drafts,
  app.employee_import_batches,
  app.employee_import_batch_items,
  app.employee_import_column_memory
FROM zampayroll_app;
GRANT SELECT, INSERT, UPDATE ON app.employee_import_drafts, app.employee_import_column_memory TO zampayroll_app;
GRANT SELECT, INSERT ON app.employee_import_batches, app.employee_import_batch_items TO zampayroll_app;

-- Clears expired drafts' cell grids for every company. It reads and writes
-- nothing else and returns only a count.
CREATE FUNCTION app.purge_expired_import_drafts()
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  WITH purged AS (
    UPDATE app.employee_import_drafts
    SET workbook = NULL, status = 'expired', updated_at = statement_timestamp()
    WHERE status = 'open' AND expires_at < statement_timestamp()
    RETURNING 1
  )
  SELECT count(*)::integer FROM purged;
$function$;

REVOKE ALL ON FUNCTION app.purge_expired_import_drafts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.purge_expired_import_drafts() TO zampayroll_app;

-- The single, reviewed exception to "no runtime hard deletes" (ADR 0015).
-- It removes only rows the batch created and restores fields it updated,
-- and only while no payroll run includes the employees and nothing the
-- batch wrote has changed since. It returns a result instead of raising, so
-- a blocked undo changes nothing.
CREATE FUNCTION app.revert_employee_import(
  target_batch_id uuid,
  expected_version bigint,
  actor_membership_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  tenant uuid := app.current_company_id();
  batch app.employee_import_batches%ROWTYPE;
  blocked text[];
BEGIN
  IF tenant IS NULL THEN
    RAISE EXCEPTION 'tenant context is required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM app.company_memberships AS membership
    WHERE membership.company_id = tenant
      AND membership.id = actor_membership_id
      AND membership.status = 'active'
  ) THEN
    RAISE EXCEPTION 'an active membership is required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO batch
  FROM app.employee_import_batches AS b
  WHERE b.company_id = tenant AND b.id = target_batch_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not-found');
  END IF;
  IF batch.status <> 'committed' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already-reverted');
  END IF;
  IF batch.version <> expected_version THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stale');
  END IF;

  -- Serialize with concurrent edits to the same employees.
  PERFORM 1 FROM app.employees AS employee
  JOIN app.employee_import_batch_items AS item
    ON item.company_id = employee.company_id AND item.employee_id = employee.id
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id
  FOR UPDATE OF employee;

  SELECT array_agg(DISTINCT item.employee_number ORDER BY item.employee_number) INTO blocked
  FROM app.employee_import_batch_items AS item
  JOIN app.payroll_run_employees AS run_employee
    ON run_employee.company_id = item.company_id AND run_employee.employee_id = item.employee_id
  JOIN app.payroll_runs AS run
    ON run.company_id = run_employee.company_id AND run.id = run_employee.payroll_run_id
  WHERE item.company_id = tenant
    AND item.batch_id = target_batch_id
    AND (item.action = 'created' OR run.created_at >= batch.committed_at);
  IF blocked IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'in-payroll', 'employees', to_jsonb(blocked));
  END IF;

  SELECT array_agg(item.employee_number ORDER BY item.employee_number) INTO blocked
  FROM app.employee_import_batch_items AS item
  LEFT JOIN app.employees AS employee
    ON employee.company_id = item.company_id AND employee.id = item.employee_id
  WHERE item.company_id = tenant
    AND item.batch_id = target_batch_id
    AND (
      employee.id IS NULL
      OR employee.version::text <> item.written->>'employeeVersion'
      OR COALESCE((
        SELECT details.version::text FROM app.employee_payroll_details AS details
        WHERE details.company_id = tenant AND details.employee_id = item.employee_id
      ), '0') <> COALESCE(item.written->>'detailsVersion', '0')
      OR (
        item.action = 'created'
        AND (
          EXISTS (
            SELECT 1 FROM app.employments AS employment
            WHERE employment.company_id = tenant AND employment.employee_id = item.employee_id
              AND (employment.id::text <> item.written->>'employmentId'
                OR employment.version::text <> item.written->>'employmentVersion')
          )
          OR EXISTS (
            SELECT 1 FROM app.salaries AS salary
            JOIN app.employments AS employment
              ON employment.company_id = salary.company_id AND employment.id = salary.employment_id
            WHERE salary.company_id = tenant AND employment.employee_id = item.employee_id
              AND (salary.id::text <> item.written->>'salaryId'
                OR salary.version::text <> item.written->>'salaryVersion')
          )
          OR EXISTS (
            SELECT 1 FROM app.compensation_components AS component
            JOIN app.employments AS employment
              ON employment.company_id = component.company_id AND employment.id = component.employment_id
            WHERE component.company_id = tenant AND employment.employee_id = item.employee_id
          )
        )
      )
      OR (
        item.action = 'updated'
        AND item.written ? 'newSalaryId'
        AND (
          NOT EXISTS (
            SELECT 1 FROM app.salaries AS salary
            WHERE salary.company_id = tenant
              AND salary.id::text = item.written->>'newSalaryId'
              AND salary.version::text = item.written->>'newSalaryVersion'
          )
          OR NOT EXISTS (
            SELECT 1 FROM app.salaries AS salary
            WHERE salary.company_id = tenant
              AND salary.id::text = item.before->'salary'->>'id'
              AND salary.version::text = item.written->>'endedSalaryVersion'
          )
        )
      )
    );
  IF blocked IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'changed', 'employees', to_jsonb(blocked));
  END IF;

  -- Restore updated employees.
  UPDATE app.employees AS employee
  SET given_name = item.before->'employee'->>'givenName',
      family_name = item.before->'employee'->>'familyName',
      version = employee.version + 1,
      updated_at = statement_timestamp()
  FROM app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id
    AND item.action = 'updated' AND item.before ? 'employee'
    AND employee.company_id = tenant AND employee.id = item.employee_id;

  DELETE FROM app.salaries AS salary
  USING app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id
    AND item.action = 'updated' AND item.written ? 'newSalaryId'
    AND salary.company_id = tenant AND salary.id::text = item.written->>'newSalaryId';

  UPDATE app.salaries AS salary
  SET ends_on = NULLIF(item.before->'salary'->>'endsOn', '')::date,
      version = salary.version + 1,
      updated_at = statement_timestamp()
  FROM app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id
    AND item.action = 'updated' AND item.written ? 'newSalaryId'
    AND salary.company_id = tenant AND salary.id::text = item.before->'salary'->>'id';

  UPDATE app.employee_payroll_details AS details
  SET details = item.before->'details', version = details.version + 1
  FROM app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id
    AND item.action = 'updated' AND jsonb_typeof(item.before->'details') = 'object'
    AND details.company_id = tenant AND details.employee_id = item.employee_id;

  DELETE FROM app.employee_payroll_details AS details
  USING app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id
    AND (
      item.action = 'created'
      OR (item.action = 'updated' AND item.before ? 'details' AND jsonb_typeof(item.before->'details') = 'null')
    )
    AND details.company_id = tenant AND details.employee_id = item.employee_id;

  -- Remove created employees, children first.
  DELETE FROM app.salaries AS salary
  USING app.employments AS employment, app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id AND item.action = 'created'
    AND employment.company_id = tenant AND employment.employee_id = item.employee_id
    AND salary.company_id = tenant AND salary.employment_id = employment.id;

  DELETE FROM app.employments AS employment
  USING app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id AND item.action = 'created'
    AND employment.company_id = tenant AND employment.employee_id = item.employee_id;

  DELETE FROM app.employees AS employee
  USING app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id AND item.action = 'created'
    AND employee.company_id = tenant AND employee.id = item.employee_id;

  UPDATE app.employee_import_batches
  SET status = 'reverted',
      reverted_by_membership_id = actor_membership_id,
      reverted_at = statement_timestamp(),
      version = version + 1
  WHERE company_id = tenant AND id = target_batch_id;

  RETURN jsonb_build_object('ok', true, 'version', batch.version + 1);
END
$function$;

REVOKE ALL ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) TO zampayroll_app;

-- Down Migration
DO $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.employee_import_batches) THEN
    RAISE EXCEPTION 'employee import history exists; it cannot be dropped by a down migration';
  END IF;
END
$function$;
DROP FUNCTION app.revert_employee_import(uuid, bigint, uuid);
DROP FUNCTION app.purge_expired_import_drafts();
DROP TABLE app.employee_import_column_memory;
DROP TABLE app.employee_import_batch_items;
DROP TABLE app.employee_import_batches;
DROP TABLE app.employee_import_drafts;
