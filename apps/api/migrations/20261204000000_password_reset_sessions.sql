-- Up Migration
-- ADR 0017: password reset, password change and session management.
-- Reset tokens are single-use, expire after 30 minutes and are stored only as
-- SHA-256 digests. Completing a reset or changing a password revokes sessions.

CREATE TABLE app.password_reset_requests (
  id uuid PRIMARY KEY,
  user_account_id uuid NOT NULL REFERENCES app.user_accounts (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  token_digest char(64) NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CONSTRAINT password_reset_requests_digest_check CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT password_reset_requests_expiry_check CHECK (
    expires_at > created_at AND expires_at <= created_at + interval '30 minutes'
  ),
  CONSTRAINT password_reset_requests_used_check CHECK (used_at IS NULL OR used_at >= created_at)
);
CREATE INDEX password_reset_requests_user_idx
  ON app.password_reset_requests (user_account_id, created_at DESC);
ALTER TABLE app.password_reset_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.password_reset_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY password_reset_requests_migrator ON app.password_reset_requests
  TO zampayroll_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.password_reset_requests FROM PUBLIC, zampayroll_app;

-- Returns the account to email, or nothing (unknown, inactive or throttled
-- accounts look the same to the caller, which always answers generically).
CREATE FUNCTION app.request_password_reset(
  requested_email text,
  new_request_id uuid,
  new_token_digest text,
  audit_id uuid,
  correlation_id text
)
RETURNS TABLE (user_account_id uuid, email text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  account app.user_accounts;
BEGIN
  SELECT * INTO account FROM app.user_accounts
  WHERE app.user_accounts.email = lower(btrim(requested_email)) AND status = 'active';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(account.id::text || ':password-reset', 0));
  IF (
    SELECT count(*) FROM app.password_reset_requests AS recent
    WHERE recent.user_account_id = account.id
      AND recent.created_at > statement_timestamp() - interval '15 minutes'
  ) >= 3 THEN
    RETURN;
  END IF;
  -- Only the newest link works.
  UPDATE app.password_reset_requests AS earlier
  SET used_at = statement_timestamp()
  WHERE earlier.user_account_id = account.id AND earlier.used_at IS NULL;
  INSERT INTO app.password_reset_requests (id, user_account_id, token_digest, expires_at)
  VALUES (new_request_id, account.id, new_token_digest, statement_timestamp() + interval '30 minutes');
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, account.id, 'authentication.password-reset-requested', 'succeeded',
    'user-account', account.id, correlation_id, '{}'::jsonb
  );
  user_account_id := account.id;
  email := account.email;
  RETURN NEXT;
END
$function$;

CREATE FUNCTION app.complete_password_reset(
  requested_token_digest text,
  new_password_hash text,
  audit_id uuid,
  correlation_id text
)
RETURNS TABLE (user_account_id uuid, email text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  reset app.password_reset_requests;
  account app.user_accounts;
BEGIN
  SELECT * INTO reset FROM app.password_reset_requests
  WHERE token_digest = requested_token_digest FOR UPDATE;
  SELECT * INTO account FROM app.user_accounts WHERE id = reset.user_account_id;
  IF reset.id IS NULL OR reset.used_at IS NOT NULL
    OR reset.expires_at <= statement_timestamp() OR account.status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Reset link is invalid or expired' USING ERRCODE = '22023';
  END IF;
  UPDATE app.password_reset_requests SET used_at = statement_timestamp() WHERE id = reset.id;
  UPDATE app.password_credentials
  SET password_hash = new_password_hash, failed_attempts = 0, locked_until = NULL,
      password_changed_at = statement_timestamp(), updated_at = statement_timestamp(),
      version = version + 1
  WHERE app.password_credentials.user_account_id = account.id;
  UPDATE app.sessions SET revoked_at = statement_timestamp(), version = version + 1
  WHERE app.sessions.user_account_id = account.id AND revoked_at IS NULL;
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, account.id, 'authentication.password-reset-completed', 'succeeded',
    'user-account', account.id, correlation_id, '{}'::jsonb
  );
  user_account_id := account.id;
  email := account.email;
  RETURN NEXT;
END
$function$;

-- The caller verifies the current password first; this changes it for the
-- session's account and signs out every other session.
CREATE FUNCTION app.change_authenticated_password(
  requested_token_digest text,
  new_password_hash text,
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
  current_session app.sessions;
  revoked integer;
BEGIN
  SELECT session.* INTO current_session
  FROM app.sessions AS session
  JOIN app.user_accounts AS account ON account.id = session.user_account_id AND account.status = 'active'
  WHERE session.token_digest = requested_token_digest
    AND session.revoked_at IS NULL
    AND session.idle_expires_at > statement_timestamp()
    AND session.absolute_expires_at > statement_timestamp();
  IF current_session.id IS NULL THEN
    RAISE EXCEPTION 'Password change requires an active session' USING ERRCODE = '42501';
  END IF;
  UPDATE app.password_credentials
  SET password_hash = new_password_hash, failed_attempts = 0, locked_until = NULL,
      password_changed_at = statement_timestamp(), updated_at = statement_timestamp(),
      version = version + 1
  WHERE user_account_id = current_session.user_account_id;
  UPDATE app.sessions SET revoked_at = statement_timestamp(), version = version + 1
  WHERE user_account_id = current_session.user_account_id
    AND id <> current_session.id AND revoked_at IS NULL;
  GET DIAGNOSTICS revoked = ROW_COUNT;
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id, 'authentication.password-changed', 'succeeded',
    'user-account', current_session.user_account_id, correlation_id,
    jsonb_build_object('sessionsRevoked', revoked)
  );
  RETURN revoked;
END
$function$;

CREATE FUNCTION app.list_authenticated_sessions(requested_token_digest text)
RETURNS TABLE (
  id uuid,
  created_at timestamptz,
  last_seen_at timestamptz,
  absolute_expires_at timestamptz,
  current boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT other.id, other.created_at, other.last_seen_at, other.absolute_expires_at,
    other.id = mine.id
  FROM app.sessions AS mine
  JOIN app.user_accounts AS account ON account.id = mine.user_account_id AND account.status = 'active'
  JOIN app.sessions AS other ON other.user_account_id = mine.user_account_id
  WHERE mine.token_digest = requested_token_digest
    AND mine.revoked_at IS NULL
    AND mine.idle_expires_at > statement_timestamp()
    AND mine.absolute_expires_at > statement_timestamp()
    AND other.revoked_at IS NULL
    AND other.idle_expires_at > statement_timestamp()
    AND other.absolute_expires_at > statement_timestamp()
  ORDER BY other.last_seen_at DESC, other.id
$function$;

CREATE FUNCTION app.revoke_other_sessions(
  requested_token_digest text,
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
  current_session app.sessions;
  revoked integer;
BEGIN
  SELECT session.* INTO current_session
  FROM app.sessions AS session
  JOIN app.user_accounts AS account ON account.id = session.user_account_id AND account.status = 'active'
  WHERE session.token_digest = requested_token_digest
    AND session.revoked_at IS NULL
    AND session.idle_expires_at > statement_timestamp()
    AND session.absolute_expires_at > statement_timestamp();
  IF current_session.id IS NULL THEN
    RAISE EXCEPTION 'Requires an active session' USING ERRCODE = '42501';
  END IF;
  UPDATE app.sessions SET revoked_at = statement_timestamp(), version = version + 1
  WHERE user_account_id = current_session.user_account_id
    AND id <> current_session.id AND revoked_at IS NULL;
  GET DIAGNOSTICS revoked = ROW_COUNT;
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id, 'authentication.sessions-revoked', 'succeeded',
    'user-account', current_session.user_account_id, correlation_id,
    jsonb_build_object('sessionsRevoked', revoked)
  );
  RETURN revoked;
END
$function$;

REVOKE ALL ON FUNCTION app.request_password_reset(text, uuid, text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.complete_password_reset(text, text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.change_authenticated_password(text, text, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.list_authenticated_sessions(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.revoke_other_sessions(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_password_reset(text, uuid, text, uuid, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.complete_password_reset(text, text, uuid, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.change_authenticated_password(text, text, uuid, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.list_authenticated_sessions(text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.revoke_other_sessions(text, uuid, text) TO zampayroll_app;

-- Down Migration
DROP FUNCTION app.revoke_other_sessions(text, uuid, text);
DROP FUNCTION app.list_authenticated_sessions(text);
DROP FUNCTION app.change_authenticated_password(text, text, uuid, text);
DROP FUNCTION app.complete_password_reset(text, text, uuid, text);
DROP FUNCTION app.request_password_reset(text, uuid, text, uuid, text);
DROP TABLE app.password_reset_requests;
