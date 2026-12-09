-- Up Migration
-- ADR 0028: payslip notices after finalization. For each person in a
-- finalized run who has an active login, one in-app notification and one
-- email saying the payslip is ready (no pay figures and no attachment: the
-- employee signs in to see it). People without a login get no email and are
-- listed as "no login" so HR can invite them.
--
-- payslip_deliveries records, per run and employee, the membership told and
-- the outbox message used, so the status can be read and a failed email sent
-- again. The runtime role cannot read the outbox; status and resending go
-- through the security-definer functions below, which return no addresses.
--
-- Grants: payslip_deliveries is SELECT-only for the runtime role (rows are
-- written by the functions). The three functions are revoked from PUBLIC and
-- executable by the runtime role; each checks the company context and a
-- permission (payroll.finalize to queue or resend, payroll.view to read).

CREATE TABLE app.payslip_deliveries (
  company_id uuid NOT NULL,
  payroll_run_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  membership_id uuid,
  outbox_id uuid,
  resent_count smallint NOT NULL DEFAULT 0 CHECK (resent_count BETWEEN 0 AND 10),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (company_id, payroll_run_id, employee_id),
  CONSTRAINT payslip_deliveries_run_fk FOREIGN KEY (company_id, payroll_run_id)
    REFERENCES app.payroll_runs (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payslip_deliveries_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payslip_deliveries_membership_fk FOREIGN KEY (company_id, membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payslip_deliveries_outbox_needs_member CHECK (outbox_id IS NULL OR membership_id IS NOT NULL)
);
ALTER TABLE app.payslip_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payslip_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY payslip_deliveries_migrator ON app.payslip_deliveries
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY payslip_deliveries_tenant ON app.payslip_deliveries FOR SELECT TO zampayroll_app
  USING (company_id = app.current_company_id() AND (SELECT app.has_permission('payroll.view')));
REVOKE ALL ON app.payslip_deliveries FROM PUBLIC, zampayroll_app;
GRANT SELECT ON app.payslip_deliveries TO zampayroll_app;

-- Queues notices for a finalized, unreversed run, once per employee. Set-based
-- (ADR 0021): the number of statements does not grow with the run.
CREATE FUNCTION app.queue_payslip_notices(requested_run uuid)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  company uuid := app.current_company_id();
  run_period_start date;
  company_name text;
  queued integer;
BEGIN
  IF company IS NULL OR NOT app.has_permission('payroll.finalize') THEN
    RAISE EXCEPTION 'payroll.finalize is required' USING ERRCODE = '42501';
  END IF;
  SELECT period.starts_on INTO run_period_start
  FROM app.payroll_runs AS run
  JOIN app.payroll_periods AS period
    ON period.company_id = run.company_id AND period.id = run.payroll_period_id
  WHERE run.company_id = company AND run.id = requested_run
    AND run.status = 'finalized' AND run.reversed_at IS NULL AND run.cancelled_at IS NULL;
  IF run_period_start IS NULL THEN
    RAISE EXCEPTION 'only finalized payroll sends payslip notices' USING ERRCODE = '55000';
  END IF;
  SELECT name INTO company_name FROM app.companies WHERE id = company;

  -- One statement: targets are read once (a CTE with a volatile function is
  -- materialized), so each id is generated once and used everywhere.
  WITH targets AS (
    SELECT line.employee_id, member.id AS membership_id,
           lower(btrim(account.email)) AS address,
           CASE WHEN account.email IS NULL THEN NULL ELSE gen_random_uuid() END AS outbox_id
    FROM app.payroll_run_employees AS line
    LEFT JOIN LATERAL (
      SELECT membership.id, membership.user_account_id
      FROM app.company_memberships AS membership
      WHERE membership.company_id = line.company_id
        AND membership.employee_id = line.employee_id
        AND membership.status = 'active'
      ORDER BY membership.id LIMIT 1
    ) AS member ON true
    LEFT JOIN app.user_accounts AS account
      ON account.id = member.user_account_id AND account.status = 'active'
    WHERE line.company_id = company AND line.payroll_run_id = requested_run
      AND NOT EXISTS (
        SELECT 1 FROM app.payslip_deliveries AS done
        WHERE done.company_id = company AND done.payroll_run_id = requested_run
          AND done.employee_id = line.employee_id
      )
  ), mail AS (
    INSERT INTO app.email_outbox (id, company_id, to_address, template, params)
    SELECT target.outbox_id, company, target.address, 'payslip-ready',
           jsonb_build_object('companyName', company_name,
                              'period', to_char(run_period_start, 'FMMonth YYYY'))
    FROM targets AS target
    WHERE target.outbox_id IS NOT NULL
    RETURNING 1
  ), notes AS (
    INSERT INTO app.notifications (id, company_id, recipient_membership_id, kind, params)
    SELECT gen_random_uuid(), company, target.membership_id, 'payslip.ready',
           jsonb_build_object('runId', requested_run::text,
                              'periodStartsOn', run_period_start::text)
    FROM targets AS target
    WHERE target.membership_id IS NOT NULL
    RETURNING 1
  )
  INSERT INTO app.payslip_deliveries (company_id, payroll_run_id, employee_id, membership_id, outbox_id)
  SELECT company, requested_run, target.employee_id, target.membership_id, target.outbox_id
  FROM targets AS target;
  GET DIAGNOSTICS queued = ROW_COUNT;
  RETURN queued;
END
$function$;
REVOKE ALL ON FUNCTION app.queue_payslip_notices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.queue_payslip_notices(uuid) TO zampayroll_app;

-- Per employee: whether they have a login and how the email went. No
-- addresses, only status, attempts and the error category.
CREATE FUNCTION app.payslip_delivery_status(requested_run uuid)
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
REVOKE ALL ON FUNCTION app.payslip_delivery_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payslip_delivery_status(uuid) TO zampayroll_app;

-- Sends the email again for people whose email failed, or who had no login
-- at finalization and have one now. Returns how many were queued.
CREATE FUNCTION app.resend_payslip_notices(requested_run uuid)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  company uuid := app.current_company_id();
  run_period_start date;
  company_name text;
  queued integer;
BEGIN
  IF company IS NULL OR NOT app.has_permission('payroll.finalize') THEN
    RAISE EXCEPTION 'payroll.finalize is required' USING ERRCODE = '42501';
  END IF;
  SELECT period.starts_on INTO run_period_start
  FROM app.payroll_runs AS run
  JOIN app.payroll_periods AS period
    ON period.company_id = run.company_id AND period.id = run.payroll_period_id
  WHERE run.company_id = company AND run.id = requested_run
    AND run.status = 'finalized' AND run.reversed_at IS NULL;
  IF run_period_start IS NULL THEN
    RAISE EXCEPTION 'only finalized payroll sends payslip notices' USING ERRCODE = '55000';
  END IF;
  SELECT name INTO company_name FROM app.companies WHERE id = company;

  WITH targets AS (
    SELECT delivery.employee_id, member.id AS membership_id,
           lower(btrim(account.email)) AS address, gen_random_uuid() AS outbox_id,
           delivery.membership_id IS NOT NULL AS had_member
    FROM app.payslip_deliveries AS delivery
    LEFT JOIN app.email_outbox AS outbox
      ON outbox.id = delivery.outbox_id AND outbox.company_id = delivery.company_id
    JOIN LATERAL (
      SELECT membership.id, membership.user_account_id
      FROM app.company_memberships AS membership
      WHERE membership.company_id = delivery.company_id
        AND membership.employee_id = delivery.employee_id
        AND membership.status = 'active'
      ORDER BY membership.id LIMIT 1
    ) AS member ON true
    JOIN app.user_accounts AS account
      ON account.id = member.user_account_id AND account.status = 'active'
    WHERE delivery.company_id = company AND delivery.payroll_run_id = requested_run
      AND delivery.resent_count < 10
      AND (delivery.outbox_id IS NULL OR outbox.status = 'failed')
  ), mail AS (
    INSERT INTO app.email_outbox (id, company_id, to_address, template, params)
    SELECT target.outbox_id, company, target.address, 'payslip-ready',
           jsonb_build_object('companyName', company_name,
                              'period', to_char(run_period_start, 'FMMonth YYYY'))
    FROM targets AS target
    RETURNING 1
  ), notes AS (
    INSERT INTO app.notifications (id, company_id, recipient_membership_id, kind, params)
    SELECT gen_random_uuid(), company, target.membership_id, 'payslip.ready',
           jsonb_build_object('runId', requested_run::text,
                              'periodStartsOn', run_period_start::text)
    FROM targets AS target
    WHERE NOT target.had_member
    RETURNING 1
  )
  UPDATE app.payslip_deliveries AS delivery
  SET membership_id = target.membership_id, outbox_id = target.outbox_id,
      resent_count = delivery.resent_count + 1, updated_at = statement_timestamp()
  FROM targets AS target
  WHERE delivery.company_id = company AND delivery.payroll_run_id = requested_run
    AND delivery.employee_id = target.employee_id;
  GET DIAGNOSTICS queued = ROW_COUNT;
  RETURN queued;
END
$function$;
REVOKE ALL ON FUNCTION app.resend_payslip_notices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resend_payslip_notices(uuid) TO zampayroll_app;

-- Down Migration
DROP FUNCTION app.resend_payslip_notices(uuid);
DROP FUNCTION app.payslip_delivery_status(uuid);
DROP FUNCTION app.queue_payslip_notices(uuid);
DROP TABLE app.payslip_deliveries;
