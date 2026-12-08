-- Up Migration
-- Payroll runs of up to 5,000 employees write about 30,000 component lines
-- per calculation, and a recalculation fires the component row triggers
-- three times per line (zeroing, upsert insert, upsert update). At about
-- 0.3 ms per call those triggers were most of a calculation's database time
-- (docs/performance.md). The same rules now run once per statement over the
-- rows the statement wrote (transition tables), in the same order:
--   1. cancelled payroll evidence is immutable (guard_cancelled_payroll);
--   2. finalized payroll components are immutable;
--   3. components require a calculated employee result.
-- The failing statement is rolled back as before; the error codes, messages
-- and constraint names are unchanged.
--
-- Identity changes (id, company, run, run employee, created_at) are still
-- rejected per row by the original functions, now fired only when an
-- identity column changes (WHEN), so that case reports exactly what it did.

DROP TRIGGER payroll_components_guard_cancellation ON app.payroll_run_components;
DROP TRIGGER payroll_run_components_enforce_lifecycle ON app.payroll_run_components;

CREATE TRIGGER payroll_components_guard_cancellation
BEFORE UPDATE
ON app.payroll_run_components
FOR EACH ROW
WHEN (
  NEW.id IS DISTINCT FROM OLD.id
  OR NEW.company_id IS DISTINCT FROM OLD.company_id
  OR NEW.payroll_run_employee_id IS DISTINCT FROM OLD.payroll_run_employee_id
  OR NEW.payroll_run_id IS DISTINCT FROM OLD.payroll_run_id
  OR NEW.created_at IS DISTINCT FROM OLD.created_at
)
EXECUTE FUNCTION app.guard_cancelled_payroll();

CREATE TRIGGER payroll_run_components_enforce_lifecycle
BEFORE UPDATE
ON app.payroll_run_components
FOR EACH ROW
WHEN (
  NEW.id IS DISTINCT FROM OLD.id
  OR NEW.company_id IS DISTINCT FROM OLD.company_id
  OR NEW.payroll_run_employee_id IS DISTINCT FROM OLD.payroll_run_employee_id
  OR NEW.payroll_run_id IS DISTINCT FROM OLD.payroll_run_id
  OR NEW.created_at IS DISTINCT FROM OLD.created_at
)
EXECUTE FUNCTION app.enforce_payroll_run_component_lifecycle();

CREATE FUNCTION app.check_payroll_run_component_statement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  run_ids uuid[];
  run_employee_ids uuid[];
BEGIN
  -- First find the runs and run employees that break a rule, from the
  -- distinct ids written (normally none), and only then match them to the
  -- written rows. The planner cannot weigh a transition table against the
  -- tables' statistics, so the checks never join from it row by row.
  SELECT
    pg_catalog.array_agg(DISTINCT component.payroll_run_id),
    pg_catalog.array_agg(DISTINCT component.payroll_run_employee_id)
  INTO run_ids, run_employee_ids
  FROM written_components AS component;
  IF run_ids IS NULL THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    WITH cancelled_runs AS MATERIALIZED (
      SELECT payroll_run.company_id, payroll_run.id
      FROM pg_catalog.unnest(run_ids) AS written(id)
      JOIN app.payroll_runs AS payroll_run ON payroll_run.id = written.id
      WHERE payroll_run.cancelled_at IS NOT NULL
    )
    SELECT 1
    FROM cancelled_runs AS payroll_run
    JOIN written_components AS component
      ON component.company_id = payroll_run.company_id
      AND component.payroll_run_id = payroll_run.id
  ) THEN
    RAISE EXCEPTION 'cancelled payroll evidence is immutable'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    WITH finalized_runs AS MATERIALIZED (
      SELECT payroll_run.company_id, payroll_run.id
      FROM pg_catalog.unnest(run_ids) AS written(id)
      JOIN app.payroll_runs AS payroll_run ON payroll_run.id = written.id
      WHERE payroll_run.status = 'finalized'
    )
    SELECT 1
    FROM finalized_runs AS payroll_run
    JOIN written_components AS component
      ON component.company_id = payroll_run.company_id
      AND component.payroll_run_id = payroll_run.id
    JOIN app.payroll_run_employees AS run_employee
      ON run_employee.company_id = component.company_id
      AND run_employee.payroll_run_id = component.payroll_run_id
      AND run_employee.id = component.payroll_run_employee_id
  ) THEN
    RAISE EXCEPTION 'finalized payroll component is immutable'
      USING ERRCODE = '23514',
            CONSTRAINT = 'payroll_run_components_finalized_immutable';
  END IF;

  IF EXISTS (
    WITH uncalculated AS MATERIALIZED (
      SELECT run_employee.company_id, run_employee.payroll_run_id, run_employee.id
      FROM pg_catalog.unnest(run_employee_ids) AS written(id)
      JOIN app.payroll_run_employees AS run_employee
        ON run_employee.id = written.id
      JOIN app.payroll_runs AS payroll_run
        ON payroll_run.company_id = run_employee.company_id
        AND payroll_run.id = run_employee.payroll_run_id
      WHERE run_employee.status <> 'calculated'
    )
    SELECT 1
    FROM uncalculated AS run_employee
    JOIN written_components AS component
      ON component.company_id = run_employee.company_id
      AND component.payroll_run_id = run_employee.payroll_run_id
      AND component.payroll_run_employee_id = run_employee.id
  ) THEN
    RAISE EXCEPTION 'components require a calculated employee result'
      USING ERRCODE = '23514',
            CONSTRAINT = 'payroll_run_components_calculated_employee';
  END IF;

  RETURN NULL;
END
$function$;

REVOKE ALL ON FUNCTION app.check_payroll_run_component_statement() FROM PUBLIC;

-- A transition table needs one trigger per event.
CREATE TRIGGER payroll_run_components_check_inserted
AFTER INSERT
ON app.payroll_run_components
REFERENCING NEW TABLE AS written_components
FOR EACH STATEMENT
EXECUTE FUNCTION app.check_payroll_run_component_statement();

CREATE TRIGGER payroll_run_components_check_updated
AFTER UPDATE
ON app.payroll_run_components
REFERENCING NEW TABLE AS written_components
FOR EACH STATEMENT
EXECUTE FUNCTION app.check_payroll_run_component_statement();

-- Down Migration
DROP TRIGGER payroll_run_components_check_updated ON app.payroll_run_components;
DROP TRIGGER payroll_run_components_check_inserted ON app.payroll_run_components;
DROP FUNCTION app.check_payroll_run_component_statement();

DROP TRIGGER payroll_run_components_enforce_lifecycle ON app.payroll_run_components;
DROP TRIGGER payroll_components_guard_cancellation ON app.payroll_run_components;

CREATE TRIGGER payroll_run_components_enforce_lifecycle
BEFORE INSERT OR UPDATE
ON app.payroll_run_components
FOR EACH ROW
EXECUTE FUNCTION app.enforce_payroll_run_component_lifecycle();

CREATE TRIGGER payroll_components_guard_cancellation
BEFORE INSERT OR UPDATE
ON app.payroll_run_components
FOR EACH ROW
EXECUTE FUNCTION app.guard_cancelled_payroll();
