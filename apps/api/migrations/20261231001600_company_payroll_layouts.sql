-- Up Migration
-- ADR 0038: a company's own payroll layout. An employee import can keep the
-- old payroll sheet's columns, in order, with what fills each one, so each
-- payroll can be downloaded in the customer's familiar headings. It holds
-- headings and column sources only: no people, no amounts.
--
-- One layout per company (the latest import that kept one replaces it).
-- "Stop using it" sets in_use = false; nothing is deleted.
--
-- Grants: the runtime role gets SELECT, INSERT and UPDATE only (no DELETE).
-- RLS is forced. Reading needs reports.view (download) or the permissions
-- that write it: compensation.edit (import commit) and company.edit (stop
-- using it). Writes are recorded with the member who made them.

CREATE TABLE app.company_payroll_layouts (
  company_id uuid PRIMARY KEY,
  version bigint NOT NULL DEFAULT 1,
  source_file_name varchar(160) NOT NULL,
  columns jsonb NOT NULL,
  in_use boolean NOT NULL DEFAULT true,
  saved_by_membership_id uuid NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT company_payroll_layouts_company_fk FOREIGN KEY (company_id)
    REFERENCES app.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT company_payroll_layouts_member_fk FOREIGN KEY (company_id, saved_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT company_payroll_layouts_version_check CHECK (version >= 1),
  CONSTRAINT company_payroll_layouts_file_name_check CHECK (
    length(btrim(source_file_name)) BETWEEN 1 AND 160
    AND source_file_name !~ '[[:cntrl:]]'
  ),
  CONSTRAINT company_payroll_layouts_columns_check CHECK (
    jsonb_typeof(columns) = 'array'
    AND jsonb_array_length(columns) BETWEEN 1 AND 100
    AND pg_column_size(columns) <= 65536
  )
);

ALTER TABLE app.company_payroll_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.company_payroll_layouts FORCE ROW LEVEL SECURITY;
CREATE POLICY company_payroll_layouts_migrator ON app.company_payroll_layouts
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY company_payroll_layouts_tenant ON app.company_payroll_layouts TO zampayroll_app
  USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
CREATE POLICY company_payroll_layouts_read_scope ON app.company_payroll_layouts
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING ((SELECT app.has_permission('reports.view'))
         OR (SELECT app.has_permission('compensation.edit'))
         OR (SELECT app.has_permission('company.edit')));
CREATE POLICY company_payroll_layouts_insert_scope ON app.company_payroll_layouts
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK ((SELECT app.has_permission('compensation.edit'))
              AND saved_by_membership_id = app.current_membership_id());
CREATE POLICY company_payroll_layouts_update_scope ON app.company_payroll_layouts
  AS RESTRICTIVE FOR UPDATE TO zampayroll_app
  USING ((SELECT app.has_permission('compensation.edit'))
         OR (SELECT app.has_permission('company.edit')))
  WITH CHECK (((SELECT app.has_permission('compensation.edit'))
               OR (SELECT app.has_permission('company.edit')))
              AND saved_by_membership_id = app.current_membership_id());

REVOKE ALL ON app.company_payroll_layouts FROM PUBLIC, zampayroll_app;
GRANT SELECT, INSERT, UPDATE ON app.company_payroll_layouts TO zampayroll_app;

-- Down Migration
DROP TABLE app.company_payroll_layouts;
