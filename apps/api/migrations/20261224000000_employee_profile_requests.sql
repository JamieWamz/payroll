-- Up Migration
-- ADR 0020 (Phase 2, slice 1): employees suggest changes to their contact
-- details, next of kin and bank account; HR reviews them. Nothing an
-- employee types changes a live record: a request is stored, and only
-- app.decide_profile_request applies it, after its checks.
--
-- Grants reviewed:
-- * employee_contact_details: the runtime role may only SELECT (through RLS).
--   It is written only by app.decide_profile_request.
-- * employee_profile_requests: SELECT and INSERT through RLS. No UPDATE and
--   no DELETE: decisions and withdrawals go through the two functions below.
-- * New functions: REVOKE ALL FROM PUBLIC, EXECUTE to zampayroll_app only.

INSERT INTO app.permission_catalogue (key, description) VALUES
  ('self.profile.edit', 'Suggest changes to your own contact, next of kin and bank details');

-- Every role that can view its own profile can suggest changes to it.
INSERT INTO app.standard_role_permissions (role_code, permission_key)
SELECT role_code, 'self.profile.edit'
FROM app.standard_role_permissions
WHERE permission_key = 'self.profile.view';

CREATE TABLE app.employee_contact_details (
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  phone varchar(32) NOT NULL DEFAULT '',
  personal_email varchar(254) NOT NULL DEFAULT '',
  address varchar(300) NOT NULL DEFAULT '',
  town varchar(80) NOT NULL DEFAULT '',
  province varchar(80) NOT NULL DEFAULT '',
  kin1_name varchar(160) NOT NULL DEFAULT '',
  kin1_relationship varchar(80) NOT NULL DEFAULT '',
  kin1_phone varchar(32) NOT NULL DEFAULT '',
  kin2_name varchar(160) NOT NULL DEFAULT '',
  kin2_relationship varchar(80) NOT NULL DEFAULT '',
  kin2_phone varchar(32) NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT employee_contact_details_pkey PRIMARY KEY (company_id, employee_id),
  CONSTRAINT employee_contact_details_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_contact_details_version_check CHECK (version >= 1),
  CONSTRAINT employee_contact_details_text_check CHECK (
    phone !~ '[[:cntrl:]]' AND personal_email !~ '[[:cntrl:]]' AND address !~ '[[:cntrl:]]'
    AND town !~ '[[:cntrl:]]' AND province !~ '[[:cntrl:]]'
    AND kin1_name !~ '[[:cntrl:]]' AND kin1_relationship !~ '[[:cntrl:]]' AND kin1_phone !~ '[[:cntrl:]]'
    AND kin2_name !~ '[[:cntrl:]]' AND kin2_relationship !~ '[[:cntrl:]]' AND kin2_phone !~ '[[:cntrl:]]'
  )
);

ALTER TABLE app.employee_contact_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.employee_contact_details FORCE ROW LEVEL SECURITY;
CREATE POLICY employee_contact_details_migrator ON app.employee_contact_details
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY employee_contact_details_tenant ON app.employee_contact_details
  TO zampayroll_app
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());
-- Contact details and next of kin are personal data, treated like NRC and
-- bank details: the employee reads their own; others need
-- employee.sensitive.view (and the route audits the view).
CREATE POLICY employee_contact_details_access_scope ON app.employee_contact_details
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('employee.sensitive.view')) OR employee_id = app.current_employee_id());
REVOKE ALL ON app.employee_contact_details FROM PUBLIC, zampayroll_app;
GRANT SELECT ON app.employee_contact_details TO zampayroll_app;

CREATE TABLE app.employee_profile_requests (
  id uuid NOT NULL,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  section varchar(16) NOT NULL,
  proposed jsonb NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending',
  requested_by_membership_id uuid NOT NULL,
  reviewed_by_membership_id uuid,
  review_note varchar(500),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_at timestamptz,
  CONSTRAINT employee_profile_requests_pkey PRIMARY KEY (id),
  CONSTRAINT employee_profile_requests_company_id_key UNIQUE (company_id, id),
  CONSTRAINT employee_profile_requests_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_profile_requests_requester_fk FOREIGN KEY (company_id, requested_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_profile_requests_reviewer_fk FOREIGN KEY (company_id, reviewed_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_profile_requests_section_check CHECK (section IN ('contact', 'next_of_kin', 'bank')),
  CONSTRAINT employee_profile_requests_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  -- Only the section's own fields, only strings, and small.
  CONSTRAINT employee_profile_requests_proposed_check CHECK (
    jsonb_typeof(proposed) = 'object'
    AND octet_length(proposed::text) <= 2048
    AND NOT jsonb_path_exists(proposed, '$.* ? (@.type() != "string")')
    AND CASE section
      WHEN 'contact' THEN
        (proposed - ARRAY['phone', 'personalEmail', 'address', 'town', 'province']) = '{}'::jsonb
      WHEN 'next_of_kin' THEN
        (proposed - ARRAY['kin1Name', 'kin1Relationship', 'kin1Phone', 'kin2Name', 'kin2Relationship', 'kin2Phone']) = '{}'::jsonb
      WHEN 'bank' THEN
        (proposed - ARRAY['bankName', 'branchCode', 'accountName', 'accountNumber']) = '{}'::jsonb
      ELSE false
    END
  ),
  CONSTRAINT employee_profile_requests_decision_check CHECK (
    (status = 'pending' AND decided_at IS NULL AND reviewed_by_membership_id IS NULL AND review_note IS NULL)
    OR (status = 'withdrawn' AND decided_at IS NOT NULL AND reviewed_by_membership_id IS NULL)
    OR (status = 'approved' AND decided_at IS NOT NULL AND reviewed_by_membership_id IS NOT NULL)
    OR (status = 'rejected' AND decided_at IS NOT NULL AND reviewed_by_membership_id IS NOT NULL
      AND btrim(COALESCE(review_note, '')) <> '')
  ),
  -- Nobody reviews their own request.
  CONSTRAINT employee_profile_requests_reviewer_check CHECK (
    reviewed_by_membership_id IS DISTINCT FROM requested_by_membership_id
  ),
  CONSTRAINT employee_profile_requests_decided_check CHECK (decided_at IS NULL OR decided_at >= created_at)
);
-- At most one pending request per person and section.
CREATE UNIQUE INDEX employee_profile_requests_pending_unique
  ON app.employee_profile_requests (company_id, employee_id, section)
  WHERE status = 'pending';
CREATE INDEX employee_profile_requests_queue_idx
  ON app.employee_profile_requests (company_id, status, created_at);
CREATE INDEX employee_profile_requests_employee_idx
  ON app.employee_profile_requests (company_id, employee_id, created_at DESC);

-- A request is created pending, for an active employee, and once decided it
-- never changes. Only status, reviewer, note and decision time ever change.
CREATE FUNCTION app.guard_employee_profile_request()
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
REVOKE ALL ON FUNCTION app.guard_employee_profile_request() FROM PUBLIC;
CREATE TRIGGER employee_profile_requests_guard
  BEFORE INSERT OR UPDATE ON app.employee_profile_requests
  FOR EACH ROW EXECUTE FUNCTION app.guard_employee_profile_request();

ALTER TABLE app.employee_profile_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.employee_profile_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY employee_profile_requests_migrator ON app.employee_profile_requests
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY employee_profile_requests_tenant ON app.employee_profile_requests
  TO zampayroll_app
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());
-- Read: your own requests, or the company's with employee.edit; bank
-- requests also need employee.sensitive.view.
CREATE POLICY employee_profile_requests_read_scope ON app.employee_profile_requests
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING (
    employee_id = app.current_employee_id()
    OR (
      (SELECT app.has_permission('employee.edit'))
      AND (section <> 'bank' OR (SELECT app.has_permission('employee.sensitive.view')))
    )
  );
-- Create: only for yourself, as yourself, with self.profile.edit.
CREATE POLICY employee_profile_requests_insert_scope ON app.employee_profile_requests
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK (
    (SELECT app.has_permission('self.profile.edit'))
    AND employee_id = app.current_employee_id()
    AND requested_by_membership_id = app.current_membership_id()
  );
REVOKE ALL ON app.employee_profile_requests FROM PUBLIC, zampayroll_app;
GRANT SELECT, INSERT ON app.employee_profile_requests TO zampayroll_app;

-- Approves or rejects a pending request. Approving applies the change in the
-- same transaction. Returns the request's employee, section and requester,
-- and how many runs that include the employee are calculated or approved but
-- not finalized (they go stale and must be recalculated).
-- Errors: P0002 not found or not visible to the caller; 42501 not allowed
-- (including reviewing your own request or your own details); 55000 already
-- decided; 22023 a rejection without a reason.
CREATE FUNCTION app.decide_profile_request(requested_id uuid, approve boolean, note text)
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
REVOKE ALL ON FUNCTION app.decide_profile_request(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_profile_request(uuid, boolean, text) TO zampayroll_app;

-- Withdraws the caller's own pending request. Anything else is P0002.
CREATE FUNCTION app.withdraw_profile_request(requested_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  company uuid := app.current_company_id();
  withdrawn_section text;
BEGIN
  IF company IS NULL OR app.current_employee_id() IS NULL
    OR NOT app.has_permission('self.profile.edit') THEN
    RAISE EXCEPTION 'Profile change request not found' USING ERRCODE = 'P0002';
  END IF;
  UPDATE app.employee_profile_requests AS r
  SET status = 'withdrawn', decided_at = statement_timestamp()
  WHERE r.company_id = company AND r.id = requested_id
    AND r.employee_id = app.current_employee_id() AND r.status = 'pending'
  RETURNING r.section INTO withdrawn_section;
  IF withdrawn_section IS NULL THEN
    RAISE EXCEPTION 'Profile change request not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN withdrawn_section;
END
$function$;
REVOKE ALL ON FUNCTION app.withdraw_profile_request(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.withdraw_profile_request(uuid) TO zampayroll_app;

-- Who may review a request in this section: active members holding
-- employee.edit (and employee.sensitive.view for bank changes), except the
-- caller and anyone whose own details the request is about. Returns
-- membership ids only. An employee needs it to notify reviewers, because
-- they cannot read other members' rows.
CREATE FUNCTION app.profile_change_reviewers(requested_section text, requested_employee uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT DISTINCT membership.id
  FROM app.company_memberships AS membership
  JOIN app.membership_roles AS assignment
    ON assignment.company_id = membership.company_id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  JOIN app.roles AS role
    ON role.company_id = assignment.company_id AND role.id = assignment.role_id AND role.status = 'active'
  WHERE app.current_company_id() IS NOT NULL
    AND (app.has_permission('self.profile.edit') OR app.has_permission('employee.edit'))
    AND requested_section IN ('contact', 'next_of_kin', 'bank')
    AND membership.company_id = app.current_company_id()
    AND membership.status = 'active'
    AND membership.id IS DISTINCT FROM app.current_membership_id()
    AND membership.employee_id IS DISTINCT FROM requested_employee
    AND EXISTS (
      SELECT 1 FROM app.standard_role_permissions AS p
      WHERE p.role_code = role.code AND p.permission_key = 'employee.edit')
    AND (requested_section <> 'bank' OR EXISTS (
      SELECT 1 FROM app.standard_role_permissions AS p
      WHERE p.role_code = role.code AND p.permission_key = 'employee.sensitive.view'))
$function$;
REVOKE ALL ON FUNCTION app.profile_change_reviewers(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.profile_change_reviewers(text, uuid) TO zampayroll_app;

-- Queues a profile-change email to an active member of the current company
-- without giving the runtime role their address. Only the profile templates.
CREATE FUNCTION app.enqueue_member_email(new_id uuid, recipient_membership uuid, requested_template text, requested_params jsonb)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  company uuid := app.current_company_id();
  address text;
BEGIN
  IF company IS NULL OR app.current_membership_id() IS NULL THEN
    RAISE EXCEPTION 'No company context' USING ERRCODE = '42501';
  END IF;
  IF requested_template NOT IN (
    'profile-change-requested', 'profile-change-decided', 'profile-bank-change-alert'
  ) THEN
    RAISE EXCEPTION 'Template not allowed here' USING ERRCODE = '42501';
  END IF;
  SELECT account.email INTO address
  FROM app.company_memberships AS membership
  JOIN app.user_accounts AS account ON account.id = membership.user_account_id AND account.status = 'active'
  WHERE membership.company_id = company AND membership.id = recipient_membership
    AND membership.status = 'active';
  IF address IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.email_outbox (id, company_id, to_address, template, params)
  VALUES (new_id, company, lower(btrim(address)), requested_template, requested_params);
  RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION app.enqueue_member_email(uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_member_email(uuid, uuid, text, jsonb) TO zampayroll_app;

-- Down Migration
DROP FUNCTION app.enqueue_member_email(uuid, uuid, text, jsonb);
DROP FUNCTION app.profile_change_reviewers(text, uuid);
DROP FUNCTION app.withdraw_profile_request(uuid);
DROP FUNCTION app.decide_profile_request(uuid, boolean, text);
DROP TABLE app.employee_profile_requests;
DROP FUNCTION app.guard_employee_profile_request();
DROP TABLE app.employee_contact_details;
DELETE FROM app.standard_role_permissions WHERE permission_key = 'self.profile.edit';
DELETE FROM app.permission_catalogue WHERE key = 'self.profile.edit';
