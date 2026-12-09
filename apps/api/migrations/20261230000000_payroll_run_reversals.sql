-- Up Migration
-- ADR 0025: reversal of finalized payroll. A finalized run is never edited
-- or deleted. A reversal is a separately authorized, audited step that
-- records who reversed it, when and why on the run itself; the run, its
-- employee snapshots and its component lines stay exactly as finalized.
--
-- * payroll_runs gains reversed_at, reversed_by_membership_id and
--   reversal_reason, all set together, only on a finalized run.
-- * enforce_payroll_run_lifecycle (last defined in 20261130000000) is
--   redefined unchanged except that a finalized run accepts exactly that one
--   change, once.
-- * A reversed run no longer holds its period: a corrected run can be made.
-- * One-off pay inputs unfreeze for a period whose finalized run is reversed.
-- * New permission payroll.reverse for Owners and Administrators only, so the
--   person who finalized (a Payroll Manager) cannot also reverse.
--
-- Grants: no new tables or functions; the replaced functions keep their
-- existing grants (trigger functions, never granted to PUBLIC).

ALTER TABLE app.payroll_runs
  ADD COLUMN reversed_at timestamptz,
  ADD COLUMN reversed_by_membership_id uuid,
  ADD COLUMN reversal_reason varchar(500),
  ADD CONSTRAINT payroll_runs_reverser_fk FOREIGN KEY (company_id, reversed_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT payroll_runs_reversal_check CHECK (
    (reversed_at IS NULL AND reversed_by_membership_id IS NULL AND reversal_reason IS NULL)
    OR (
      reversed_at IS NOT NULL AND reversed_by_membership_id IS NOT NULL
      AND status = 'finalized' AND finalized_at IS NOT NULL AND reversed_at >= finalized_at
      AND char_length(btrim(reversal_reason)) >= 10
    )
  );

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

DROP INDEX app.payroll_runs_company_period_active_unique;
CREATE UNIQUE INDEX payroll_runs_company_period_active_unique
  ON app.payroll_runs (company_id, payroll_period_id)
  WHERE cancelled_at IS NULL AND reversed_at IS NULL;

CREATE OR REPLACE FUNCTION app.guard_payroll_pay_input()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id
    OR NEW.payroll_period_id <> OLD.payroll_period_id
    OR NEW.employee_id <> OLD.employee_id OR NEW.code <> OLD.code
    OR NEW.kind <> OLD.kind OR NEW.amount_minor_units <> OLD.amount_minor_units
    OR NEW.description <> OLD.description
    OR NEW.created_by_membership_id <> OLD.created_by_membership_id
    OR NEW.created_at <> OLD.created_at
    OR OLD.removed_at IS NOT NULL
    OR NEW.version <> OLD.version + 1
  ) THEN
    RAISE EXCEPTION 'a pay input can only be removed, once' USING ERRCODE = '23514';
  END IF;
  -- Serialised with finalization by the company payroll lock the API takes;
  -- this check is the backstop.
  IF EXISTS (
    SELECT 1 FROM app.payroll_runs AS run
    WHERE run.company_id = NEW.company_id
      AND run.payroll_period_id = NEW.payroll_period_id
      AND run.cancelled_at IS NULL
      AND run.status = 'finalized'
      AND run.reversed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'payroll for this period is finalized' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$function$;

INSERT INTO app.permission_catalogue (key, description) VALUES
  ('payroll.reverse', 'Reverse finalized payroll that was not filed');
INSERT INTO app.standard_role_permissions (role_code, permission_key) VALUES
  ('owner', 'payroll.reverse'),
  ('administrator', 'payroll.reverse');

-- Down Migration
DO $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.payroll_runs WHERE reversed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'reversed payroll exists; it cannot be undone by a down migration';
  END IF;
END
$function$;
DELETE FROM app.standard_role_permissions WHERE permission_key = 'payroll.reverse';
DELETE FROM app.permission_catalogue WHERE key = 'payroll.reverse';
CREATE OR REPLACE FUNCTION app.guard_payroll_pay_input()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id
    OR NEW.payroll_period_id <> OLD.payroll_period_id
    OR NEW.employee_id <> OLD.employee_id OR NEW.code <> OLD.code
    OR NEW.kind <> OLD.kind OR NEW.amount_minor_units <> OLD.amount_minor_units
    OR NEW.description <> OLD.description
    OR NEW.created_by_membership_id <> OLD.created_by_membership_id
    OR NEW.created_at <> OLD.created_at
    OR OLD.removed_at IS NOT NULL
    OR NEW.version <> OLD.version + 1
  ) THEN
    RAISE EXCEPTION 'a pay input can only be removed, once' USING ERRCODE = '23514';
  END IF;
  -- Serialised with finalization by the company payroll lock the API takes;
  -- this check is the backstop.
  IF EXISTS (
    SELECT 1 FROM app.payroll_runs AS run
    WHERE run.company_id = NEW.company_id
      AND run.payroll_period_id = NEW.payroll_period_id
      AND run.cancelled_at IS NULL
      AND run.status = 'finalized'
  ) THEN
    RAISE EXCEPTION 'payroll for this period is finalized' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$function$;
DROP INDEX app.payroll_runs_company_period_active_unique;
CREATE UNIQUE INDEX payroll_runs_company_period_active_unique
  ON app.payroll_runs (company_id, payroll_period_id) WHERE cancelled_at IS NULL;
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
ALTER TABLE app.payroll_runs
  DROP CONSTRAINT payroll_runs_reversal_check,
  DROP CONSTRAINT payroll_runs_reverser_fk,
  DROP COLUMN reversal_reason,
  DROP COLUMN reversed_by_membership_id,
  DROP COLUMN reversed_at;
