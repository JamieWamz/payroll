-- Up Migration
-- ADR 0017: employee self-access on top of tenant isolation.
--
-- resolve_company_authorization now sets three transaction-local settings:
-- app.current_permissions, app.current_membership_id and
-- app.current_employee_id. Restrictive policies on every tenant data table
-- then require company-wide access (company.view) to read, or limit the
-- caller to rows about their own linked employee; writes need the matching
-- edit permission. With nothing set, everything is denied.

CREATE FUNCTION app.has_permission(requested_permission text)
RETURNS boolean
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
  SELECT COALESCE(
    requested_permission = ANY(
      string_to_array(NULLIF(current_setting('app.current_permissions', true), ''), ',')
    ),
    false
  )
$function$;

CREATE FUNCTION app.current_employee_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
  SELECT NULLIF(current_setting('app.current_employee_id', true), '')::uuid
$function$;

CREATE FUNCTION app.current_membership_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
  SELECT NULLIF(current_setting('app.current_membership_id', true), '')::uuid
$function$;

REVOKE ALL ON FUNCTION app.has_permission(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_employee_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_membership_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_permission(text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.current_employee_id() TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.current_membership_id() TO zampayroll_app;

-- A login is linked to an employee per company, on the membership.
ALTER TABLE app.company_memberships
  ADD COLUMN employee_id uuid,
  ADD CONSTRAINT company_memberships_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT;
CREATE UNIQUE INDEX company_memberships_employee_unique
  ON app.company_memberships (company_id, employee_id)
  WHERE employee_id IS NOT NULL;

-- Only reviewed security-definer functions may set or change the link.
CREATE FUNCTION app.guard_membership_employee_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF current_user = 'zampayroll_app' AND (
    (TG_OP = 'INSERT' AND NEW.employee_id IS NOT NULL)
    OR (TG_OP = 'UPDATE' AND NEW.employee_id IS DISTINCT FROM OLD.employee_id)
  ) THEN
    RAISE EXCEPTION 'Employee logins are linked only by accepting an invitation'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_membership_employee_link() FROM PUBLIC;
CREATE TRIGGER company_memberships_employee_link_guard
  BEFORE INSERT OR UPDATE ON app.company_memberships
  FOR EACH ROW EXECUTE FUNCTION app.guard_membership_employee_link();

ALTER TABLE app.company_invitations
  ADD COLUMN employee_id uuid,
  ADD CONSTRAINT company_invitations_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT company_invitations_employee_role_check
    CHECK (role_code <> 'employee' OR employee_id IS NOT NULL);

-- Payroll results are visible to an employee only for their own lines on
-- finalized runs. These definer helpers read across the run tables so the
-- policies don't recurse into each other.
CREATE FUNCTION app.payroll_run_includes_current_employee(requested_company uuid, requested_run uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT requested_company = app.current_company_id()
    AND app.current_employee_id() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM app.payroll_run_employees AS line
      WHERE line.company_id = requested_company
        AND line.payroll_run_id = requested_run
        AND line.employee_id = app.current_employee_id()
    )
$function$;

CREATE FUNCTION app.payroll_run_is_finalized(requested_company uuid, requested_run uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT requested_company = app.current_company_id()
    AND EXISTS (
      SELECT 1 FROM app.payroll_runs AS run
      WHERE run.company_id = requested_company
        AND run.id = requested_run
        AND run.status = 'finalized'
    )
$function$;

CREATE FUNCTION app.payroll_line_is_current_employee_finalized(requested_company uuid, requested_line uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT requested_company = app.current_company_id()
    AND app.current_employee_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM app.payroll_run_employees AS line
      JOIN app.payroll_runs AS run
        ON run.company_id = line.company_id AND run.id = line.payroll_run_id
      WHERE line.company_id = requested_company
        AND line.id = requested_line
        AND line.employee_id = app.current_employee_id()
        AND run.status = 'finalized'
    )
$function$;

REVOKE ALL ON FUNCTION app.payroll_run_includes_current_employee(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.payroll_run_is_finalized(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.payroll_line_is_current_employee_finalized(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_run_includes_current_employee(uuid, uuid) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.payroll_run_is_finalized(uuid, uuid) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.payroll_line_is_current_employee_finalized(uuid, uuid) TO zampayroll_app;

CREATE OR REPLACE FUNCTION app.resolve_company_authorization(
  requested_token_digest text,
  requested_company_id uuid,
  idle_extension_seconds integer
)
RETURNS TABLE (
  session_id uuid,
  user_account_id uuid,
  membership_id uuid,
  csrf_token_digest char(64),
  permission_keys text[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
#variable_conflict use_column
DECLARE
  resolved record;
BEGIN
  IF requested_company_id IS DISTINCT FROM app.current_company_id() THEN
    RAISE EXCEPTION 'Requested company does not match transaction context'
      USING ERRCODE = '42501';
  END IF;

  IF idle_extension_seconds < 60 OR idle_extension_seconds > 86400 THEN
    RAISE EXCEPTION 'session idle extension is outside the supported range'
      USING ERRCODE = '22023';
  END IF;

  WITH refreshed_session AS (
    UPDATE app.sessions AS session
    SET last_seen_at = statement_timestamp(),
        idle_expires_at = LEAST(
          session.absolute_expires_at,
          statement_timestamp()
            + pg_catalog.make_interval(secs => idle_extension_seconds)
        ),
        version = session.version + 1
    FROM app.user_accounts AS account
    WHERE session.token_digest = requested_token_digest
      AND session.user_account_id = account.id
      AND account.status = 'active'
      AND session.revoked_at IS NULL
      AND session.idle_expires_at > statement_timestamp()
      AND session.absolute_expires_at > statement_timestamp()
    RETURNING
      session.id,
      session.user_account_id,
      session.csrf_token_digest
  )
  SELECT
    authenticated.id AS session_id,
    authenticated.user_account_id AS user_account_id,
    membership.id AS membership_id,
    authenticated.csrf_token_digest AS csrf_token_digest,
    employee.id AS employee_id,
    COALESCE(
      array_agg(
        DISTINCT permission.permission_key::text
        ORDER BY permission.permission_key::text
      )
        FILTER (WHERE permission.permission_key IS NOT NULL),
      ARRAY[]::text[]
    ) AS permission_keys
  INTO resolved
  FROM refreshed_session AS authenticated
  LEFT JOIN app.company_memberships AS membership
    ON membership.company_id = requested_company_id
    AND membership.user_account_id = authenticated.user_account_id
    AND membership.status = 'active'
  LEFT JOIN app.companies AS company
    ON company.id = membership.company_id
    AND company.status = 'active'
  LEFT JOIN app.employees AS employee
    ON employee.company_id = company.id
    AND employee.id = membership.employee_id
    AND employee.status = 'active'
  LEFT JOIN app.membership_roles AS assignment
    ON assignment.company_id = company.id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  LEFT JOIN app.roles AS role
    ON role.company_id = assignment.company_id
    AND role.id = assignment.role_id
    AND role.status = 'active'
  LEFT JOIN app.standard_role_permissions AS permission
    ON permission.role_code = role.code
  GROUP BY
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest,
    employee.id;

  IF resolved.session_id IS NULL THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config(
    'app.current_permissions',
    CASE WHEN resolved.membership_id IS NULL THEN ''
      ELSE array_to_string(resolved.permission_keys, ',') END,
    true
  );
  PERFORM pg_catalog.set_config(
    'app.current_membership_id', COALESCE(resolved.membership_id::text, ''), true
  );
  PERFORM pg_catalog.set_config(
    'app.current_employee_id', COALESCE(resolved.employee_id::text, ''), true
  );

  session_id := resolved.session_id;
  user_account_id := resolved.user_account_id;
  membership_id := resolved.membership_id;
  csrf_token_digest := resolved.csrf_token_digest;
  permission_keys := resolved.permission_keys;
  RETURN NEXT;
END
$function$;

-- An invitation stays valid only while its inviter may still grant the role
-- and, for an employee invitation, while the employee is active and unlinked.
CREATE OR REPLACE FUNCTION app.inspect_company_invitation(requested_digest text)
RETURNS TABLE(company_id uuid,company_name text,email text,role_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
 SELECT i.company_id,c.name::text,i.email::text,i.role_code::text FROM app.company_invitations i
 JOIN app.companies c ON c.id=i.company_id AND c.status='active'
 JOIN app.company_memberships m ON m.company_id=i.company_id AND m.id=i.invited_by_membership_id AND m.status='active'
 JOIN app.standard_roles invited ON invited.code=i.role_code
 WHERE i.token_digest=requested_digest AND i.status='pending' AND i.expires_at>statement_timestamp()
 AND (i.employee_id IS NULL OR (
  EXISTS(SELECT 1 FROM app.employees e WHERE e.company_id=i.company_id AND e.id=i.employee_id AND e.status='active')
  AND NOT EXISTS(SELECT 1 FROM app.company_memberships linked WHERE linked.company_id=i.company_id AND linked.employee_id=i.employee_id)))
 AND EXISTS(
  SELECT 1 FROM app.membership_roles a
  JOIN app.roles r ON r.company_id=a.company_id AND r.id=a.role_id AND r.status='active'
  JOIN app.standard_role_permissions p ON p.role_code=r.code
  WHERE a.company_id=m.company_id AND a.membership_id=m.id AND a.assigned_on<=CURRENT_DATE
   AND p.permission_key=invited.grant_permission)
$function$;

CREATE OR REPLACE FUNCTION app.accept_company_invitation(requested_digest text,new_user_id uuid,new_display_name text,new_password_hash text,authenticated_digest text,new_membership_id uuid,new_role_id uuid,audit_id uuid,correlation_id text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
DECLARE invitation app.company_invitations; destination uuid; account_id uuid; selected_role uuid;
BEGIN
 SELECT i.company_id INTO destination FROM app.inspect_company_invitation(requested_digest) i;
 IF destination IS NULL THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(destination::text||':payroll',0));
 SELECT * INTO invitation FROM app.company_invitations WHERE token_digest=requested_digest FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM app.inspect_company_invitation(requested_digest)) THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 SELECT id INTO account_id FROM app.user_accounts WHERE email=invitation.email;
 IF account_id IS NULL THEN
  IF new_password_hash IS NULL THEN RAISE EXCEPTION 'Account credentials are required' USING ERRCODE='22023'; END IF;
  INSERT INTO app.user_accounts(id,email,display_name) VALUES(new_user_id,invitation.email,new_display_name);
  INSERT INTO app.password_credentials(user_account_id,password_hash) VALUES(new_user_id,new_password_hash);
  account_id:=new_user_id;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM app.sessions s JOIN app.user_accounts u ON u.id=s.user_account_id AND u.status='active' WHERE s.user_account_id=account_id AND s.token_digest=authenticated_digest AND s.revoked_at IS NULL AND s.idle_expires_at>statement_timestamp() AND s.absolute_expires_at>statement_timestamp()) THEN
   RAISE EXCEPTION 'Authenticated account does not match invitation' USING ERRCODE='42501';
  END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM app.company_memberships WHERE company_id=destination AND user_account_id=account_id) THEN RAISE EXCEPTION 'Account already has a company membership; manage its access from Team' USING ERRCODE='23505'; END IF;
 INSERT INTO app.roles(id,company_id,code,name)
  SELECT new_role_id,destination,s.code,s.name FROM app.standard_roles s WHERE s.code=invitation.role_code
  ON CONFLICT(company_id,code) DO NOTHING;
 SELECT id INTO selected_role FROM app.roles WHERE company_id=destination AND code=invitation.role_code AND status='active';
 IF selected_role IS NULL THEN RAISE EXCEPTION 'Role is not available' USING ERRCODE='22023'; END IF;
 INSERT INTO app.company_memberships(id,company_id,user_account_id,employee_id) VALUES(new_membership_id,destination,account_id,invitation.employee_id);
 INSERT INTO app.membership_roles(company_id,membership_id,role_id,assigned_on) VALUES(destination,new_membership_id,selected_role,CURRENT_DATE);
 UPDATE app.company_invitations SET status='accepted',accepted_by_user_id=account_id,version=version+1,updated_at=statement_timestamp() WHERE id=invitation.id;
 INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata) VALUES(audit_id,destination,account_id,'team.invitation-accepted','succeeded','membership',new_membership_id,correlation_id,jsonb_build_object('role',invitation.role_code));
 RETURN account_id;
END
$function$;

CREATE POLICY employees_access_scope ON app.employees
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (id = app.current_employee_id()))
  WITH CHECK ((SELECT app.has_permission('employee.edit')));

CREATE POLICY employments_access_scope ON app.employments
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (employee_id = app.current_employee_id()))
  WITH CHECK ((SELECT app.has_permission('employee.edit')));

CREATE POLICY salaries_access_scope ON app.salaries
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (employment_id IN (SELECT own.id FROM app.employments AS own WHERE own.employee_id = app.current_employee_id())))
  WITH CHECK ((SELECT app.has_permission('compensation.edit')));

CREATE POLICY compensation_components_access_scope ON app.compensation_components
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (employment_id IN (SELECT own.id FROM app.employments AS own WHERE own.employee_id = app.current_employee_id())))
  WITH CHECK ((SELECT app.has_permission('compensation.edit')));

CREATE POLICY employee_payroll_details_access_scope ON app.employee_payroll_details
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (employee_id = app.current_employee_id()))
  WITH CHECK ((SELECT app.has_permission('employee.edit')) OR (SELECT app.has_permission('compensation.edit')));

CREATE POLICY payroll_runs_access_scope ON app.payroll_runs
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (status = 'finalized' AND app.payroll_run_includes_current_employee(company_id, id)))
  WITH CHECK ((SELECT app.has_permission('payroll.create')) OR (SELECT app.has_permission('payroll.approve')) OR (SELECT app.has_permission('payroll.finalize')));

CREATE POLICY payroll_run_employees_access_scope ON app.payroll_run_employees
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (employee_id = app.current_employee_id() AND app.payroll_run_is_finalized(company_id, payroll_run_id)))
  WITH CHECK ((SELECT app.has_permission('payroll.create')) OR (SELECT app.has_permission('payroll.approve')) OR (SELECT app.has_permission('payroll.finalize')));

CREATE POLICY payroll_run_components_access_scope ON app.payroll_run_components
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (app.payroll_line_is_current_employee_finalized(company_id, payroll_run_employee_id)))
  WITH CHECK ((SELECT app.has_permission('payroll.create')) OR (SELECT app.has_permission('payroll.approve')) OR (SELECT app.has_permission('payroll.finalize')));

CREATE POLICY payroll_periods_access_scope ON app.payroll_periods
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (EXISTS (SELECT 1 FROM app.payroll_runs AS own_run WHERE own_run.company_id = payroll_periods.company_id AND own_run.payroll_period_id = payroll_periods.id)))
  WITH CHECK ((SELECT app.has_permission('payroll.create')));

CREATE POLICY statutory_configurations_access_scope ON app.statutory_configurations
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('statutory.verify')));

CREATE POLICY statutory_sources_access_scope ON app.statutory_sources
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('statutory.verify')));

CREATE POLICY company_payroll_settings_access_scope ON app.company_payroll_settings
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('company.edit')));

CREATE POLICY operations_settings_access_scope ON app.operations_settings
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('company.edit')));

CREATE POLICY gratuity_policies_access_scope ON app.gratuity_policies
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('compensation.edit')));

CREATE POLICY payroll_filing_events_access_scope ON app.payroll_filing_events
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('payroll.finalize')));

CREATE POLICY employee_import_drafts_access_scope ON app.employee_import_drafts
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('employee.edit')));

CREATE POLICY employee_import_batches_access_scope ON app.employee_import_batches
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('employee.edit')));

CREATE POLICY employee_import_batch_items_access_scope ON app.employee_import_batch_items
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('employee.edit')));

CREATE POLICY employee_import_column_memory_access_scope ON app.employee_import_column_memory
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('employee.edit')));

CREATE POLICY company_invitations_access_scope ON app.company_invitations
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('users.manage')) OR (SELECT app.has_permission('employee.invite')));

-- Down Migration
DROP POLICY employees_access_scope ON app.employees;
DROP POLICY employments_access_scope ON app.employments;
DROP POLICY salaries_access_scope ON app.salaries;
DROP POLICY compensation_components_access_scope ON app.compensation_components;
DROP POLICY employee_payroll_details_access_scope ON app.employee_payroll_details;
DROP POLICY payroll_runs_access_scope ON app.payroll_runs;
DROP POLICY payroll_run_employees_access_scope ON app.payroll_run_employees;
DROP POLICY payroll_run_components_access_scope ON app.payroll_run_components;
DROP POLICY payroll_periods_access_scope ON app.payroll_periods;
DROP POLICY statutory_configurations_access_scope ON app.statutory_configurations;
DROP POLICY statutory_sources_access_scope ON app.statutory_sources;
DROP POLICY company_payroll_settings_access_scope ON app.company_payroll_settings;
DROP POLICY operations_settings_access_scope ON app.operations_settings;
DROP POLICY gratuity_policies_access_scope ON app.gratuity_policies;
DROP POLICY payroll_filing_events_access_scope ON app.payroll_filing_events;
DROP POLICY employee_import_drafts_access_scope ON app.employee_import_drafts;
DROP POLICY employee_import_batches_access_scope ON app.employee_import_batches;
DROP POLICY employee_import_batch_items_access_scope ON app.employee_import_batch_items;
DROP POLICY employee_import_column_memory_access_scope ON app.employee_import_column_memory;
DROP POLICY company_invitations_access_scope ON app.company_invitations;

CREATE OR REPLACE FUNCTION app.resolve_company_authorization(
  requested_token_digest text,
  requested_company_id uuid,
  idle_extension_seconds integer
)
RETURNS TABLE (
  session_id uuid,
  user_account_id uuid,
  membership_id uuid,
  csrf_token_digest char(64),
  permission_keys text[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF requested_company_id IS DISTINCT FROM app.current_company_id() THEN
    RAISE EXCEPTION 'Requested company does not match transaction context'
      USING ERRCODE = '42501';
  END IF;

  IF idle_extension_seconds < 60 OR idle_extension_seconds > 86400 THEN
    RAISE EXCEPTION 'session idle extension is outside the supported range'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH refreshed_session AS (
    UPDATE app.sessions AS session
    SET last_seen_at = statement_timestamp(),
        idle_expires_at = LEAST(
          session.absolute_expires_at,
          statement_timestamp()
            + pg_catalog.make_interval(secs => idle_extension_seconds)
        ),
        version = session.version + 1
    FROM app.user_accounts AS account
    WHERE session.token_digest = requested_token_digest
      AND session.user_account_id = account.id
      AND account.status = 'active'
      AND session.revoked_at IS NULL
      AND session.idle_expires_at > statement_timestamp()
      AND session.absolute_expires_at > statement_timestamp()
    RETURNING
      session.id,
      session.user_account_id,
      session.csrf_token_digest
  )
  SELECT
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest,
    COALESCE(
      array_agg(
        DISTINCT permission.permission_key::text
        ORDER BY permission.permission_key::text
      )
        FILTER (WHERE permission.permission_key IS NOT NULL),
      ARRAY[]::text[]
    )
  FROM refreshed_session AS authenticated
  LEFT JOIN app.company_memberships AS membership
    ON membership.company_id = requested_company_id
    AND membership.user_account_id = authenticated.user_account_id
    AND membership.status = 'active'
  LEFT JOIN app.companies AS company
    ON company.id = membership.company_id
    AND company.status = 'active'
  LEFT JOIN app.membership_roles AS assignment
    ON assignment.company_id = company.id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  LEFT JOIN app.roles AS role
    ON role.company_id = assignment.company_id
    AND role.id = assignment.role_id
    AND role.status = 'active'
  LEFT JOIN app.standard_role_permissions AS permission
    ON permission.role_code = role.code
  GROUP BY
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest;
END
$function$;

CREATE OR REPLACE FUNCTION app.inspect_company_invitation(requested_digest text)
RETURNS TABLE(company_id uuid,company_name text,email text,role_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
 SELECT i.company_id,c.name::text,i.email::text,i.role_code::text FROM app.company_invitations i
 JOIN app.companies c ON c.id=i.company_id AND c.status='active'
 JOIN app.company_memberships m ON m.company_id=i.company_id AND m.id=i.invited_by_membership_id AND m.status='active'
 JOIN app.standard_roles invited ON invited.code=i.role_code
 WHERE i.token_digest=requested_digest AND i.status='pending' AND i.expires_at>statement_timestamp()
 AND EXISTS(
  SELECT 1 FROM app.membership_roles a
  JOIN app.roles r ON r.company_id=a.company_id AND r.id=a.role_id AND r.status='active'
  JOIN app.standard_role_permissions p ON p.role_code=r.code
  WHERE a.company_id=m.company_id AND a.membership_id=m.id AND a.assigned_on<=CURRENT_DATE
   AND p.permission_key=invited.grant_permission)
$function$;

CREATE OR REPLACE FUNCTION app.accept_company_invitation(requested_digest text,new_user_id uuid,new_display_name text,new_password_hash text,authenticated_digest text,new_membership_id uuid,new_role_id uuid,audit_id uuid,correlation_id text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
DECLARE invitation app.company_invitations; destination uuid; account_id uuid; selected_role uuid;
BEGIN
 SELECT i.company_id INTO destination FROM app.inspect_company_invitation(requested_digest) i;
 IF destination IS NULL THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(destination::text||':payroll',0));
 SELECT * INTO invitation FROM app.company_invitations WHERE token_digest=requested_digest FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM app.inspect_company_invitation(requested_digest)) THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 SELECT id INTO account_id FROM app.user_accounts WHERE email=invitation.email;
 IF account_id IS NULL THEN
  IF new_password_hash IS NULL THEN RAISE EXCEPTION 'Account credentials are required' USING ERRCODE='22023'; END IF;
  INSERT INTO app.user_accounts(id,email,display_name) VALUES(new_user_id,invitation.email,new_display_name);
  INSERT INTO app.password_credentials(user_account_id,password_hash) VALUES(new_user_id,new_password_hash);
  account_id:=new_user_id;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM app.sessions s JOIN app.user_accounts u ON u.id=s.user_account_id AND u.status='active' WHERE s.user_account_id=account_id AND s.token_digest=authenticated_digest AND s.revoked_at IS NULL AND s.idle_expires_at>statement_timestamp() AND s.absolute_expires_at>statement_timestamp()) THEN
   RAISE EXCEPTION 'Authenticated account does not match invitation' USING ERRCODE='42501';
  END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM app.company_memberships WHERE company_id=destination AND user_account_id=account_id) THEN RAISE EXCEPTION 'Account already has a company membership; manage its access from Team' USING ERRCODE='23505'; END IF;
 INSERT INTO app.roles(id,company_id,code,name)
  SELECT new_role_id,destination,s.code,s.name FROM app.standard_roles s WHERE s.code=invitation.role_code
  ON CONFLICT(company_id,code) DO NOTHING;
 SELECT id INTO selected_role FROM app.roles WHERE company_id=destination AND code=invitation.role_code AND status='active';
 IF selected_role IS NULL THEN RAISE EXCEPTION 'Role is not available' USING ERRCODE='22023'; END IF;
 INSERT INTO app.company_memberships(id,company_id,user_account_id) VALUES(new_membership_id,destination,account_id);
 INSERT INTO app.membership_roles(company_id,membership_id,role_id,assigned_on) VALUES(destination,new_membership_id,selected_role,CURRENT_DATE);
 UPDATE app.company_invitations SET status='accepted',accepted_by_user_id=account_id,version=version+1,updated_at=statement_timestamp() WHERE id=invitation.id;
 INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata) VALUES(audit_id,destination,account_id,'team.invitation-accepted','succeeded','membership',new_membership_id,correlation_id,jsonb_build_object('role',invitation.role_code));
 RETURN account_id;
END
$function$;

DROP FUNCTION app.payroll_line_is_current_employee_finalized(uuid, uuid);
DROP FUNCTION app.payroll_run_is_finalized(uuid, uuid);
DROP FUNCTION app.payroll_run_includes_current_employee(uuid, uuid);
DROP TRIGGER company_memberships_employee_link_guard ON app.company_memberships;
DROP FUNCTION app.guard_membership_employee_link();
ALTER TABLE app.company_invitations
  DROP CONSTRAINT company_invitations_employee_role_check,
  DROP CONSTRAINT company_invitations_employee_fk,
  DROP COLUMN employee_id;
DROP INDEX app.company_memberships_employee_unique;
ALTER TABLE app.company_memberships
  DROP CONSTRAINT company_memberships_employee_fk,
  DROP COLUMN employee_id;
DROP FUNCTION app.current_membership_id();
DROP FUNCTION app.current_employee_id();
DROP FUNCTION app.has_permission(text);
