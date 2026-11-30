-- Up Migration
-- Partial-month proration policy (ADR 0018). One row per company; no row
-- means the default, calendar-days. Kept apart from company_payroll_settings
-- because that row is a free-form registration document replaced whole by
-- the Settings form (company.edit), while proration changes what employees
-- are paid and is owned by compensation.edit.

CREATE TABLE app.company_payroll_policies (
  company_id uuid PRIMARY KEY REFERENCES app.companies (id),
  proration_method varchar(16) NOT NULL DEFAULT 'calendar-days'
    CHECK (proration_method IN ('calendar-days', 'working-days')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by_membership_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT company_payroll_policies_updated_by_fk
    FOREIGN KEY (company_id, updated_by_membership_id)
    REFERENCES app.company_memberships (company_id, id)
);

ALTER TABLE app.company_payroll_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.company_payroll_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY company_payroll_policies_migrator ON app.company_payroll_policies
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY company_payroll_policies_tenant ON app.company_payroll_policies
  TO zampayroll_app
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());
-- ADR 0017: company-wide reads need company.view; changes need
-- compensation.edit (the same people who set salaries).
CREATE POLICY company_payroll_policies_access_scope ON app.company_payroll_policies
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('compensation.edit')));

REVOKE ALL ON app.company_payroll_policies FROM PUBLIC;
REVOKE ALL ON app.company_payroll_policies FROM zampayroll_app;
GRANT SELECT, INSERT, UPDATE ON app.company_payroll_policies TO zampayroll_app;

-- Down Migration
DROP TABLE app.company_payroll_policies;
