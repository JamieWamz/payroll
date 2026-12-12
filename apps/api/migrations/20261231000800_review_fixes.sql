-- Up Migration
-- Fixes from the independent review of run 3 (docs/overnight-log.md).
--
-- 1. ADR 0025: the lifecycle trigger now enforces who may reverse a run:
--    the transaction must hold payroll.reverse, record itself as the
--    reverser, and not be the member who finalized the run.
-- 2. Reversed runs leave employee self-access at the database too
--    (payroll_run_is_finalized, payroll_line_is_current_employee_finalized),
--    not only in the routes.
-- 3. ADR 0032: memberships past their access end no longer receive leave
--    notices or member emails.
--
-- Every function is redefined unchanged apart from the lines marked; their
-- grants are unchanged (CREATE OR REPLACE keeps them).

CREATE OR REPLACE FUNCTION app.enforce_payroll_run_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  configuration_effective_from date;
  configuration_effective_to date;
  configuration_status varchar(16);
  period_starts_on date;
  period_ends_on date;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      NEW.company_id::text || ':' || NEW.id::text || ':payroll-run',
      0
    )
  );

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'payroll run must be created as a draft'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_create_draft';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM app.company_memberships AS membership
      WHERE membership.company_id = NEW.company_id
        AND membership.id = NEW.created_by_membership_id
        AND membership.status = 'active'
    ) THEN
      RAISE EXCEPTION 'payroll action requires an active company membership'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_active_actor';
    END IF;

    SELECT payroll_period.starts_on, payroll_period.ends_on
    INTO period_starts_on, period_ends_on
    FROM app.payroll_periods AS payroll_period
    WHERE payroll_period.company_id = NEW.company_id
      AND payroll_period.id = NEW.payroll_period_id;

    SELECT
      configuration.status,
      configuration.effective_from,
      configuration.effective_to
    INTO
      configuration_status,
      configuration_effective_from,
      configuration_effective_to
    FROM app.statutory_configurations AS configuration
    WHERE configuration.company_id = NEW.company_id
      AND configuration.id = NEW.statutory_configuration_id;

    IF configuration_status IS NOT NULL AND (
      configuration_status <> 'verified'
      OR configuration_effective_from > period_starts_on
      OR COALESCE(configuration_effective_to, DATE 'infinity') < period_ends_on
    ) THEN
      RAISE EXCEPTION 'verified statutory configuration must cover payroll period'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_verified_configuration';
    END IF;
  ELSE
    IF NEW.id <> OLD.id
      OR NEW.company_id <> OLD.company_id
      OR NEW.payroll_period_id <> OLD.payroll_period_id
      OR NEW.statutory_configuration_id <> OLD.statutory_configuration_id
      OR NEW.created_by_membership_id <> OLD.created_by_membership_id
      OR NEW.created_at <> OLD.created_at
    THEN
      RAISE EXCEPTION 'payroll run identity and pinned inputs are immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_pinned_inputs_immutable';
    END IF;

    IF OLD.status = 'finalized' THEN
      -- ADR 0025: the only change a finalized run accepts is its reversal,
      -- once, by an active member, with a reason. Every other column, the
      -- snapshots and the component lines stay exactly as finalized.
      IF OLD.reversed_at IS NULL
        AND NEW.reversed_at IS NOT NULL
        AND NEW.row_version = OLD.row_version + 1
        AND (to_jsonb(NEW) - ARRAY['reversed_at', 'reversed_by_membership_id', 'reversal_reason', 'row_version', 'updated_at']) = (to_jsonb(OLD) - ARRAY['reversed_at', 'reversed_by_membership_id', 'reversal_reason', 'row_version', 'updated_at'])
        AND EXISTS (
          SELECT 1
          FROM app.company_memberships AS membership
          WHERE membership.company_id = NEW.company_id
            AND membership.id = NEW.reversed_by_membership_id
            AND membership.status = 'active'
        )
        -- 20261231000800: only someone holding payroll.reverse, recorded as
        -- themselves, and never the person who finalized the run.
        AND app.has_permission('payroll.reverse')
        AND NEW.reversed_by_membership_id = app.current_membership_id()
        AND NEW.reversed_by_membership_id IS DISTINCT FROM OLD.finalized_by_membership_id
      THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'finalized payroll run is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_finalized_immutable';
    END IF;
    -- Approval sits between calculation and finalization. An approved run
    -- can only be finalized (or keep its status, e.g. when cancelled).
    IF (
      OLD.status = 'draft'
      AND NEW.status NOT IN ('draft', 'calculated')
    ) OR (
      OLD.status = 'calculated'
      AND NEW.status NOT IN ('draft', 'calculated', 'approved')
    ) OR (
      OLD.status = 'approved'
      AND NEW.status NOT IN ('approved', 'finalized')
    )
    THEN
      RAISE EXCEPTION 'payroll run status transition is invalid'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_status_transition';
    END IF;

    IF NEW.status = 'draft' AND EXISTS (
      SELECT 1
      FROM app.payroll_run_employees AS run_employee
      WHERE run_employee.company_id = NEW.company_id
        AND run_employee.payroll_run_id = NEW.id
        AND run_employee.status <> 'selected'
    ) THEN
      RAISE EXCEPTION 'draft payroll run cannot retain calculated employees'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_draft_employee_state';
    END IF;

    IF NEW.status IN ('calculated', 'approved', 'finalized') THEN
      IF NOT EXISTS (
        SELECT 1
        FROM app.payroll_run_employees AS run_employee
        WHERE run_employee.company_id = NEW.company_id
          AND run_employee.payroll_run_id = NEW.id
      ) OR EXISTS (
        SELECT 1
        FROM app.payroll_run_employees AS run_employee
        WHERE run_employee.company_id = NEW.company_id
          AND run_employee.payroll_run_id = NEW.id
          AND run_employee.status <> 'calculated'
      ) THEN
        RAISE EXCEPTION 'every selected employee must be calculated'
          USING ERRCODE = '23514',
                CONSTRAINT = 'payroll_runs_calculation_complete';
      END IF;
      IF NOT EXISTS (
        SELECT 1
        FROM app.company_memberships AS membership
        WHERE membership.company_id = NEW.company_id
          AND membership.id = NEW.calculated_by_membership_id
          AND membership.status = 'active'
      ) THEN
        RAISE EXCEPTION 'payroll action requires an active company membership'
          USING ERRCODE = '23514',
                CONSTRAINT = 'payroll_runs_active_actor';
      END IF;
    END IF;

    IF NEW.status = 'approved' AND OLD.status <> 'approved' THEN
      IF NOT EXISTS (
        SELECT 1
        FROM app.company_memberships AS membership
        WHERE membership.company_id = NEW.company_id
          AND membership.id = NEW.approved_by_membership_id
          AND membership.status = 'active'
      ) THEN
        RAISE EXCEPTION 'payroll action requires an active company membership'
          USING ERRCODE = '23514',
                CONSTRAINT = 'payroll_runs_active_actor';
      END IF;
    END IF;

    IF NEW.status = 'finalized' THEN
      IF NOT EXISTS (
        SELECT 1
        FROM app.company_memberships AS membership
        WHERE membership.company_id = NEW.company_id
          AND membership.id = NEW.finalized_by_membership_id
          AND membership.status = 'active'
      ) THEN
        RAISE EXCEPTION 'payroll action requires an active company membership'
          USING ERRCODE = '23514',
                CONSTRAINT = 'payroll_runs_active_actor';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION app.payroll_run_is_finalized(requested_company uuid, requested_run uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT requested_company = app.current_company_id()
    AND EXISTS (
      SELECT 1 FROM app.payroll_runs AS run
      WHERE run.company_id = requested_company
        AND run.id = requested_run
        AND run.status = 'finalized'
        AND run.reversed_at IS NULL
    )
$function$;

CREATE OR REPLACE FUNCTION app.payroll_line_is_current_employee_finalized(requested_company uuid, requested_line uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT requested_company = app.current_company_id()
    AND app.current_employee_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM app.payroll_run_employees AS line
      JOIN app.payroll_runs AS run
        ON run.company_id = line.company_id AND run.id = line.payroll_run_id
      WHERE line.company_id = requested_company
        AND line.id = requested_line
        AND line.employee_id = app.current_employee_id()
        AND run.status = 'finalized'
        AND run.reversed_at IS NULL
    )
$function$;

CREATE OR REPLACE FUNCTION app.leave_approvers(requested_employee uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT DISTINCT membership.id
  FROM app.company_memberships AS membership
  JOIN app.membership_roles AS assignment
    ON assignment.company_id = membership.company_id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  JOIN app.roles AS role
    ON role.company_id = assignment.company_id AND role.id = assignment.role_id AND role.status = 'active'
  WHERE app.current_company_id() IS NOT NULL
    AND (app.has_permission('self.leave.request') OR app.has_permission('leave.approve'))
    AND membership.company_id = app.current_company_id()
    AND membership.status = 'active'
    AND (membership.access_expires_at IS NULL OR membership.access_expires_at > statement_timestamp())
    AND membership.id IS DISTINCT FROM app.current_membership_id()
    AND membership.employee_id IS DISTINCT FROM requested_employee
    AND EXISTS (
      SELECT 1 FROM app.standard_role_permissions AS p
      WHERE p.role_code = role.code AND p.permission_key = 'leave.approve')
$function$;

CREATE OR REPLACE FUNCTION app.enqueue_member_email(new_id uuid, recipient_membership uuid, requested_template text, requested_params jsonb)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  company uuid := app.current_company_id();
  address text;
BEGIN
  IF company IS NULL OR app.current_membership_id() IS NULL THEN
    RAISE EXCEPTION 'No company context' USING ERRCODE = '42501';
  END IF;
  IF requested_template NOT IN (
    'profile-change-requested', 'profile-change-decided', 'profile-bank-change-alert',
    'leave-requested', 'leave-decided', 'payslip-ready'
  ) THEN
    RAISE EXCEPTION 'Template not allowed here' USING ERRCODE = '42501';
  END IF;
  SELECT account.email INTO address
  FROM app.company_memberships AS membership
  JOIN app.user_accounts AS account ON account.id = membership.user_account_id AND account.status = 'active'
  WHERE membership.company_id = company AND membership.id = recipient_membership
    AND membership.status = 'active'
    AND (membership.access_expires_at IS NULL OR membership.access_expires_at > statement_timestamp());
  IF address IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.email_outbox (id, company_id, to_address, template, params)
  VALUES (new_id, company, lower(btrim(address)), requested_template, requested_params);
  RETURN true;
END
$function$;

-- Down Migration
CREATE OR REPLACE FUNCTION app.enforce_payroll_run_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  configuration_effective_from date;
  configuration_effective_to date;
  configuration_status varchar(16);
  period_starts_on date;
  period_ends_on date;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      NEW.company_id::text || ':' || NEW.id::text || ':payroll-run',
      0
    )
  );

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'payroll run must be created as a draft'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_create_draft';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM app.company_memberships AS membership
      WHERE membership.company_id = NEW.company_id
        AND membership.id = NEW.created_by_membership_id
        AND membership.status = 'active'
    ) THEN
      RAISE EXCEPTION 'payroll action requires an active company membership'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_active_actor';
    END IF;

    SELECT payroll_period.starts_on, payroll_period.ends_on
    INTO period_starts_on, period_ends_on
    FROM app.payroll_periods AS payroll_period
    WHERE payroll_period.company_id = NEW.company_id
      AND payroll_period.id = NEW.payroll_period_id;

    SELECT
      configuration.status,
      configuration.effective_from,
      configuration.effective_to
    INTO
      configuration_status,
      configuration_effective_from,
      configuration_effective_to
    FROM app.statutory_configurations AS configuration
    WHERE configuration.company_id = NEW.company_id
      AND configuration.id = NEW.statutory_configuration_id;

    IF configuration_status IS NOT NULL AND (
      configuration_status <> 'verified'
      OR configuration_effective_from > period_starts_on
      OR COALESCE(configuration_effective_to, DATE 'infinity') < period_ends_on
    ) THEN
      RAISE EXCEPTION 'verified statutory configuration must cover payroll period'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_verified_configuration';
    END IF;
  ELSE
    IF NEW.id <> OLD.id
      OR NEW.company_id <> OLD.company_id
      OR NEW.payroll_period_id <> OLD.payroll_period_id
      OR NEW.statutory_configuration_id <> OLD.statutory_configuration_id
      OR NEW.created_by_membership_id <> OLD.created_by_membership_id
      OR NEW.created_at <> OLD.created_at
    THEN
      RAISE EXCEPTION 'payroll run identity and pinned inputs are immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_pinned_inputs_immutable';
    END IF;

    IF OLD.status = 'finalized' THEN
      -- ADR 0025: the only change a finalized run accepts is its reversal,
      -- once, by an active member, with a reason. Every other column, the
      -- snapshots and the component lines stay exactly as finalized.
      IF OLD.reversed_at IS NULL
        AND NEW.reversed_at IS NOT NULL
        AND NEW.row_version = OLD.row_version + 1
        AND (to_jsonb(NEW) - ARRAY['reversed_at', 'reversed_by_membership_id', 'reversal_reason', 'row_version', 'updated_at']) = (to_jsonb(OLD) - ARRAY['reversed_at', 'reversed_by_membership_id', 'reversal_reason', 'row_version', 'updated_at'])
        AND EXISTS (
          SELECT 1
          FROM app.company_memberships AS membership
          WHERE membership.company_id = NEW.company_id
            AND membership.id = NEW.reversed_by_membership_id
            AND membership.status = 'active'
        )
      THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'finalized payroll run is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_finalized_immutable';
    END IF;
    -- Approval sits between calculation and finalization. An approved run
    -- can only be finalized (or keep its status, e.g. when cancelled).
    IF (
      OLD.status = 'draft'
      AND NEW.status NOT IN ('draft', 'calculated')
    ) OR (
      OLD.status = 'calculated'
      AND NEW.status NOT IN ('draft', 'calculated', 'approved')
    ) OR (
      OLD.status = 'approved'
      AND NEW.status NOT IN ('approved', 'finalized')
    )
    THEN
      RAISE EXCEPTION 'payroll run status transition is invalid'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_status_transition';
    END IF;

    IF NEW.status = 'draft' AND EXISTS (
      SELECT 1
      FROM app.payroll_run_employees AS run_employee
      WHERE run_employee.company_id = NEW.company_id
        AND run_employee.payroll_run_id = NEW.id
        AND run_employee.status <> 'selected'
    ) THEN
      RAISE EXCEPTION 'draft payroll run cannot retain calculated employees'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_draft_employee_state';
    END IF;

    IF NEW.status IN ('calculated', 'approved', 'finalized') THEN
      IF NOT EXISTS (
        SELECT 1
        FROM app.payroll_run_employees AS run_employee
        WHERE run_employee.company_id = NEW.company_id
          AND run_employee.payroll_run_id = NEW.id
      ) OR EXISTS (
        SELECT 1
        FROM app.payroll_run_employees AS run_employee
        WHERE run_employee.company_id = NEW.company_id
          AND run_employee.payroll_run_id = NEW.id
          AND run_employee.status <> 'calculated'
      ) THEN
        RAISE EXCEPTION 'every selected employee must be calculated'
          USING ERRCODE = '23514',
                CONSTRAINT = 'payroll_runs_calculation_complete';
      END IF;
      IF NOT EXISTS (
        SELECT 1
        FROM app.company_memberships AS membership
        WHERE membership.company_id = NEW.company_id
          AND membership.id = NEW.calculated_by_membership_id
          AND membership.status = 'active'
      ) THEN
        RAISE EXCEPTION 'payroll action requires an active company membership'
          USING ERRCODE = '23514',
                CONSTRAINT = 'payroll_runs_active_actor';
      END IF;
    END IF;

    IF NEW.status = 'approved' AND OLD.status <> 'approved' THEN
      IF NOT EXISTS (
        SELECT 1
        FROM app.company_memberships AS membership
        WHERE membership.company_id = NEW.company_id
          AND membership.id = NEW.approved_by_membership_id
          AND membership.status = 'active'
      ) THEN
        RAISE EXCEPTION 'payroll action requires an active company membership'
          USING ERRCODE = '23514',
                CONSTRAINT = 'payroll_runs_active_actor';
      END IF;
    END IF;

    IF NEW.status = 'finalized' THEN
      IF NOT EXISTS (
        SELECT 1
        FROM app.company_memberships AS membership
        WHERE membership.company_id = NEW.company_id
          AND membership.id = NEW.finalized_by_membership_id
          AND membership.status = 'active'
      ) THEN
        RAISE EXCEPTION 'payroll action requires an active company membership'
          USING ERRCODE = '23514',
                CONSTRAINT = 'payroll_runs_active_actor';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION app.payroll_run_is_finalized(requested_company uuid, requested_run uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT requested_company = app.current_company_id()
    AND EXISTS (
      SELECT 1 FROM app.payroll_runs AS run
      WHERE run.company_id = requested_company
        AND run.id = requested_run
        AND run.status = 'finalized'
    )
$function$;

CREATE OR REPLACE FUNCTION app.payroll_line_is_current_employee_finalized(requested_company uuid, requested_line uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT requested_company = app.current_company_id()
    AND app.current_employee_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM app.payroll_run_employees AS line
      JOIN app.payroll_runs AS run
        ON run.company_id = line.company_id AND run.id = line.payroll_run_id
      WHERE line.company_id = requested_company
        AND line.id = requested_line
        AND line.employee_id = app.current_employee_id()
        AND run.status = 'finalized'
    )
$function$;

CREATE OR REPLACE FUNCTION app.leave_approvers(requested_employee uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT DISTINCT membership.id
  FROM app.company_memberships AS membership
  JOIN app.membership_roles AS assignment
    ON assignment.company_id = membership.company_id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  JOIN app.roles AS role
    ON role.company_id = assignment.company_id AND role.id = assignment.role_id AND role.status = 'active'
  WHERE app.current_company_id() IS NOT NULL
    AND (app.has_permission('self.leave.request') OR app.has_permission('leave.approve'))
    AND membership.company_id = app.current_company_id()
    AND membership.status = 'active'
    AND membership.id IS DISTINCT FROM app.current_membership_id()
    AND membership.employee_id IS DISTINCT FROM requested_employee
    AND EXISTS (
      SELECT 1 FROM app.standard_role_permissions AS p
      WHERE p.role_code = role.code AND p.permission_key = 'leave.approve')
$function$;

CREATE OR REPLACE FUNCTION app.enqueue_member_email(new_id uuid, recipient_membership uuid, requested_template text, requested_params jsonb)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  company uuid := app.current_company_id();
  address text;
BEGIN
  IF company IS NULL OR app.current_membership_id() IS NULL THEN
    RAISE EXCEPTION 'No company context' USING ERRCODE = '42501';
  END IF;
  IF requested_template NOT IN (
    'profile-change-requested', 'profile-change-decided', 'profile-bank-change-alert',
    'leave-requested', 'leave-decided', 'payslip-ready'
  ) THEN
    RAISE EXCEPTION 'Template not allowed here' USING ERRCODE = '42501';
  END IF;
  SELECT account.email INTO address
  FROM app.company_memberships AS membership
  JOIN app.user_accounts AS account ON account.id = membership.user_account_id AND account.status = 'active'
  WHERE membership.company_id = company AND membership.id = recipient_membership
    AND membership.status = 'active';
  IF address IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.email_outbox (id, company_id, to_address, template, params)
  VALUES (new_id, company, lower(btrim(address)), requested_template, requested_params);
  RETURN true;
END
$function$;
