-- Up Migration
-- ADR 0022: the import wizard also reads Word (.docx) and PDF tables.
-- Only the drafts table records the file kind. No tables, functions or
-- grants are added or changed.

ALTER TABLE app.employee_import_drafts
  DROP CONSTRAINT employee_import_drafts_file_kind_check,
  ADD CONSTRAINT employee_import_drafts_file_kind_check
    CHECK (file_kind IN ('xlsx', 'csv', 'docx', 'pdf'));

-- Down Migration
-- NOT VALID: drafts from Word or PDF files may remain until they expire.
ALTER TABLE app.employee_import_drafts
  DROP CONSTRAINT employee_import_drafts_file_kind_check,
  ADD CONSTRAINT employee_import_drafts_file_kind_check
    CHECK (file_kind IN ('xlsx', 'csv')) NOT VALID;
