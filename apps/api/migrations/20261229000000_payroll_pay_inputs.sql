-- Up Migration
-- ADR 0024: one-off pay inputs (bonus, overtime, commission, arrears,
-- one-off deductions) for one payroll period and one employee. They are added
-- to that period's run unprorated, and the run snapshots them. Earning codes
-- still need a PAYE, NAPSA and NHIMA treatment in the pinned, verified
-- statutory configuration; the calculator rejects unclassified earnings.
--
-- Inputs are never deleted: removing one sets removed_at. Nothing about an
-- input can change once its period's run is finalized (trigger below), so a
-- finalized run's sources stay as they were.
--
-- Grants: the runtime role may SELECT, INSERT and UPDATE (no DELETE). Reads
-- need company.view (employees see the amounts paid to them only
-- through their payslip snapshot); writes need compensation.edit. The trigger function is
-- not callable directly (REVOKE ALL FROM PUBLIC).

CREATE TABLE app.payroll_pay_inputs (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  payroll_period_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  code varchar(64) NOT NULL,
  kind varchar(16) NOT NULL,
  amount_minor_units bigint NOT NULL,
  description varchar(200) NOT NULL DEFAULT '',
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  removed_by_membership_id uuid,
  removed_at timestamptz,
  version bigint NOT NULL DEFAULT 1,
  CONSTRAINT payroll_pay_inputs_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT payroll_pay_inputs_period_fk FOREIGN KEY (company_id, payroll_period_id)
    REFERENCES app.payroll_periods (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payroll_pay_inputs_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payroll_pay_inputs_creator_fk FOREIGN KEY (company_id, created_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payroll_pay_inputs_remover_fk FOREIGN KEY (company_id, removed_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT payroll_pay_inputs_code_check CHECK (
    code = upper(btrim(code))
    AND char_length(code) BETWEEN 1 AND 64
    AND code ~ '^[A-Z0-9]+([._-][A-Z0-9]+)*$'
    AND code NOT IN ('PAYE', 'NAPSA-EMPLOYEE', 'NAPSA-EMPLOYER', 'NHIMA-EMPLOYEE', 'NHIMA-EMPLOYER', 'BASE_SALARY')
  ),
  CONSTRAINT payroll_pay_inputs_kind_check CHECK (kind IN ('earning', 'deduction')),
  CONSTRAINT payroll_pay_inputs_amount_check
    CHECK (amount_minor_units > 0 AND amount_minor_units <= 100000000000000),
  CONSTRAINT payroll_pay_inputs_removed_check CHECK (
    (removed_at IS NULL AND removed_by_membership_id IS NULL)
    OR (removed_at IS NOT NULL AND removed_by_membership_id IS NOT NULL AND removed_at >= created_at)
  ),
  CONSTRAINT payroll_pay_inputs_version_check CHECK (version >= 1)
);
CREATE UNIQUE INDEX payroll_pay_inputs_one_per_code
  ON app.payroll_pay_inputs (company_id, payroll_period_id, employee_id, kind, code)
  WHERE removed_at IS NULL;
CREATE INDEX payroll_pay_inputs_period
  ON app.payroll_pay_inputs (company_id, payroll_period_id, employee_id);

CREATE FUNCTION app.guard_payroll_pay_input()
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
REVOKE ALL ON FUNCTION app.guard_payroll_pay_input() FROM PUBLIC;

CREATE TRIGGER payroll_pay_inputs_guard
  BEFORE INSERT OR UPDATE ON app.payroll_pay_inputs
  FOR EACH ROW EXECUTE FUNCTION app.guard_payroll_pay_input();

ALTER TABLE app.payroll_pay_inputs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payroll_pay_inputs FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_pay_inputs_migrator ON app.payroll_pay_inputs
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY payroll_pay_inputs_tenant ON app.payroll_pay_inputs TO zampayroll_app
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());
CREATE POLICY payroll_pay_inputs_access_scope ON app.payroll_pay_inputs
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('compensation.edit')));

REVOKE ALL ON app.payroll_pay_inputs FROM PUBLIC, zampayroll_app;
GRANT SELECT, INSERT, UPDATE ON app.payroll_pay_inputs TO zampayroll_app;

-- Down Migration
DO $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.payroll_pay_inputs) THEN
    RAISE EXCEPTION 'pay inputs exist; they cannot be dropped by a down migration';
  END IF;
END
$function$;
DROP TABLE app.payroll_pay_inputs;
DROP FUNCTION app.guard_payroll_pay_input();
