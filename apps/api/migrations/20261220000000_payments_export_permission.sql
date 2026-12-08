-- Up Migration
-- P12 (owner decision, 1 December 2026): bank account numbers appear only in
-- payment files, and only Owners, Administrators and Payroll Managers may
-- download those. Accountants keep reports.view, which still covers TPIN,
-- NAPSA and NHIMA numbers in report downloads, but not bank details.
--
-- The global catalogue tables are writable only by the migrator, so this is
-- the one place the new permission and its grants are added. rbac.ts mirrors
-- it, and rbac-catalogue.integration.test.ts fails if the two differ.
-- No tables or functions are created, so there are no new grants to review.

INSERT INTO app.permission_catalogue (key, description) VALUES
  ('payments.export', 'Download payment files with bank account numbers');

INSERT INTO app.standard_role_permissions (role_code, permission_key) VALUES
  ('owner', 'payments.export'),
  ('administrator', 'payments.export'),
  ('payroll-manager', 'payments.export');

-- Down Migration
DELETE FROM app.standard_role_permissions WHERE permission_key = 'payments.export';
DELETE FROM app.permission_catalogue WHERE key = 'payments.export';
