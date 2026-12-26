-- Up Migration
-- ADR 0038: the employee import brings in monthly pay items (allowances and
-- deductions that repeat every month).
--
-- 1. Column memory also remembers a heading as a pay item: kind, code and
--    name, set exactly when field = 'payItem'.
-- 2. app.revert_employee_import(), copied from its live definition
--    (20261227000000), now treats pay items the import added as its own:
--    they no longer block undo and are removed with the rest; pay items it
--    ended for existing employees are reopened. Any pay item added or
--    changed after the import still blocks undo, as before. This keeps undo
--    the same sanctioned hard delete (ADR 0015, 0031), over one more table.
--
-- Grants: the memory table keeps its table-level SELECT, INSERT and UPDATE
-- for the runtime role, which covers the new columns; no DELETE. The
-- function stays SECURITY DEFINER with search_path pinned, revoked from
-- PUBLIC and executable only by the runtime role.

ALTER TABLE app.employee_import_column_memory
  ADD COLUMN pay_item_kind varchar(16),
  ADD COLUMN pay_item_code varchar(32),
  ADD COLUMN pay_item_name varchar(80),
  ADD CONSTRAINT employee_import_column_memory_pay_item_check CHECK (
    CASE WHEN field = 'payItem' THEN
      pay_item_kind IN ('allowance', 'deduction')
      AND pay_item_code ~ '^[A-Z0-9]+(?:[_-][A-Z0-9]+)*$'
      AND pay_item_name IS NOT NULL
      AND length(btrim(pay_item_name)) BETWEEN 1 AND 80
    ELSE
      pay_item_kind IS NULL AND pay_item_code IS NULL AND pay_item_name IS NULL
    END
  );

CREATE OR REPLACE FUNCTION app.revert_employee_import(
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
            -- ADR 0038: pay items this import added (unchanged since) are its
            -- own; any other pay item is a later change.
            SELECT 1 FROM app.compensation_components AS component
            JOIN app.employments AS employment
              ON employment.company_id = component.company_id AND employment.id = component.employment_id
            WHERE component.company_id = tenant AND employment.employee_id = item.employee_id
              AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(COALESCE(item.written->'components', '[]'::jsonb)) AS own(entry)
                WHERE own.entry->>'id' = component.id::text
                  AND own.entry->>'version' = component.version::text
              )
          )
        )
      )
      OR (
        -- Pay items added to, or ended for, an existing employee must be
        -- exactly as the import left them.
        item.action = 'updated'
        AND (
          EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(item.written->'components', '[]'::jsonb)) AS own(entry)
            WHERE NOT EXISTS (
              SELECT 1 FROM app.compensation_components AS component
              WHERE component.company_id = tenant
                AND component.id::text = own.entry->>'id'
                AND component.version::text = own.entry->>'version'
            )
          )
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(COALESCE(item.written->'endedComponents', '[]'::jsonb)) AS own(entry)
            WHERE NOT EXISTS (
              SELECT 1 FROM app.compensation_components AS component
              WHERE component.company_id = tenant
                AND component.id::text = own.entry->>'id'
                AND component.version::text = own.entry->>'version'
            )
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

  -- P36: employees created by the import who have since been linked to a
  -- login, an invitation, contact details or a change request cannot be
  -- removed without losing that history. Refuse, naming them.
  SELECT array_agg(DISTINCT item.employee_number ORDER BY item.employee_number) INTO blocked
  FROM app.employee_import_batch_items AS item
  WHERE item.company_id = tenant
    AND item.batch_id = target_batch_id
    AND item.action = 'created'
    AND (
      EXISTS (SELECT 1 FROM app.company_memberships AS m
              WHERE m.company_id = tenant AND m.employee_id = item.employee_id)
      OR EXISTS (SELECT 1 FROM app.company_invitations AS i
                 WHERE i.company_id = tenant AND i.employee_id = item.employee_id)
      OR EXISTS (SELECT 1 FROM app.employee_contact_details AS c
                 WHERE c.company_id = tenant AND c.employee_id = item.employee_id)
      OR EXISTS (SELECT 1 FROM app.employee_profile_requests AS r
                 WHERE r.company_id = tenant AND r.employee_id = item.employee_id)
    );
  IF blocked IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'linked', 'employees', to_jsonb(blocked));
  END IF;

  -- Any other record added later that points at a created employee makes
  -- the delete fail on its foreign key. Undo the partial work and report
  -- it, instead of failing the request.
  BEGIN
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

  DELETE FROM app.compensation_components AS component
  USING app.employee_import_batch_items AS item,
    LATERAL jsonb_array_elements(COALESCE(item.written->'components', '[]'::jsonb)) AS own(entry)
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id
    AND item.action = 'updated'
    AND component.company_id = tenant AND component.id::text = own.entry->>'id';

  UPDATE app.compensation_components AS component
  SET ends_on = NULLIF(own.entry->>'endsOn', '')::date,
      version = component.version + 1,
      updated_at = statement_timestamp()
  FROM app.employee_import_batch_items AS item,
    LATERAL jsonb_array_elements(COALESCE(item.before->'components', '[]'::jsonb)) AS own(entry)
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id
    AND item.action = 'updated'
    AND component.company_id = tenant AND component.id::text = own.entry->>'id';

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
  DELETE FROM app.compensation_components AS component
  USING app.employments AS employment, app.employee_import_batch_items AS item
  WHERE item.company_id = tenant AND item.batch_id = target_batch_id AND item.action = 'created'
    AND employment.company_id = tenant AND employment.employee_id = item.employee_id
    AND component.company_id = tenant AND component.employment_id = employment.id;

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

  EXCEPTION WHEN foreign_key_violation THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'linked', 'employees', '[]'::jsonb);
  END;

  RETURN jsonb_build_object('ok', true, 'version', batch.version + 1);
END
$function$;

REVOKE ALL ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) TO zampayroll_app;

REVOKE ALL ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) TO zampayroll_app;

-- Down Migration
-- Restores the 20261227000000 definition. Remembered pay item headings stay
-- as rows with field 'payItem', which older code ignores.
CREATE OR REPLACE FUNCTION app.revert_employee_import(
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

  -- P36: employees created by the import who have since been linked to a
  -- login, an invitation, contact details or a change request cannot be
  -- removed without losing that history. Refuse, naming them.
  SELECT array_agg(DISTINCT item.employee_number ORDER BY item.employee_number) INTO blocked
  FROM app.employee_import_batch_items AS item
  WHERE item.company_id = tenant
    AND item.batch_id = target_batch_id
    AND item.action = 'created'
    AND (
      EXISTS (SELECT 1 FROM app.company_memberships AS m
              WHERE m.company_id = tenant AND m.employee_id = item.employee_id)
      OR EXISTS (SELECT 1 FROM app.company_invitations AS i
                 WHERE i.company_id = tenant AND i.employee_id = item.employee_id)
      OR EXISTS (SELECT 1 FROM app.employee_contact_details AS c
                 WHERE c.company_id = tenant AND c.employee_id = item.employee_id)
      OR EXISTS (SELECT 1 FROM app.employee_profile_requests AS r
                 WHERE r.company_id = tenant AND r.employee_id = item.employee_id)
    );
  IF blocked IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'linked', 'employees', to_jsonb(blocked));
  END IF;

  -- Any other record added later that points at a created employee makes
  -- the delete fail on its foreign key. Undo the partial work and report
  -- it, instead of failing the request.
  BEGIN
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

  EXCEPTION WHEN foreign_key_violation THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'linked', 'employees', '[]'::jsonb);
  END;

  RETURN jsonb_build_object('ok', true, 'version', batch.version + 1);
END
$function$;

REVOKE ALL ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) TO zampayroll_app;

REVOKE ALL ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.revert_employee_import(uuid, bigint, uuid) TO zampayroll_app;

ALTER TABLE app.employee_import_column_memory
  DROP CONSTRAINT employee_import_column_memory_pay_item_check,
  DROP COLUMN pay_item_name,
  DROP COLUMN pay_item_code,
  DROP COLUMN pay_item_kind;
