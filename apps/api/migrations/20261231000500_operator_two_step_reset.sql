-- Up Migration
-- ADR 0030 (P7): recovering an account whose owner lost both their
-- authenticator and their recovery codes. A company has exactly one Owner, so
-- nobody inside it can vouch for them; recovery is an operator step after an
-- identity check recorded outside the database (docs/runbook.md section 8).
--
-- app.operator_reset_two_step removes the two-step credential (so the next
-- sign-in must set it up again), marks unused recovery codes as used, revokes
-- every session, records an audit event for each of the person's companies
-- and emails the person. It returns counts only.
--
-- Grants: owned by the migrator and revoked from PUBLIC and from the runtime
-- role, so only the deployment operator connection can run it.

CREATE FUNCTION app.operator_reset_two_step(target_email text, operator_reference text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SET search_path = pg_catalog, app
AS $function$
DECLARE
  account app.user_accounts%ROWTYPE;
  revoked integer;
  companies integer;
BEGIN
  IF operator_reference IS NULL OR operator_reference !~ '^[A-Za-z0-9._:/-]{3,64}$' THEN
    RAISE EXCEPTION 'a case reference (3-64 letters, digits or ._:/-) is required'
      USING ERRCODE = '22023';
  END IF;
  SELECT * INTO account FROM app.user_accounts WHERE email = lower(btrim(target_email));
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not-found');
  END IF;

  DELETE FROM app.mfa_totp_credentials WHERE user_account_id = account.id;
  UPDATE app.mfa_recovery_codes SET used_at = statement_timestamp()
  WHERE user_account_id = account.id AND used_at IS NULL;
  UPDATE app.sessions
  SET revoked_at = statement_timestamp(), version = version + 1
  WHERE user_account_id = account.id AND revoked_at IS NULL;
  GET DIAGNOSTICS revoked = ROW_COUNT;

  INSERT INTO app.audit_events (
    id, company_id, actor_user_account_id, event_type, outcome, target_type, target_id,
    request_id, metadata
  )
  SELECT gen_random_uuid(), membership.company_id, NULL,
         'identity.two-step-reset-by-operator', 'succeeded', 'user-account', account.id,
         'operator:' || operator_reference, jsonb_build_object('case_reference', operator_reference)
  FROM app.company_memberships AS membership
  WHERE membership.user_account_id = account.id AND membership.status = 'active';
  GET DIAGNOSTICS companies = ROW_COUNT;
  IF companies = 0 THEN
    INSERT INTO app.audit_events (
      id, company_id, actor_user_account_id, event_type, outcome, target_type, target_id,
      request_id, metadata
    ) VALUES (
      gen_random_uuid(), NULL, NULL, 'identity.two-step-reset-by-operator', 'succeeded',
      'user-account', account.id, 'operator:' || operator_reference,
      jsonb_build_object('case_reference', operator_reference)
    );
  END IF;

  PERFORM app.enqueue_email(gen_random_uuid(), NULL, account.email, 'two-step-reset',
    '{}'::jsonb, NULL);
  RETURN jsonb_build_object('ok', true, 'sessionsRevoked', revoked, 'companies', companies);
END
$function$;
-- The migrator's default privileges grant EXECUTE to the runtime role, so it
-- is revoked from that role explicitly as well as from PUBLIC.
REVOKE ALL ON FUNCTION app.operator_reset_two_step(text, text) FROM PUBLIC, zampayroll_app;

-- Down Migration
DROP FUNCTION app.operator_reset_two_step(text, text);
