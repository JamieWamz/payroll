-- Up Migration
-- ADR 0035: the background worker reports on the email outbox, and retention
-- previews what it would remove before anything is removed.
--
-- app.email_outbox_status() returns counts and ages only (no addresses, no
-- templates, no company ids) so the worker and the host health check can
-- alarm on stuck or failing email.
--
-- app.preview_retention() returns the counts app.apply_retention() would act
-- on, with the same conditions, and changes nothing. Retention now runs as a
-- dry run unless RETENTION_MODE=apply is set deliberately (ADR 0031
-- amendment).
--
-- Grants: both functions are SECURITY DEFINER, STABLE, revoked from PUBLIC
-- and executable only by zampayroll_app. No table grants change.

CREATE FUNCTION app.email_outbox_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT jsonb_build_object(
    'pending', count(*) FILTER (WHERE status = 'pending'),
    'sending', count(*) FILTER (WHERE status = 'sending'),
    'failedLast24Hours', count(*) FILTER (
      WHERE status = 'failed'
        AND updated_at > statement_timestamp() - interval '24 hours'),
    'leaseExpired', count(*) FILTER (
      WHERE status = 'sending' AND next_attempt_at < statement_timestamp()),
    'oldestWaitingSeconds', COALESCE(floor(extract(epoch FROM
      statement_timestamp() - min(created_at) FILTER (
        WHERE status IN ('pending', 'sending'))))::bigint, 0))
  FROM app.email_outbox
$function$;
REVOKE ALL ON FUNCTION app.email_outbox_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.email_outbox_status() TO zampayroll_app;

CREATE FUNCTION app.preview_retention()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT jsonb_build_object(
    'notifications', (SELECT count(*) FROM app.notifications
      WHERE created_at < statement_timestamp() - interval '12 months'),
    'outboxCleared', (SELECT count(*) FROM app.email_outbox
      WHERE status IN ('sent', 'failed')
        AND updated_at < statement_timestamp() - interval '30 days'
        AND to_address <> 'cleared@invalid'),
    'outboxDeleted', (SELECT count(*) FROM app.email_outbox
      WHERE status IN ('sent', 'failed')
        AND created_at < statement_timestamp() - interval '90 days'),
    'sessions', (SELECT count(*) FROM app.sessions
      WHERE COALESCE(revoked_at, least(idle_expires_at, absolute_expires_at))
        < statement_timestamp() - interval '30 days'),
    'passwordResets', (SELECT count(*) FROM app.password_reset_requests
      WHERE COALESCE(used_at, expires_at) < statement_timestamp() - interval '30 days'),
    'recoveryCodes', (SELECT count(*) FROM app.mfa_recovery_codes
      WHERE used_at < statement_timestamp() - interval '30 days'),
    'rememberedDevices', (SELECT count(*) FROM app.mfa_remembered_devices
      WHERE COALESCE(revoked_at, expires_at)
        < statement_timestamp() - interval '30 days'))
$function$;
REVOKE ALL ON FUNCTION app.preview_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.preview_retention() TO zampayroll_app;

-- Down Migration

DROP FUNCTION app.preview_retention();
DROP FUNCTION app.email_outbox_status();
