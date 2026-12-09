-- Up Migration
-- ADR 0026: leave. Company-defined leave types and yearly entitlements (no
-- statutory defaults until S11 is answered), employee requests, approval by
-- someone holding leave.approve who is not the employee, HR adjustments
-- (carry-over, opening balances, corrections) and history.
--
-- Amounts are whole half-days (one working day = 2) so nothing is rounded.
-- Requests stay within one calendar year so each year's balance is exact.
-- Nothing is deleted: requests end as rejected, withdrawn or cancelled, and
-- types are deactivated.
--
-- Grants: the runtime role may SELECT, INSERT and UPDATE leave types and
-- requests, and SELECT and INSERT adjustments; never DELETE. Restrictive
-- policies:
--   * types: read by anyone in the company who sees company data or requests
--     leave; written with employee.edit;
--   * adjustments: read with leave.view or by the employee; written with
--     employee.edit;
--   * requests: read with leave.view or by the employee; created only for
--     yourself with self.leave.request; updated by an approver who is not
--     the employee, or by the employee (the trigger allows only withdrawal).
-- The guard and helper functions are revoked from PUBLIC; the member-email
-- function keeps its grant and gains the leave templates and payslip-ready.

CREATE TABLE app.leave_types (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  code varchar(32) NOT NULL,
  name varchar(80) NOT NULL,
  paid boolean NOT NULL,
  -- NULL means the type has no yearly limit (for example unpaid leave).
  entitlement_half_days integer,
  accrual varchar(8) NOT NULL DEFAULT 'yearly',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  version bigint NOT NULL DEFAULT 1,
  CONSTRAINT leave_types_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT leave_types_company_code_unique UNIQUE (company_id, code),
  CONSTRAINT leave_types_company_fk FOREIGN KEY (company_id)
    REFERENCES app.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT leave_types_code_check CHECK (code ~ '^[A-Z][A-Z0-9_-]{0,31}$'),
  CONSTRAINT leave_types_name_check CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT leave_types_entitlement_check
    CHECK (entitlement_half_days IS NULL OR entitlement_half_days BETWEEN 0 AND 732),
  CONSTRAINT leave_types_accrual_check CHECK (accrual IN ('yearly', 'monthly')),
  CONSTRAINT leave_types_version_check CHECK (version >= 1)
);

CREATE TABLE app.leave_adjustments (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  half_days integer NOT NULL CHECK (half_days <> 0 AND half_days BETWEEN -732 AND 732),
  reason varchar(300) NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 300),
  created_by_membership_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT leave_adjustments_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT leave_adjustments_type_fk FOREIGN KEY (company_id, leave_type_id)
    REFERENCES app.leave_types (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT leave_adjustments_creator_fk FOREIGN KEY (company_id, created_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX leave_adjustments_employee ON app.leave_adjustments (company_id, employee_id, year);

CREATE TABLE app.leave_requests (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  half_days integer NOT NULL CHECK (half_days BETWEEN 1 AND 732),
  reason varchar(500) NOT NULL DEFAULT '',
  status varchar(12) NOT NULL DEFAULT 'pending',
  requested_by_membership_id uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_by_membership_id uuid,
  decided_at timestamptz,
  decision_note varchar(500) NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  CONSTRAINT leave_requests_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT leave_requests_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT leave_requests_type_fk FOREIGN KEY (company_id, leave_type_id)
    REFERENCES app.leave_types (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT leave_requests_requester_fk FOREIGN KEY (company_id, requested_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT leave_requests_decider_fk FOREIGN KEY (company_id, decided_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT leave_requests_dates_check CHECK (
    ends_on >= starts_on AND date_part('year', starts_on) = date_part('year', ends_on)
  ),
  CONSTRAINT leave_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn', 'cancelled')),
  CONSTRAINT leave_requests_decision_check CHECK (
    (status IN ('pending', 'withdrawn') AND decided_by_membership_id IS NULL AND decided_at IS NULL)
    OR (status IN ('approved', 'rejected', 'cancelled')
        AND decided_by_membership_id IS NOT NULL AND decided_at >= requested_at)
  ),
  CONSTRAINT leave_requests_version_check CHECK (version >= 1)
);
CREATE INDEX leave_requests_employee ON app.leave_requests (company_id, employee_id, starts_on);
CREATE INDEX leave_requests_pending ON app.leave_requests (company_id, requested_at)
  WHERE status = 'pending';

-- Transitions, self-review and overlaps. A request moves pending ->
-- approved | rejected | withdrawn, and approved -> cancelled; nothing else
-- about it changes. Approvers are never the employee. An employee has at most
-- one pending or approved request on any day.
CREATE FUNCTION app.guard_leave_request()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
DECLARE
  actor uuid := app.current_membership_id();
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(NEW.company_id::text || ':' || NEW.employee_id::text || ':leave', 0)
  );
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'a leave request starts pending' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id
      OR NEW.employee_id <> OLD.employee_id OR NEW.leave_type_id <> OLD.leave_type_id
      OR NEW.starts_on <> OLD.starts_on OR NEW.ends_on <> OLD.ends_on
      OR NEW.half_days <> OLD.half_days OR NEW.reason <> OLD.reason
      OR NEW.requested_by_membership_id <> OLD.requested_by_membership_id
      OR NEW.requested_at <> OLD.requested_at
      OR NEW.version <> OLD.version + 1
      OR NOT (
        (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'withdrawn'))
        OR (OLD.status = 'approved' AND NEW.status = 'cancelled')
      )
    THEN
      RAISE EXCEPTION 'leave request transition is not allowed' USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'withdrawn' AND actor IS DISTINCT FROM OLD.requested_by_membership_id THEN
      RAISE EXCEPTION 'only the person who asked can withdraw a request' USING ERRCODE = '42501';
    END IF;
    IF NEW.status IN ('approved', 'rejected', 'cancelled') AND (
      actor IS DISTINCT FROM NEW.decided_by_membership_id
      OR EXISTS (
        SELECT 1 FROM app.company_memberships AS membership
        WHERE membership.company_id = NEW.company_id
          AND membership.id = NEW.decided_by_membership_id
          AND membership.employee_id = NEW.employee_id
      )
    ) THEN
      RAISE EXCEPTION 'nobody decides their own leave' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF NEW.status IN ('pending', 'approved') AND EXISTS (
    SELECT 1 FROM app.leave_requests AS other
    WHERE other.company_id = NEW.company_id
      AND other.employee_id = NEW.employee_id
      AND other.id <> NEW.id
      AND other.status IN ('pending', 'approved')
      AND other.starts_on <= NEW.ends_on AND other.ends_on >= NEW.starts_on
  ) THEN
    RAISE EXCEPTION 'leave overlaps another request' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_leave_request() FROM PUBLIC;
CREATE TRIGGER leave_requests_guard
  BEFORE INSERT OR UPDATE ON app.leave_requests
  FOR EACH ROW EXECUTE FUNCTION app.guard_leave_request();

ALTER TABLE app.leave_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.leave_types FORCE ROW LEVEL SECURITY;
ALTER TABLE app.leave_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.leave_adjustments FORCE ROW LEVEL SECURITY;
ALTER TABLE app.leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.leave_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY leave_types_migrator ON app.leave_types TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY leave_adjustments_migrator ON app.leave_adjustments TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY leave_requests_migrator ON app.leave_requests TO zampayroll_migrator USING (true) WITH CHECK (true);

CREATE POLICY leave_types_tenant ON app.leave_types TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
CREATE POLICY leave_adjustments_tenant ON app.leave_adjustments TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
CREATE POLICY leave_requests_tenant ON app.leave_requests TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());

CREATE POLICY leave_types_read_scope ON app.leave_types
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')) OR (SELECT app.has_permission('leave.view'))
         OR (SELECT app.has_permission('self.leave.request')));
CREATE POLICY leave_types_insert_scope ON app.leave_types
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK ((SELECT app.has_permission('employee.edit')));
CREATE POLICY leave_types_update_scope ON app.leave_types
  AS RESTRICTIVE FOR UPDATE TO zampayroll_app
  USING ((SELECT app.has_permission('employee.edit')))
  WITH CHECK ((SELECT app.has_permission('employee.edit')));

CREATE POLICY leave_adjustments_read_scope ON app.leave_adjustments
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('leave.view')) OR employee_id = app.current_employee_id());
CREATE POLICY leave_adjustments_insert_scope ON app.leave_adjustments
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK ((SELECT app.has_permission('employee.edit'))
              AND created_by_membership_id = app.current_membership_id());

CREATE POLICY leave_requests_read_scope ON app.leave_requests
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('leave.view')) OR employee_id = app.current_employee_id());
CREATE POLICY leave_requests_insert_scope ON app.leave_requests
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK (
    (SELECT app.has_permission('self.leave.request'))
    AND employee_id = app.current_employee_id()
    AND requested_by_membership_id = app.current_membership_id()
  );
CREATE POLICY leave_requests_update_scope ON app.leave_requests
  AS RESTRICTIVE FOR UPDATE TO zampayroll_app
  USING (
    ((SELECT app.has_permission('leave.approve'))
      AND employee_id IS DISTINCT FROM app.current_employee_id())
    OR employee_id = app.current_employee_id()
  )
  WITH CHECK (
    ((SELECT app.has_permission('leave.approve'))
      AND employee_id IS DISTINCT FROM app.current_employee_id())
    OR (employee_id = app.current_employee_id() AND status = 'withdrawn')
  );

REVOKE ALL ON app.leave_types, app.leave_adjustments, app.leave_requests FROM PUBLIC, zampayroll_app;
GRANT SELECT, INSERT, UPDATE ON app.leave_types, app.leave_requests TO zampayroll_app;
GRANT SELECT, INSERT ON app.leave_adjustments TO zampayroll_app;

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

-- Down Migration
DO $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.leave_types) THEN
    RAISE EXCEPTION 'leave records exist; they cannot be dropped by a down migration';
  END IF;
END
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
    'profile-change-requested', 'profile-change-decided', 'profile-bank-change-alert'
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
DROP TABLE app.leave_requests;
DROP FUNCTION app.guard_leave_request();
DROP TABLE app.leave_adjustments;
DROP TABLE app.leave_types;
