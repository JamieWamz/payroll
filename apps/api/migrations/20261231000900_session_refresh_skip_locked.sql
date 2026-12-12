-- Up Migration
-- Session refresh no longer waits on another request's row lock.
--
-- Every company request refreshed the caller's session row (last_seen_at,
-- idle expiry) inside its own transaction and held that row lock until the
-- transaction ended. Parallel requests from one person (a screen loads
-- several lists at once) queued behind each other, and one slow request made
-- the rest fail with a statement timeout (500). The session is now read with
-- a plain snapshot read, and the refresh takes the row with FOR UPDATE SKIP
-- LOCKED: when another transaction holds it, that transaction is refreshing
-- or revoking the same session, so this one skips the refresh.
--
-- Revocation: a request that starts before a logout or reset commits may
-- still complete, as it already could when its statement started first. A
-- request that starts after the commit sees the revoked session and is
-- refused, as before.
--
-- Grants: CREATE OR REPLACE keeps each function's owner and ACL (EXECUTE for
-- zampayroll_app only; PUBLIC was revoked when they were created). No table
-- grants change.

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

  -- Read the session without waiting on its row lock, then refresh it only
  -- if no other transaction holds that lock. Concurrent requests from one
  -- person used to queue behind each other's whole transaction on this row
  -- and hit the statement timeout; the holder is refreshing (or revoking)
  -- the same session anyway.
  WITH live_session AS (
    SELECT
      session.id,
      session.user_account_id,
      session.csrf_token_digest,
      session.mfa_verified_at
    FROM app.sessions AS session
    JOIN app.user_accounts AS account
      ON account.id = session.user_account_id
    WHERE session.token_digest = requested_token_digest
      AND account.status = 'active'
      AND session.revoked_at IS NULL
      AND session.idle_expires_at > statement_timestamp()
      AND session.absolute_expires_at > statement_timestamp()
  ),
  refreshed_session AS (
    UPDATE app.sessions AS session
    SET last_seen_at = statement_timestamp(),
        idle_expires_at = LEAST(
          session.absolute_expires_at,
          statement_timestamp()
            + pg_catalog.make_interval(secs => idle_extension_seconds)
        ),
        version = session.version + 1
    WHERE session.id IN (
      SELECT candidate.id
      FROM app.sessions AS candidate
      WHERE candidate.id IN (SELECT live_session.id FROM live_session)
        AND candidate.revoked_at IS NULL
      FOR UPDATE SKIP LOCKED
    )
    RETURNING session.id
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
  FROM live_session AS authenticated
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

CREATE OR REPLACE FUNCTION app.resolve_authenticated_session(
  requested_token_digest text,
  idle_extension_seconds integer
)
RETURNS TABLE (
  session_id uuid,
  user_account_id uuid,
  email varchar(254),
  display_name varchar(120),
  csrf_token_digest char(64),
  idle_expires_at timestamptz,
  absolute_expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF idle_extension_seconds < 60 OR idle_extension_seconds > 86400 THEN
    RAISE EXCEPTION 'session idle extension is outside the supported range'
      USING ERRCODE = '22023';
  END IF;

  -- As in resolve_company_authorization: never wait on another request's
  -- lock on this session row; skip the refresh when it is held.
  RETURN QUERY
  WITH live_session AS (
    SELECT
      session.id,
      account.id AS account_id,
      account.email,
      account.display_name,
      session.csrf_token_digest,
      session.idle_expires_at,
      session.absolute_expires_at
    FROM app.sessions AS session
    JOIN app.user_accounts AS account
      ON account.id = session.user_account_id
    WHERE session.token_digest = requested_token_digest
      AND account.status = 'active'
      AND session.revoked_at IS NULL
      AND session.idle_expires_at > statement_timestamp()
      AND session.absolute_expires_at > statement_timestamp()
  ),
  refreshed_session AS (
    UPDATE app.sessions AS session
    SET last_seen_at = statement_timestamp(),
        idle_expires_at = LEAST(
          session.absolute_expires_at,
          statement_timestamp()
            + pg_catalog.make_interval(secs => idle_extension_seconds)
        ),
        version = session.version + 1
    WHERE session.id IN (
      SELECT candidate.id
      FROM app.sessions AS candidate
      WHERE candidate.id IN (SELECT live_session.id FROM live_session)
        AND candidate.revoked_at IS NULL
      FOR UPDATE SKIP LOCKED
    )
    RETURNING session.id, session.idle_expires_at
  )
  SELECT
    live.id,
    live.account_id,
    live.email,
    live.display_name,
    live.csrf_token_digest,
    COALESCE(refreshed.idle_expires_at, live.idle_expires_at),
    live.absolute_expires_at
  FROM live_session AS live
  LEFT JOIN refreshed_session AS refreshed ON refreshed.id = live.id;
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

CREATE OR REPLACE FUNCTION app.resolve_authenticated_session(
  requested_token_digest text,
  idle_extension_seconds integer
)
RETURNS TABLE (
  session_id uuid,
  user_account_id uuid,
  email varchar(254),
  display_name varchar(120),
  csrf_token_digest char(64),
  idle_expires_at timestamptz,
  absolute_expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF idle_extension_seconds < 60 OR idle_extension_seconds > 86400 THEN
    RAISE EXCEPTION 'session idle extension is outside the supported range'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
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
    account.id,
    account.email,
    account.display_name,
    session.csrf_token_digest,
    session.idle_expires_at,
    session.absolute_expires_at;
END
$function$;
