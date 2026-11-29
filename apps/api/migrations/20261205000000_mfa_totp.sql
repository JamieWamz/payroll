-- Up Migration
-- ADR 0017: TOTP two-step sign-in (RFC 6238). Required for Owners and
-- Administrators; optional for everyone else. The TOTP secret is stored
-- AES-256-GCM encrypted by the API; recovery codes only as SHA-256 digests.
-- The runtime role reaches these tables only through the functions below.

ALTER TABLE app.sessions ADD COLUMN mfa_verified_at timestamptz,
  ADD CONSTRAINT sessions_mfa_verified_check
    CHECK (mfa_verified_at IS NULL OR mfa_verified_at >= created_at);

CREATE TABLE app.mfa_totp_credentials (
  user_account_id uuid PRIMARY KEY REFERENCES app.user_accounts (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  secret_ciphertext text NOT NULL,
  confirmed_at timestamptz,
  last_used_step bigint,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT mfa_totp_credentials_secret_check CHECK (char_length(secret_ciphertext) BETWEEN 20 AND 400),
  CONSTRAINT mfa_totp_credentials_step_check CHECK (last_used_step IS NULL OR last_used_step > 0)
);

CREATE TABLE app.mfa_recovery_codes (
  id uuid PRIMARY KEY,
  user_account_id uuid NOT NULL REFERENCES app.user_accounts (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  code_digest char(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  used_at timestamptz,
  CONSTRAINT mfa_recovery_codes_digest_check CHECK (code_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT mfa_recovery_codes_unique UNIQUE (user_account_id, code_digest)
);

ALTER TABLE app.mfa_totp_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mfa_totp_credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE app.mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mfa_recovery_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY mfa_totp_credentials_migrator ON app.mfa_totp_credentials
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY mfa_recovery_codes_migrator ON app.mfa_recovery_codes
  TO zampayroll_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.mfa_totp_credentials, app.mfa_recovery_codes FROM PUBLIC, zampayroll_app;

-- The live session behind a token, or nothing.
CREATE FUNCTION app.mfa_session(requested_token_digest text)
RETURNS app.sessions
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT session.*
  FROM app.sessions AS session
  JOIN app.user_accounts AS account ON account.id = session.user_account_id AND account.status = 'active'
  WHERE session.token_digest = requested_token_digest
    AND session.revoked_at IS NULL
    AND session.idle_expires_at > statement_timestamp()
    AND session.absolute_expires_at > statement_timestamp()
$function$;
REVOKE ALL ON FUNCTION app.mfa_session(text) FROM PUBLIC;

CREATE FUNCTION app.account_requires_mfa(requested_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM app.company_memberships AS membership
    JOIN app.companies AS company ON company.id = membership.company_id AND company.status = 'active'
    JOIN app.membership_roles AS assignment
      ON assignment.company_id = membership.company_id AND assignment.membership_id = membership.id
    JOIN app.roles AS role
      ON role.company_id = assignment.company_id AND role.id = assignment.role_id AND role.status = 'active'
    JOIN app.standard_roles AS standard ON standard.code = role.code AND standard.requires_mfa
    WHERE membership.user_account_id = requested_user AND membership.status = 'active'
  )
$function$;
REVOKE ALL ON FUNCTION app.account_requires_mfa(uuid) FROM PUBLIC;

CREATE FUNCTION app.mfa_status(requested_token_digest text)
RETURNS TABLE (
  user_account_id uuid,
  enrolled boolean,
  verified boolean,
  required boolean,
  locked boolean,
  recovery_codes_left integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT session.user_account_id,
    credential.confirmed_at IS NOT NULL,
    session.mfa_verified_at IS NOT NULL,
    app.account_requires_mfa(session.user_account_id),
    COALESCE(password.locked_until > statement_timestamp(), false),
    (SELECT count(*)::integer FROM app.mfa_recovery_codes AS code
     WHERE code.user_account_id = session.user_account_id AND code.used_at IS NULL)
  FROM app.mfa_session(requested_token_digest) AS session
  LEFT JOIN app.mfa_totp_credentials AS credential
    ON credential.user_account_id = session.user_account_id
  LEFT JOIN app.password_credentials AS password
    ON password.user_account_id = session.user_account_id
  WHERE session.id IS NOT NULL
$function$;

-- Starts (or restarts) enrolment with a new, unconfirmed secret.
CREATE FUNCTION app.begin_mfa_enrolment(requested_token_digest text, new_secret_ciphertext text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  current_session app.sessions := app.mfa_session(requested_token_digest);
BEGIN
  IF current_session.id IS NULL THEN
    RAISE EXCEPTION 'Requires an active session' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM app.mfa_totp_credentials
             WHERE user_account_id = current_session.user_account_id AND confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Two-step sign-in is already on' USING ERRCODE = '22023';
  END IF;
  INSERT INTO app.mfa_totp_credentials (user_account_id, secret_ciphertext)
  VALUES (current_session.user_account_id, new_secret_ciphertext)
  ON CONFLICT (user_account_id) DO UPDATE
    SET secret_ciphertext = EXCLUDED.secret_ciphertext, last_used_step = NULL,
        updated_at = statement_timestamp();
END
$function$;

CREATE FUNCTION app.mfa_secret(requested_token_digest text)
RETURNS TABLE (user_account_id uuid, secret_ciphertext text, confirmed boolean, last_used_step bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT credential.user_account_id, credential.secret_ciphertext,
    credential.confirmed_at IS NOT NULL, credential.last_used_step
  FROM app.mfa_session(requested_token_digest) AS session
  JOIN app.mfa_totp_credentials AS credential ON credential.user_account_id = session.user_account_id
  WHERE session.id IS NOT NULL
$function$;

-- Records a correct code for this step. Returns false for a replayed or
-- older step, so a code works at most once.
CREATE FUNCTION app.accept_mfa_step(
  requested_token_digest text,
  verified_step bigint,
  new_recovery_digests text[],
  audit_id uuid,
  correlation_id text
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  current_session app.sessions := app.mfa_session(requested_token_digest);
  credential app.mfa_totp_credentials;
  enrolling boolean;
BEGIN
  IF current_session.id IS NULL THEN
    RAISE EXCEPTION 'Requires an active session' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO credential FROM app.mfa_totp_credentials
  WHERE user_account_id = current_session.user_account_id FOR UPDATE;
  IF credential.user_account_id IS NULL
    OR verified_step <= COALESCE(credential.last_used_step, 0) THEN
    RETURN false;
  END IF;
  enrolling := credential.confirmed_at IS NULL;
  IF enrolling AND cardinality(new_recovery_digests) <> 10 THEN
    RAISE EXCEPTION 'Enrolment needs ten recovery codes' USING ERRCODE = '22023';
  END IF;
  UPDATE app.mfa_totp_credentials
  SET last_used_step = verified_step,
      confirmed_at = COALESCE(confirmed_at, statement_timestamp()),
      updated_at = statement_timestamp()
  WHERE user_account_id = current_session.user_account_id;
  IF enrolling THEN
    UPDATE app.mfa_recovery_codes SET used_at = statement_timestamp()
    WHERE user_account_id = current_session.user_account_id AND used_at IS NULL;
    INSERT INTO app.mfa_recovery_codes (id, user_account_id, code_digest)
    SELECT gen_random_uuid(), current_session.user_account_id, digest
    FROM unnest(new_recovery_digests) AS digest;
  END IF;
  UPDATE app.sessions SET mfa_verified_at = statement_timestamp(), version = version + 1
  WHERE id = current_session.id;
  UPDATE app.password_credentials
  SET failed_attempts = 0, locked_until = NULL, updated_at = statement_timestamp(), version = version + 1
  WHERE user_account_id = current_session.user_account_id;
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id,
    CASE WHEN enrolling THEN 'authentication.mfa-enrolled' ELSE 'authentication.mfa-verified' END,
    'succeeded', 'user-account', current_session.user_account_id, correlation_id, '{}'::jsonb
  );
  RETURN true;
END
$function$;

-- A wrong code counts towards the same lockout as a wrong password.
CREATE FUNCTION app.record_mfa_failure(requested_token_digest text, audit_id uuid, correlation_id text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  current_session app.sessions := app.mfa_session(requested_token_digest);
BEGIN
  IF current_session.id IS NULL THEN
    RETURN;
  END IF;
  PERFORM app.record_authentication_failure(current_session.user_account_id);
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id, 'authentication.mfa-failed', 'denied',
    'user-account', current_session.user_account_id, correlation_id, '{}'::jsonb
  );
END
$function$;

-- Verifies the session with a single-use recovery code. Returns the number
-- of codes left, or NULL when the code is wrong or already used.
CREATE FUNCTION app.use_mfa_recovery_code(
  requested_token_digest text,
  requested_code_digest text,
  audit_id uuid,
  correlation_id text
)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  current_session app.sessions := app.mfa_session(requested_token_digest);
  used uuid;
  remaining integer;
BEGIN
  IF current_session.id IS NULL THEN
    RAISE EXCEPTION 'Requires an active session' USING ERRCODE = '42501';
  END IF;
  UPDATE app.mfa_recovery_codes SET used_at = statement_timestamp()
  WHERE user_account_id = current_session.user_account_id
    AND code_digest = requested_code_digest AND used_at IS NULL
    AND EXISTS (SELECT 1 FROM app.mfa_totp_credentials AS credential
                WHERE credential.user_account_id = current_session.user_account_id
                  AND credential.confirmed_at IS NOT NULL)
  RETURNING id INTO used;
  IF used IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE app.sessions SET mfa_verified_at = statement_timestamp(), version = version + 1
  WHERE id = current_session.id;
  SELECT count(*)::integer INTO remaining FROM app.mfa_recovery_codes
  WHERE user_account_id = current_session.user_account_id AND used_at IS NULL;
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id, 'authentication.mfa-recovery-used', 'succeeded',
    'user-account', current_session.user_account_id, correlation_id,
    jsonb_build_object('remaining', remaining)
  );
  RETURN remaining;
END
$function$;

-- Replaces the recovery codes; only from a session that passed two-step.
CREATE FUNCTION app.replace_mfa_recovery_codes(
  requested_token_digest text,
  new_recovery_digests text[],
  audit_id uuid,
  correlation_id text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  current_session app.sessions := app.mfa_session(requested_token_digest);
BEGIN
  IF current_session.id IS NULL OR current_session.mfa_verified_at IS NULL THEN
    RAISE EXCEPTION 'Requires a two-step verified session' USING ERRCODE = '42501';
  END IF;
  IF cardinality(new_recovery_digests) <> 10 THEN
    RAISE EXCEPTION 'Ten recovery codes are required' USING ERRCODE = '22023';
  END IF;
  UPDATE app.mfa_recovery_codes SET used_at = statement_timestamp()
  WHERE user_account_id = current_session.user_account_id AND used_at IS NULL;
  INSERT INTO app.mfa_recovery_codes (id, user_account_id, code_digest)
  SELECT gen_random_uuid(), current_session.user_account_id, digest
  FROM unnest(new_recovery_digests) AS digest;
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id, 'authentication.mfa-recovery-codes-replaced',
    'succeeded', 'user-account', current_session.user_account_id, correlation_id, '{}'::jsonb
  );
END
$function$;

REVOKE ALL ON FUNCTION app.account_requires_mfa(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.mfa_status(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.begin_mfa_enrolment(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.mfa_secret(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.accept_mfa_step(text, bigint, text[], uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_mfa_failure(text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.use_mfa_recovery_code(text, text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.replace_mfa_recovery_codes(text, text[], uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mfa_status(text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.begin_mfa_enrolment(text, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.mfa_secret(text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.accept_mfa_step(text, bigint, text[], uuid, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.record_mfa_failure(text, uuid, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.use_mfa_recovery_code(text, text, uuid, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.replace_mfa_recovery_codes(text, text[], uuid, text) TO zampayroll_app;

-- The resolver also reports whether this membership's role needs two-step
-- sign-in and whether the session has passed it, so the authorization layer
-- (in the same transaction) can refuse company access until it has.
DROP FUNCTION app.resolve_company_authorization(text, uuid, integer);
CREATE FUNCTION app.resolve_company_authorization(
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
REVOKE ALL ON FUNCTION app.resolve_company_authorization(text, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_company_authorization(text, uuid, integer) TO zampayroll_app;

-- Down Migration
DROP FUNCTION app.resolve_company_authorization(text, uuid, integer);
CREATE FUNCTION app.resolve_company_authorization(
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
REVOKE ALL ON FUNCTION app.resolve_company_authorization(text, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_company_authorization(text, uuid, integer) TO zampayroll_app;

DROP FUNCTION app.replace_mfa_recovery_codes(text, text[], uuid, text);
DROP FUNCTION app.use_mfa_recovery_code(text, text, uuid, text);
DROP FUNCTION app.record_mfa_failure(text, uuid, text);
DROP FUNCTION app.accept_mfa_step(text, bigint, text[], uuid, text);
DROP FUNCTION app.mfa_secret(text);
DROP FUNCTION app.begin_mfa_enrolment(text, text);
DROP FUNCTION app.mfa_status(text);
DROP FUNCTION app.account_requires_mfa(uuid);
DROP FUNCTION app.mfa_session(text);
DROP TABLE app.mfa_recovery_codes;
DROP TABLE app.mfa_totp_credentials;
ALTER TABLE app.sessions DROP CONSTRAINT sessions_mfa_verified_check, DROP COLUMN mfa_verified_at;
