-- Up Migration
-- Former employees and employee logins (30 November 2026):
-- * An archived employee's login keeps read-only access to their own profile
--   and finalized payslips, instead of losing the link, until HR disables the
--   login. Other self-service permissions stop at archiving.
-- * HR (employee.invite) can disable an employee-only login through a
--   reviewed function; staff logins stay with Team (users.manage).
-- * Membership rows are now readable company-wide only with company.view
--   (otherwise only your own), and writable only with users.manage.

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
  permission_keys text[],
  mfa_required boolean,
  mfa_verified boolean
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
      session.csrf_token_digest,
      session.mfa_verified_at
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
        FILTER (WHERE permission.permission_key IS NOT NULL
          -- A former (archived) employee keeps read-only access to their
          -- own profile and past payslips until their login is disabled.
          AND (employee.status IS DISTINCT FROM 'archived'
            OR permission.permission_key NOT LIKE 'self.%'
            OR permission.permission_key IN ('self.profile.view', 'self.payslips.view'))),
      ARRAY[]::text[]
    ) AS permission_keys,
    COALESCE(bool_or(standard.requires_mfa), false) OR EXISTS (
      SELECT 1 FROM app.mfa_totp_credentials AS credential
      WHERE credential.user_account_id = authenticated.user_account_id
        AND credential.confirmed_at IS NOT NULL
    ) AS mfa_required,
    authenticated.mfa_verified_at IS NOT NULL AS mfa_verified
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
  LEFT JOIN app.membership_roles AS assignment
    ON assignment.company_id = company.id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  LEFT JOIN app.roles AS role
    ON role.company_id = assignment.company_id
    AND role.id = assignment.role_id
    AND role.status = 'active'
  LEFT JOIN app.standard_roles AS standard
    ON standard.code = role.code
  LEFT JOIN app.standard_role_permissions AS permission
    ON permission.role_code = role.code
  GROUP BY
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest,
    authenticated.mfa_verified_at,
    employee.id,
    employee.status;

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
  mfa_required := resolved.mfa_required;
  mfa_verified := resolved.mfa_verified;
  RETURN NEXT;
END
$function$;

CREATE POLICY company_memberships_access_scope ON app.company_memberships
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (id = app.current_membership_id()))
  WITH CHECK ((SELECT app.has_permission('users.manage')));

-- Disables the login linked to an employee when it holds only the Employee
-- role, and revokes that employee's pending invitations. Returns what it did:
-- 'disabled', 'already_disabled', 'no_login' or 'staff_login' (unchanged).
CREATE FUNCTION app.disable_employee_login(requested_employee uuid, audit_id uuid, correlation_id text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  company uuid := app.current_company_id();
  actor uuid;
  linked app.company_memberships;
  revoked integer;
BEGIN
  IF company IS NULL OR NOT app.has_permission('employee.invite') THEN
    RAISE EXCEPTION 'Not allowed to manage employee logins' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.employees WHERE company_id = company AND id = requested_employee) THEN
    RAISE EXCEPTION 'Employee not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT user_account_id INTO actor FROM app.company_memberships
  WHERE company_id = company AND id = app.current_membership_id();
  UPDATE app.company_invitations
  SET status = 'revoked', version = version + 1, updated_at = statement_timestamp()
  WHERE company_id = company AND employee_id = requested_employee AND status = 'pending';
  GET DIAGNOSTICS revoked = ROW_COUNT;
  SELECT * INTO linked FROM app.company_memberships
  WHERE company_id = company AND employee_id = requested_employee FOR UPDATE;
  IF linked.id IS NULL THEN
    RETURN 'no_login';
  END IF;
  IF linked.id = app.current_membership_id() OR EXISTS (
    SELECT 1 FROM app.membership_roles AS assignment
    JOIN app.roles AS role ON role.company_id = assignment.company_id AND role.id = assignment.role_id
    WHERE assignment.company_id = company AND assignment.membership_id = linked.id
      AND role.code <> 'employee'
  ) THEN
    RETURN 'staff_login';
  END IF;
  IF linked.status = 'suspended' THEN
    RETURN 'already_disabled';
  END IF;
  UPDATE app.company_memberships
  SET status = 'suspended', version = version + 1, updated_at = statement_timestamp()
  WHERE id = linked.id;
  INSERT INTO app.audit_events (id, company_id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata)
  VALUES (audit_id, company, actor, 'team.employee-login-disabled', 'succeeded', 'membership', linked.id, correlation_id,
    jsonb_build_object('invitationsRevoked', revoked));
  RETURN 'disabled';
END
$function$;
REVOKE ALL ON FUNCTION app.disable_employee_login(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.disable_employee_login(uuid, uuid, text) TO zampayroll_app;

-- Down Migration
DROP FUNCTION app.disable_employee_login(uuid, uuid, text);
DROP POLICY company_memberships_access_scope ON app.company_memberships;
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
  permission_keys text[],
  mfa_required boolean,
  mfa_verified boolean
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
      session.csrf_token_digest,
      session.mfa_verified_at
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
    ) AS permission_keys,
    COALESCE(bool_or(standard.requires_mfa), false) OR EXISTS (
      SELECT 1 FROM app.mfa_totp_credentials AS credential
      WHERE credential.user_account_id = authenticated.user_account_id
        AND credential.confirmed_at IS NOT NULL
    ) AS mfa_required,
    authenticated.mfa_verified_at IS NOT NULL AS mfa_verified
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
  LEFT JOIN app.standard_roles AS standard
    ON standard.code = role.code
  LEFT JOIN app.standard_role_permissions AS permission
    ON permission.role_code = role.code
  GROUP BY
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest,
    authenticated.mfa_verified_at,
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
  mfa_required := resolved.mfa_required;
  mfa_verified := resolved.mfa_verified;
  RETURN NEXT;
END
$function$;
