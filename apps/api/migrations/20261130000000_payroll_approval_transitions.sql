-- Up Migration
-- 20261007000000_payroll_approval_workflow added the 'approved' status but
-- left this trigger allowing only calculated -> finalized, so every approval
-- was rejected ("payroll run status transition is invalid"). Allow
-- calculated -> approved -> finalized, require approval before finalization,
-- and check the approver is an active member.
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
      RAISE EXCEPTION 'finalized payroll run is immutable'
        USING ERRCODE = '23514',
              CONSTRAINT = 'payroll_runs_finalized_immutable';
    END IF;
    IF (
      OLD.status = 'draft'
      AND NEW.status NOT IN ('draft', 'calculated')
    ) OR (
      OLD.status = 'calculated'
      AND NEW.status NOT IN ('draft', 'calculated', 'finalized')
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

    IF NEW.status IN ('calculated', 'finalized') THEN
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
