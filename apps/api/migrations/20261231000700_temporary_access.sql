-- Up Migration
-- ADR 0032: temporary access for implementation partners. A membership may
-- carry an access end (at most 30 days ahead, set by an Owner or
-- Administrator and audited); after it the resolver treats the membership as
-- inactive, so every route and RLS policy refuses it, while the record and
-- its audit history stay.
--
-- resolve_company_authorization (last defined in 20261207000000) is
-- redefined unchanged except for the access end check. Its grants are
-- unchanged.

ALTER TABLE app.company_memberships
  ADD COLUMN access_expires_at timestamptz,
  ADD CONSTRAINT company_memberships_access_expiry_check
    CHECK (access_expires_at IS NULL OR access_expires_at > created_at);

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
    -- ADR 0032: time-limited access (an implementation partner) ends by
    -- itself; no grant survives its end date.
    AND (membership.access_expires_at IS NULL
         OR membership.access_expires_at > statement_timestamp())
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

-- Down Migration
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
ALTER TABLE app.company_memberships
  DROP CONSTRAINT company_memberships_access_expiry_check,
  DROP COLUMN access_expires_at;
