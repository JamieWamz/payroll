-- Up Migration
-- ADR 0020 review fixes (8 December 2026) for 20261224000000:
-- * Pending requests are withdrawn when the employee is archived or the
--   login that made them is suspended (HR disabling a hijacked login, or
--   Team suspending a member), and approval refuses either case, so a
--   pending bank change cannot be approved after access ends.
-- * The open-runs count leaves out cancelled runs.
-- * created_at is set by the database on insert.
-- * Per-field sizes, and for bank changes the required fields and an
--   account number of 5 to 20 digits, are checked by the database too.
--
-- Grants reviewed: the new trigger function is SECURITY DEFINER (the
-- runtime role cannot UPDATE requests itself); REVOKE ALL FROM PUBLIC and no
-- EXECUTE grant, since only triggers call it. Replaced functions keep their
-- existing grants.

CREATE OR REPLACE FUNCTION app.guard_employee_profile_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The database, not the caller, says when a request was made.
    NEW.created_at := statement_timestamp();
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'A profile change request starts pending' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM app.employees
      WHERE company_id = NEW.company_id AND id = NEW.employee_id AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'Only an active employee''s details can be changed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'A decided profile change request cannot change' USING ERRCODE = '55000';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
    OR NEW.section IS DISTINCT FROM OLD.section
    OR NEW.proposed IS DISTINCT FROM OLD.proposed
    OR NEW.requested_by_membership_id IS DISTINCT FROM OLD.requested_by_membership_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Only the decision of a profile change request can change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION app.decide_profile_request(requested_id uuid, approve boolean, note text)
RETURNS TABLE (employee_id uuid, section text, requested_by_membership_id uuid, open_runs integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
#variable_conflict use_column
DECLARE
  company uuid := app.current_company_id();
  reviewer uuid := app.current_membership_id();
  request app.employee_profile_requests;
  clean_note text := NULLIF(btrim(COALESCE(note, '')), '');
  stale integer := 0;
BEGIN
  IF company IS NULL OR reviewer IS NULL OR NOT app.has_permission('employee.edit') THEN
    RAISE EXCEPTION 'Not allowed to review profile changes' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO request FROM app.employee_profile_requests AS r
  WHERE r.company_id = company AND r.id = requested_id
  FOR UPDATE;
  -- A bank request is invisible without employee.sensitive.view.
  IF request.id IS NULL
    OR (request.section = 'bank' AND NOT app.has_permission('employee.sensitive.view')) THEN
    RAISE EXCEPTION 'Profile change request not found' USING ERRCODE = 'P0002';
  END IF;
  IF request.requested_by_membership_id = reviewer
    OR request.employee_id IS NOT DISTINCT FROM app.current_employee_id() THEN
    RAISE EXCEPTION 'You cannot review a change to your own details' USING ERRCODE = '42501';
  END IF;
  IF request.status <> 'pending' THEN
    RAISE EXCEPTION 'This request has already been decided' USING ERRCODE = '55000';
  END IF;
  -- A change is approved only while the employee is active and the login
  -- that asked for it is still active: disabling a hijacked login, or
  -- archiving the employee, must stop a pending bank change.
  IF approve AND (
    NOT EXISTS (
      SELECT 1 FROM app.employees AS e
      WHERE e.company_id = company AND e.id = request.employee_id AND e.status = 'active')
    OR NOT EXISTS (
      SELECT 1 FROM app.company_memberships AS m
      WHERE m.company_id = company AND m.id = request.requested_by_membership_id AND m.status = 'active')
  ) THEN
    RAISE EXCEPTION 'The employee or their login is no longer active' USING ERRCODE = '55000';
  END IF;
  IF NOT approve AND clean_note IS NULL THEN
    RAISE EXCEPTION 'A rejection needs a reason' USING ERRCODE = '22023';
  END IF;
  IF clean_note IS NOT NULL AND (char_length(clean_note) > 500 OR clean_note ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'The note is too long or has control characters' USING ERRCODE = '22023';
  END IF;

  IF approve THEN
    -- Serialize with other writers of this employee's details.
    PERFORM pg_advisory_xact_lock(hashtextextended(company::text || ':' || request.employee_id::text || ':details', 0));
    IF request.section = 'contact' THEN
      INSERT INTO app.employee_contact_details AS d (company_id, employee_id, phone, personal_email, address, town, province)
      VALUES (company, request.employee_id,
        COALESCE(request.proposed->>'phone', ''), COALESCE(request.proposed->>'personalEmail', ''),
        COALESCE(request.proposed->>'address', ''), COALESCE(request.proposed->>'town', ''),
        COALESCE(request.proposed->>'province', ''))
      ON CONFLICT (company_id, employee_id) DO UPDATE SET
        phone = EXCLUDED.phone, personal_email = EXCLUDED.personal_email, address = EXCLUDED.address,
        town = EXCLUDED.town, province = EXCLUDED.province,
        version = d.version + 1, updated_at = statement_timestamp();
    ELSIF request.section = 'next_of_kin' THEN
      INSERT INTO app.employee_contact_details AS d (company_id, employee_id,
        kin1_name, kin1_relationship, kin1_phone, kin2_name, kin2_relationship, kin2_phone)
      VALUES (company, request.employee_id,
        COALESCE(request.proposed->>'kin1Name', ''), COALESCE(request.proposed->>'kin1Relationship', ''),
        COALESCE(request.proposed->>'kin1Phone', ''), COALESCE(request.proposed->>'kin2Name', ''),
        COALESCE(request.proposed->>'kin2Relationship', ''), COALESCE(request.proposed->>'kin2Phone', ''))
      ON CONFLICT (company_id, employee_id) DO UPDATE SET
        kin1_name = EXCLUDED.kin1_name, kin1_relationship = EXCLUDED.kin1_relationship,
        kin1_phone = EXCLUDED.kin1_phone, kin2_name = EXCLUDED.kin2_name,
        kin2_relationship = EXCLUDED.kin2_relationship, kin2_phone = EXCLUDED.kin2_phone,
        version = d.version + 1, updated_at = statement_timestamp();
    ELSE
      -- Bank: replace the four bank fields; the bank code belongs to the old
      -- bank, so it is cleared for payroll to set again.
      INSERT INTO app.employee_payroll_details AS d (company_id, employee_id, details)
      VALUES (company, request.employee_id, request.proposed || jsonb_build_object('bankCode', ''))
      ON CONFLICT (company_id, employee_id) DO UPDATE SET
        details = d.details || request.proposed || jsonb_build_object('bankCode', ''),
        version = d.version + 1;
      SELECT count(*)::integer INTO stale
      FROM app.payroll_run_employees AS line
      JOIN app.payroll_runs AS run ON run.company_id = line.company_id AND run.id = line.payroll_run_id
      WHERE line.company_id = company AND line.employee_id = request.employee_id
        AND run.status IN ('calculated', 'approved') AND run.cancelled_at IS NULL;
    END IF;
  END IF;

  UPDATE app.employee_profile_requests AS r
  SET status = CASE WHEN approve THEN 'approved' ELSE 'rejected' END,
      reviewed_by_membership_id = reviewer,
      review_note = clean_note,
      decided_at = statement_timestamp()
  WHERE r.company_id = company AND r.id = request.id;

  employee_id := request.employee_id;
  section := request.section;
  requested_by_membership_id := request.requested_by_membership_id;
  open_runs := stale;
  RETURN NEXT;
END
$function$;

-- Withdraws the pending requests of an archived employee, or made by a
-- suspended login. Runs as a trigger only.
CREATE FUNCTION app.withdraw_profile_requests_on_access_end()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'employees' THEN
    UPDATE app.employee_profile_requests AS r
    SET status = 'withdrawn', decided_at = statement_timestamp()
    WHERE r.company_id = NEW.company_id AND r.employee_id = NEW.id AND r.status = 'pending';
  ELSE
    UPDATE app.employee_profile_requests AS r
    SET status = 'withdrawn', decided_at = statement_timestamp()
    WHERE r.company_id = NEW.company_id AND r.requested_by_membership_id = NEW.id
      AND r.status = 'pending';
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION app.withdraw_profile_requests_on_access_end() FROM PUBLIC;
CREATE TRIGGER employees_withdraw_profile_requests
  AFTER UPDATE OF status ON app.employees
  FOR EACH ROW WHEN (NEW.status <> 'active' AND OLD.status = 'active')
  EXECUTE FUNCTION app.withdraw_profile_requests_on_access_end();
CREATE TRIGGER company_memberships_withdraw_profile_requests
  AFTER UPDATE OF status ON app.company_memberships
  FOR EACH ROW WHEN (NEW.status <> 'active' AND OLD.status = 'active')
  EXECUTE FUNCTION app.withdraw_profile_requests_on_access_end();

ALTER TABLE app.employee_profile_requests
  ADD CONSTRAINT employee_profile_requests_field_sizes_check CHECK (
    char_length(COALESCE(proposed->>'phone', '')) <= 32
    AND char_length(COALESCE(proposed->>'personalEmail', '')) <= 254
    AND char_length(COALESCE(proposed->>'address', '')) <= 300
    AND char_length(COALESCE(proposed->>'town', '')) <= 80
    AND char_length(COALESCE(proposed->>'province', '')) <= 80
    AND char_length(COALESCE(proposed->>'kin1Name', '')) <= 160
    AND char_length(COALESCE(proposed->>'kin1Relationship', '')) <= 80
    AND char_length(COALESCE(proposed->>'kin1Phone', '')) <= 32
    AND char_length(COALESCE(proposed->>'kin2Name', '')) <= 160
    AND char_length(COALESCE(proposed->>'kin2Relationship', '')) <= 80
    AND char_length(COALESCE(proposed->>'kin2Phone', '')) <= 32
    AND char_length(COALESCE(proposed->>'bankName', '')) <= 160
    AND char_length(COALESCE(proposed->>'branchCode', '')) <= 40
    AND char_length(COALESCE(proposed->>'accountName', '')) <= 160
  ),
  ADD CONSTRAINT employee_profile_requests_bank_check CHECK (
    section <> 'bank' OR (
      proposed ?& ARRAY['bankName', 'branchCode', 'accountName', 'accountNumber']
      AND btrim(proposed->>'bankName') <> ''
      AND btrim(proposed->>'accountName') <> ''
      AND proposed->>'accountNumber' ~ '^[0-9]{5,20}$'
    )
  );

-- Down Migration
ALTER TABLE app.employee_profile_requests
  DROP CONSTRAINT employee_profile_requests_bank_check,
  DROP CONSTRAINT employee_profile_requests_field_sizes_check;
DROP TRIGGER company_memberships_withdraw_profile_requests ON app.company_memberships;
DROP TRIGGER employees_withdraw_profile_requests ON app.employees;
DROP FUNCTION app.withdraw_profile_requests_on_access_end();
CREATE OR REPLACE FUNCTION app.decide_profile_request(requested_id uuid, approve boolean, note text)
RETURNS TABLE (employee_id uuid, section text, requested_by_membership_id uuid, open_runs integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
#variable_conflict use_column
DECLARE
  company uuid := app.current_company_id();
  reviewer uuid := app.current_membership_id();
  request app.employee_profile_requests;
  clean_note text := NULLIF(btrim(COALESCE(note, '')), '');
  stale integer := 0;
BEGIN
  IF company IS NULL OR reviewer IS NULL OR NOT app.has_permission('employee.edit') THEN
    RAISE EXCEPTION 'Not allowed to review profile changes' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO request FROM app.employee_profile_requests AS r
  WHERE r.company_id = company AND r.id = requested_id
  FOR UPDATE;
  -- A bank request is invisible without employee.sensitive.view.
  IF request.id IS NULL
    OR (request.section = 'bank' AND NOT app.has_permission('employee.sensitive.view')) THEN
    RAISE EXCEPTION 'Profile change request not found' USING ERRCODE = 'P0002';
  END IF;
  IF request.requested_by_membership_id = reviewer
    OR request.employee_id IS NOT DISTINCT FROM app.current_employee_id() THEN
    RAISE EXCEPTION 'You cannot review a change to your own details' USING ERRCODE = '42501';
  END IF;
  IF request.status <> 'pending' THEN
    RAISE EXCEPTION 'This request has already been decided' USING ERRCODE = '55000';
  END IF;
  IF NOT approve AND clean_note IS NULL THEN
    RAISE EXCEPTION 'A rejection needs a reason' USING ERRCODE = '22023';
  END IF;
  IF clean_note IS NOT NULL AND (char_length(clean_note) > 500 OR clean_note ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'The note is too long or has control characters' USING ERRCODE = '22023';
  END IF;

  IF approve THEN
    -- Serialize with other writers of this employee's details.
    PERFORM pg_advisory_xact_lock(hashtextextended(company::text || ':' || request.employee_id::text || ':details', 0));
    IF request.section = 'contact' THEN
      INSERT INTO app.employee_contact_details AS d (company_id, employee_id, phone, personal_email, address, town, province)
      VALUES (company, request.employee_id,
        COALESCE(request.proposed->>'phone', ''), COALESCE(request.proposed->>'personalEmail', ''),
        COALESCE(request.proposed->>'address', ''), COALESCE(request.proposed->>'town', ''),
        COALESCE(request.proposed->>'province', ''))
      ON CONFLICT (company_id, employee_id) DO UPDATE SET
        phone = EXCLUDED.phone, personal_email = EXCLUDED.personal_email, address = EXCLUDED.address,
        town = EXCLUDED.town, province = EXCLUDED.province,
        version = d.version + 1, updated_at = statement_timestamp();
    ELSIF request.section = 'next_of_kin' THEN
      INSERT INTO app.employee_contact_details AS d (company_id, employee_id,
        kin1_name, kin1_relationship, kin1_phone, kin2_name, kin2_relationship, kin2_phone)
      VALUES (company, request.employee_id,
        COALESCE(request.proposed->>'kin1Name', ''), COALESCE(request.proposed->>'kin1Relationship', ''),
        COALESCE(request.proposed->>'kin1Phone', ''), COALESCE(request.proposed->>'kin2Name', ''),
        COALESCE(request.proposed->>'kin2Relationship', ''), COALESCE(request.proposed->>'kin2Phone', ''))
      ON CONFLICT (company_id, employee_id) DO UPDATE SET
        kin1_name = EXCLUDED.kin1_name, kin1_relationship = EXCLUDED.kin1_relationship,
        kin1_phone = EXCLUDED.kin1_phone, kin2_name = EXCLUDED.kin2_name,
        kin2_relationship = EXCLUDED.kin2_relationship, kin2_phone = EXCLUDED.kin2_phone,
        version = d.version + 1, updated_at = statement_timestamp();
    ELSE
      -- Bank: replace the four bank fields; the bank code belongs to the old
      -- bank, so it is cleared for payroll to set again.
      INSERT INTO app.employee_payroll_details AS d (company_id, employee_id, details)
      VALUES (company, request.employee_id, request.proposed || jsonb_build_object('bankCode', ''))
      ON CONFLICT (company_id, employee_id) DO UPDATE SET
        details = d.details || request.proposed || jsonb_build_object('bankCode', ''),
        version = d.version + 1;
      SELECT count(*)::integer INTO stale
      FROM app.payroll_run_employees AS line
      JOIN app.payroll_runs AS run ON run.company_id = line.company_id AND run.id = line.payroll_run_id
      WHERE line.company_id = company AND line.employee_id = request.employee_id
        AND run.status IN ('calculated', 'approved');
    END IF;
  END IF;

  UPDATE app.employee_profile_requests AS r
  SET status = CASE WHEN approve THEN 'approved' ELSE 'rejected' END,
      reviewed_by_membership_id = reviewer,
      review_note = clean_note,
      decided_at = statement_timestamp()
  WHERE r.company_id = company AND r.id = request.id;

  employee_id := request.employee_id;
  section := request.section;
  requested_by_membership_id := request.requested_by_membership_id;
  open_runs := stale;
  RETURN NEXT;
END
$function$;
CREATE OR REPLACE FUNCTION app.guard_employee_profile_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'A profile change request starts pending' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM app.employees
      WHERE company_id = NEW.company_id AND id = NEW.employee_id AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'Only an active employee''s details can be changed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'A decided profile change request cannot change' USING ERRCODE = '55000';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.company_id IS DISTINCT FROM OLD.company_id
    OR NEW.employee_id IS DISTINCT FROM OLD.employee_id
    OR NEW.section IS DISTINCT FROM OLD.section
    OR NEW.proposed IS DISTINCT FROM OLD.proposed
    OR NEW.requested_by_membership_id IS DISTINCT FROM OLD.requested_by_membership_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Only the decision of a profile change request can change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$function$;
