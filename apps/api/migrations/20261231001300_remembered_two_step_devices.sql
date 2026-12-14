-- Up Migration
-- ADR 0037: after a successful two-step code, a person may ask this browser
-- not to ask again for 30 days. The browser keeps a random 32-byte token in
-- an HttpOnly cookie; only its SHA-256 digest is stored here. The password
-- is still required at every sign-in. A remembered device stops working
-- when it expires or is forgotten, and also, without any extra writes,
-- when the password changes or two-step sign-in is set up again (the
-- device must be newer than both), so password resets and the operator's
-- two-step reset end every remembered device.
--
-- Grants: the runtime role gets nothing on the table and EXECUTE on the
-- four functions below only; every function revokes PUBLIC first.
-- app.apply_retention() is replaced with one more purge; its grants are
-- restated unchanged.

CREATE TABLE app.mfa_remembered_devices (
  id uuid PRIMARY KEY,
  user_account_id uuid NOT NULL REFERENCES app.user_accounts (id)
    ON UPDATE RESTRICT ON DELETE RESTRICT,
  token_digest char(64) NOT NULL,
  label varchar(60) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT mfa_remembered_devices_digest_check CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT mfa_remembered_devices_digest_unique UNIQUE (token_digest),
  CONSTRAINT mfa_remembered_devices_label_check CHECK (
    label = btrim(label) AND char_length(label) BETWEEN 1 AND 60 AND label !~ '[[:cntrl:]]'
  ),
  CONSTRAINT mfa_remembered_devices_expiry_check CHECK (
    expires_at > created_at AND expires_at <= created_at + interval '30 days'
  ),
  CONSTRAINT mfa_remembered_devices_used_check CHECK (last_used_at IS NULL OR last_used_at >= created_at),
  CONSTRAINT mfa_remembered_devices_revoked_check CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX mfa_remembered_devices_account_idx
  ON app.mfa_remembered_devices (user_account_id, created_at DESC)
  WHERE revoked_at IS NULL;

ALTER TABLE app.mfa_remembered_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mfa_remembered_devices FORCE ROW LEVEL SECURITY;
CREATE POLICY mfa_remembered_devices_migrator ON app.mfa_remembered_devices
  TO zampayroll_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.mfa_remembered_devices FROM PUBLIC, zampayroll_app;

-- A remembered device the given account can still use, or nothing.
CREATE FUNCTION app.usable_mfa_device(requested_user uuid, requested_device_digest text)
RETURNS app.mfa_remembered_devices
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT device.*
  FROM app.mfa_remembered_devices AS device
  JOIN app.mfa_totp_credentials AS credential
    ON credential.user_account_id = device.user_account_id
  JOIN app.password_credentials AS password
    ON password.user_account_id = device.user_account_id
  WHERE device.user_account_id = requested_user
    AND device.token_digest = requested_device_digest
    AND device.revoked_at IS NULL
    AND device.expires_at > statement_timestamp()
    AND credential.confirmed_at IS NOT NULL
    AND credential.confirmed_at <= device.created_at
    AND password.password_changed_at <= device.created_at
$function$;
REVOKE ALL ON FUNCTION app.usable_mfa_device(uuid, text) FROM PUBLIC;

-- Remembers this browser straight after a successful second step.
CREATE FUNCTION app.remember_mfa_device(
  requested_token_digest text,
  new_device_id uuid,
  new_device_digest text,
  device_label text,
  audit_id uuid,
  correlation_id text
)
RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  current_session app.sessions := app.mfa_session(requested_token_digest);
  expiry timestamptz := statement_timestamp() + interval '30 days';
BEGIN
  IF current_session.id IS NULL THEN
    RAISE EXCEPTION 'Requires an active session' USING ERRCODE = '42501';
  END IF;
  -- Only in the moment of a fresh second step, never later from a session.
  IF current_session.mfa_verified_at IS NULL
    OR current_session.mfa_verified_at < statement_timestamp() - interval '10 minutes' THEN
    RAISE EXCEPTION 'Requires a fresh two-step sign-in' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM app.mfa_totp_credentials
    WHERE user_account_id = current_session.user_account_id AND confirmed_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Two-step sign-in is not set up' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.mfa_remembered_devices (id, user_account_id, token_digest, label, expires_at)
  VALUES (new_device_id, current_session.user_account_id, new_device_digest, device_label, expiry);

  -- At most ten remembered devices per person; the oldest are forgotten.
  UPDATE app.mfa_remembered_devices SET revoked_at = statement_timestamp()
  WHERE id IN (
    SELECT id FROM app.mfa_remembered_devices
    WHERE user_account_id = current_session.user_account_id AND revoked_at IS NULL
    ORDER BY created_at DESC, id
    OFFSET 10
  );

  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id, 'authentication.mfa-device-remembered',
    'succeeded', 'user-account', current_session.user_account_id, correlation_id, '{}'::jsonb
  );
  RETURN expiry;
END
$function$;
REVOKE ALL ON FUNCTION app.remember_mfa_device(text, uuid, text, text, uuid, text) FROM PUBLIC;

-- At sign-in, after the password: a remembered device counts as the second step.
CREATE FUNCTION app.use_remembered_mfa_device(
  requested_token_digest text,
  requested_device_digest text,
  audit_id uuid,
  correlation_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  current_session app.sessions := app.mfa_session(requested_token_digest);
  device app.mfa_remembered_devices;
BEGIN
  IF current_session.id IS NULL THEN
    RETURN false;
  END IF;
  device := app.usable_mfa_device(current_session.user_account_id, requested_device_digest);
  IF device.id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE app.mfa_remembered_devices SET last_used_at = statement_timestamp()
  WHERE id = device.id;
  UPDATE app.sessions SET mfa_verified_at = statement_timestamp(), version = version + 1
  WHERE id = current_session.id;
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id, 'authentication.mfa-remembered-device-used',
    'succeeded', 'user-account', current_session.user_account_id, correlation_id, '{}'::jsonb
  );
  RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION app.use_remembered_mfa_device(text, text, uuid, text) FROM PUBLIC;

-- The caller's devices that still skip the code, newest first.
CREATE FUNCTION app.list_remembered_mfa_devices(
  requested_token_digest text,
  current_device_digest text
)
RETURNS TABLE (
  id uuid,
  label text,
  created_at timestamptz,
  last_used_at timestamptz,
  expires_at timestamptz,
  current boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT device.id, device.label::text, device.created_at, device.last_used_at,
    device.expires_at, device.token_digest = current_device_digest
  FROM app.mfa_session(requested_token_digest) AS session
  JOIN app.mfa_remembered_devices AS device
    ON device.user_account_id = session.user_account_id
  WHERE session.id IS NOT NULL
    AND (app.usable_mfa_device(session.user_account_id, device.token_digest)).id IS NOT NULL
  ORDER BY device.created_at DESC, device.id
$function$;
REVOKE ALL ON FUNCTION app.list_remembered_mfa_devices(text, text) FROM PUBLIC;

-- Forgets every remembered device of the caller; returns how many.
CREATE FUNCTION app.forget_remembered_mfa_devices(
  requested_token_digest text,
  audit_id uuid,
  correlation_id text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  current_session app.sessions := app.mfa_session(requested_token_digest);
  forgotten integer;
BEGIN
  IF current_session.id IS NULL THEN
    RAISE EXCEPTION 'Requires an active session' USING ERRCODE = '42501';
  END IF;
  UPDATE app.mfa_remembered_devices SET revoked_at = statement_timestamp()
  WHERE user_account_id = current_session.user_account_id AND revoked_at IS NULL;
  GET DIAGNOSTICS forgotten = ROW_COUNT;
  INSERT INTO app.audit_events (
    id, actor_user_account_id, event_type, outcome, target_type, target_id, request_id, metadata
  ) VALUES (
    audit_id, current_session.user_account_id, 'authentication.mfa-devices-forgotten',
    'succeeded', 'user-account', current_session.user_account_id, correlation_id,
    jsonb_build_object('count', forgotten)
  );
  RETURN forgotten;
END
$function$;
REVOKE ALL ON FUNCTION app.forget_remembered_mfa_devices(text, uuid, text) FROM PUBLIC;

-- ADR 0031 retention: forgotten or expired devices go 30 days later, like
-- revoked sessions and used recovery codes.
CREATE OR REPLACE FUNCTION app.apply_retention()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app'
AS $function$
DECLARE
  notifications integer;
  outbox_cleared integer;
  outbox_deleted integer;
  sessions integer;
  resets integer;
  codes integer;
  devices integer;
BEGIN
  DELETE FROM app.notifications
  WHERE created_at < statement_timestamp() - interval '12 months';
  GET DIAGNOSTICS notifications = ROW_COUNT;

  UPDATE app.email_outbox
  SET to_address = 'cleared@invalid', params = '{}'::jsonb, updated_at = statement_timestamp()
  WHERE status IN ('sent', 'failed')
    AND updated_at < statement_timestamp() - interval '30 days'
    AND to_address <> 'cleared@invalid';
  GET DIAGNOSTICS outbox_cleared = ROW_COUNT;
  DELETE FROM app.email_outbox
  WHERE status IN ('sent', 'failed')
    AND created_at < statement_timestamp() - interval '90 days';
  GET DIAGNOSTICS outbox_deleted = ROW_COUNT;

  DELETE FROM app.sessions
  WHERE COALESCE(revoked_at, least(idle_expires_at, absolute_expires_at))
        < statement_timestamp() - interval '30 days';
  GET DIAGNOSTICS sessions = ROW_COUNT;

  DELETE FROM app.password_reset_requests
  WHERE COALESCE(used_at, expires_at) < statement_timestamp() - interval '30 days';
  GET DIAGNOSTICS resets = ROW_COUNT;

  DELETE FROM app.mfa_recovery_codes
  WHERE used_at < statement_timestamp() - interval '30 days';
  GET DIAGNOSTICS codes = ROW_COUNT;

  DELETE FROM app.mfa_remembered_devices
  WHERE COALESCE(revoked_at, expires_at) < statement_timestamp() - interval '30 days';
  GET DIAGNOSTICS devices = ROW_COUNT;

  RETURN jsonb_build_object(
    'notifications', notifications, 'outboxCleared', outbox_cleared,
    'outboxDeleted', outbox_deleted, 'sessions', sessions,
    'passwordResets', resets, 'recoveryCodes', codes,
    'rememberedDevices', devices);
END
$function$;
REVOKE ALL ON FUNCTION app.apply_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_retention() TO zampayroll_app;

GRANT EXECUTE ON FUNCTION app.remember_mfa_device(text, uuid, text, text, uuid, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.use_remembered_mfa_device(text, text, uuid, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.list_remembered_mfa_devices(text, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.forget_remembered_mfa_devices(text, uuid, text) TO zampayroll_app;

-- Down Migration
CREATE OR REPLACE FUNCTION app.apply_retention()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app'
AS $function$
DECLARE
  notifications integer;
  outbox_cleared integer;
  outbox_deleted integer;
  sessions integer;
  resets integer;
  codes integer;
BEGIN
  DELETE FROM app.notifications
  WHERE created_at < statement_timestamp() - interval '12 months';
  GET DIAGNOSTICS notifications = ROW_COUNT;

  UPDATE app.email_outbox
  SET to_address = 'cleared@invalid', params = '{}'::jsonb, updated_at = statement_timestamp()
  WHERE status IN ('sent', 'failed')
    AND updated_at < statement_timestamp() - interval '30 days'
    AND to_address <> 'cleared@invalid';
  GET DIAGNOSTICS outbox_cleared = ROW_COUNT;
  DELETE FROM app.email_outbox
  WHERE status IN ('sent', 'failed')
    AND created_at < statement_timestamp() - interval '90 days';
  GET DIAGNOSTICS outbox_deleted = ROW_COUNT;

  DELETE FROM app.sessions
  WHERE COALESCE(revoked_at, least(idle_expires_at, absolute_expires_at))
        < statement_timestamp() - interval '30 days';
  GET DIAGNOSTICS sessions = ROW_COUNT;

  DELETE FROM app.password_reset_requests
  WHERE COALESCE(used_at, expires_at) < statement_timestamp() - interval '30 days';
  GET DIAGNOSTICS resets = ROW_COUNT;

  DELETE FROM app.mfa_recovery_codes
  WHERE used_at < statement_timestamp() - interval '30 days';
  GET DIAGNOSTICS codes = ROW_COUNT;

  RETURN jsonb_build_object(
    'notifications', notifications, 'outboxCleared', outbox_cleared,
    'outboxDeleted', outbox_deleted, 'sessions', sessions,
    'passwordResets', resets, 'recoveryCodes', codes);
END
$function$;
REVOKE ALL ON FUNCTION app.apply_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_retention() TO zampayroll_app;
DROP FUNCTION IF EXISTS app.forget_remembered_mfa_devices(text, uuid, text);
DROP FUNCTION IF EXISTS app.list_remembered_mfa_devices(text, text);
DROP FUNCTION IF EXISTS app.use_remembered_mfa_device(text, text, uuid, text);
DROP FUNCTION IF EXISTS app.remember_mfa_device(text, uuid, text, text, uuid, text);
DROP FUNCTION IF EXISTS app.usable_mfa_device(uuid, text);
DROP TABLE IF EXISTS app.mfa_remembered_devices;
