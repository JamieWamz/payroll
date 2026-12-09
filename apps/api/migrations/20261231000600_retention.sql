-- Up Migration
-- ADR 0031 (P5, P16): retention for data kept only for convenience or
-- troubleshooting. app.apply_retention() is the second sanctioned runtime
-- delete after the import undo (ADR 0015). It removes nothing that explains
-- payroll: audit events, payroll records, documents, leave and invitations
-- are untouched until the lawyer and accountant set their periods.
--
--   notifications              deleted 12 months after creation
--   email_outbox (sent/failed) address and params cleared after 30 days,
--                              row deleted after 90 days
--   sessions                   deleted 30 days after revocation or expiry
--   password_reset_requests    deleted 30 days after use or expiry
--   mfa_recovery_codes (used)  deleted 30 days after use
--
-- It returns counts only. The API runs it daily.
-- Grants: SECURITY DEFINER, revoked from PUBLIC, executable by the runtime
-- role (it takes no arguments and touches only the rows above).
-- payslip_delivery_status is redefined so a cleared outbox row reads
-- "cleared" instead of "pending"; its grants are unchanged.

CREATE FUNCTION app.apply_retention()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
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

CREATE OR REPLACE FUNCTION app.payslip_delivery_status(requested_run uuid)
RETURNS TABLE (
  employee_id uuid,
  has_login boolean,
  email_status text,
  attempts smallint,
  last_error_code text,
  sent_at timestamptz,
  resent_count smallint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT delivery.employee_id,
         delivery.membership_id IS NOT NULL,
         CASE
           WHEN delivery.membership_id IS NULL THEN 'no-login'
           WHEN delivery.outbox_id IS NULL THEN 'no-email'
           -- ADR 0031: sent email is deleted after 90 days.
           WHEN outbox.id IS NULL THEN 'cleared'
           ELSE outbox.status
         END,
         COALESCE(outbox.attempts, 0::smallint),
         outbox.last_error_code::text,
         outbox.sent_at,
         delivery.resent_count
  FROM app.payslip_deliveries AS delivery
  LEFT JOIN app.email_outbox AS outbox
    ON outbox.id = delivery.outbox_id AND outbox.company_id = delivery.company_id
  WHERE app.current_company_id() IS NOT NULL
    AND app.has_permission('payroll.view')
    AND delivery.company_id = app.current_company_id()
    AND delivery.payroll_run_id = requested_run
$function$;


-- Down Migration
CREATE OR REPLACE FUNCTION app.payslip_delivery_status(requested_run uuid)
RETURNS TABLE (
  employee_id uuid,
  has_login boolean,
  email_status text,
  attempts smallint,
  last_error_code text,
  sent_at timestamptz,
  resent_count smallint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT delivery.employee_id,
         delivery.membership_id IS NOT NULL,
         CASE
           WHEN delivery.membership_id IS NULL THEN 'no-login'
           WHEN delivery.outbox_id IS NULL THEN 'no-email'
           ELSE COALESCE(outbox.status, 'pending')
         END,
         COALESCE(outbox.attempts, 0::smallint),
         outbox.last_error_code::text,
         outbox.sent_at,
         delivery.resent_count
  FROM app.payslip_deliveries AS delivery
  LEFT JOIN app.email_outbox AS outbox
    ON outbox.id = delivery.outbox_id AND outbox.company_id = delivery.company_id
  WHERE app.current_company_id() IS NOT NULL
    AND app.has_permission('payroll.view')
    AND delivery.company_id = app.current_company_id()
    AND delivery.payroll_run_id = requested_run
$function$;

DROP FUNCTION app.apply_retention();
