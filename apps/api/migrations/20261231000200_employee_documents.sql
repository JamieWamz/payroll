-- Up Migration
-- ADR 0027: private employee documents (contracts, letters, certificates).
-- Files are kept in PostgreSQL (no new datastore, ADR 0016), at most 5 MB,
-- only PDF, PNG or JPEG, checked by content in the API. HR shares a document
-- with the employee when it chooses, and can ask them to acknowledge it.
-- Removing a document clears its content and keeps who, when and what, so
-- there is no runtime DELETE.
--
-- Grants: the runtime role may SELECT, INSERT and UPDATE; never DELETE.
-- Restrictive policies: reads need documents.view, or are the employee's own
-- shared, not-removed documents; inserts need documents.upload; updates need
-- documents.upload, or are the employee acknowledging their own shared
-- document (the trigger allows nothing else). The trigger function is
-- revoked from PUBLIC.

CREATE TABLE app.employee_documents (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  title varchar(120) NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  category varchar(16) NOT NULL
    CHECK (category IN ('contract', 'letter', 'certificate', 'policy', 'identity', 'other')),
  file_name varchar(160) NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 160),
  content_type varchar(32) NOT NULL
    CHECK (content_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
  sha256 char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content bytea,
  shared_with_employee boolean NOT NULL DEFAULT false,
  acknowledgement_required boolean NOT NULL DEFAULT false,
  acknowledged_at timestamptz,
  acknowledged_by_membership_id uuid,
  uploaded_by_membership_id uuid NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  removed_by_membership_id uuid,
  removed_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
  CONSTRAINT employee_documents_company_id_id_unique UNIQUE (company_id, id),
  CONSTRAINT employee_documents_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES app.employees (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_documents_uploader_fk FOREIGN KEY (company_id, uploaded_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_documents_remover_fk FOREIGN KEY (company_id, removed_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_documents_acknowledger_fk FOREIGN KEY (company_id, acknowledged_by_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT employee_documents_content_check CHECK (
    (removed_at IS NULL AND content IS NOT NULL AND octet_length(content) = byte_size)
    OR (removed_at IS NOT NULL AND content IS NULL AND removed_by_membership_id IS NOT NULL)
  ),
  CONSTRAINT employee_documents_acknowledgement_check CHECK (
    (acknowledged_at IS NULL AND acknowledged_by_membership_id IS NULL)
    OR (acknowledged_at IS NOT NULL AND acknowledged_by_membership_id IS NOT NULL
        AND shared_with_employee AND acknowledgement_required)
  ),
  CONSTRAINT employee_documents_acknowledge_needs_share
    CHECK (NOT acknowledgement_required OR shared_with_employee)
);
CREATE INDEX employee_documents_employee
  ON app.employee_documents (company_id, employee_id, uploaded_at DESC);

-- What can change after upload: removal (once), and acknowledgement by the
-- employee (once). Nothing else.
CREATE FUNCTION app.guard_employee_document()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF NEW.id <> OLD.id OR NEW.company_id <> OLD.company_id
    OR NEW.employee_id <> OLD.employee_id OR NEW.title <> OLD.title
    OR NEW.category <> OLD.category OR NEW.file_name <> OLD.file_name
    OR NEW.content_type <> OLD.content_type OR NEW.byte_size <> OLD.byte_size
    OR NEW.sha256 <> OLD.sha256
    OR NEW.shared_with_employee <> OLD.shared_with_employee
    OR NEW.acknowledgement_required <> OLD.acknowledgement_required
    OR NEW.uploaded_by_membership_id <> OLD.uploaded_by_membership_id
    OR NEW.uploaded_at <> OLD.uploaded_at
    OR NEW.version <> OLD.version + 1
    OR OLD.removed_at IS NOT NULL
  THEN
    RAISE EXCEPTION 'an employee document can only be removed or acknowledged' USING ERRCODE = '23514';
  END IF;
  IF NEW.removed_at IS NOT NULL THEN
    IF NEW.content IS NOT NULL OR NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at THEN
      RAISE EXCEPTION 'removal clears the content only' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.acknowledged_at IS DISTINCT FROM OLD.acknowledged_at THEN
    IF OLD.acknowledged_at IS NOT NULL
      OR NEW.content IS DISTINCT FROM OLD.content
      OR NEW.acknowledged_by_membership_id IS DISTINCT FROM app.current_membership_id()
      OR NOT EXISTS (
        SELECT 1 FROM app.company_memberships AS membership
        WHERE membership.company_id = NEW.company_id
          AND membership.id = NEW.acknowledged_by_membership_id
          AND membership.employee_id = NEW.employee_id
          AND membership.status = 'active'
      )
    THEN
      RAISE EXCEPTION 'only the employee acknowledges their document, once' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'nothing to change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION app.guard_employee_document() FROM PUBLIC;
CREATE TRIGGER employee_documents_guard
  BEFORE UPDATE ON app.employee_documents
  FOR EACH ROW EXECUTE FUNCTION app.guard_employee_document();

ALTER TABLE app.employee_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.employee_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY employee_documents_migrator ON app.employee_documents
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY employee_documents_tenant ON app.employee_documents TO zampayroll_app
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());
CREATE POLICY employee_documents_read_scope ON app.employee_documents
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING (
    (SELECT app.has_permission('documents.view'))
    OR (
      (SELECT app.has_permission('self.documents.view'))
      AND employee_id = app.current_employee_id()
      AND shared_with_employee AND removed_at IS NULL
    )
  );
CREATE POLICY employee_documents_insert_scope ON app.employee_documents
  AS RESTRICTIVE FOR INSERT TO zampayroll_app
  WITH CHECK (
    (SELECT app.has_permission('documents.upload'))
    AND uploaded_by_membership_id = app.current_membership_id()
  );
CREATE POLICY employee_documents_update_scope ON app.employee_documents
  AS RESTRICTIVE FOR UPDATE TO zampayroll_app
  USING (
    (SELECT app.has_permission('documents.upload'))
    OR (employee_id = app.current_employee_id() AND shared_with_employee)
  )
  WITH CHECK (
    (SELECT app.has_permission('documents.upload'))
    OR (employee_id = app.current_employee_id() AND shared_with_employee
        AND removed_at IS NULL)
  );

REVOKE ALL ON app.employee_documents FROM PUBLIC, zampayroll_app;
GRANT SELECT, INSERT, UPDATE ON app.employee_documents TO zampayroll_app;

-- Down Migration
DO $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.employee_documents) THEN
    RAISE EXCEPTION 'employee documents exist; they cannot be dropped by a down migration';
  END IF;
END
$function$;
DROP TABLE app.employee_documents;
DROP FUNCTION app.guard_employee_document();
