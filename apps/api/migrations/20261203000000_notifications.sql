-- Up Migration
-- ADR 0016: notifications are a module. In-app notifications are rows the
-- recipient reads; email is a database outbox drained by the API process.

CREATE TABLE app.notifications (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  recipient_membership_id uuid NOT NULL,
  kind varchar(64) NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  read_at timestamptz,
  CONSTRAINT notifications_recipient_fk FOREIGN KEY (company_id, recipient_membership_id)
    REFERENCES app.company_memberships (company_id, id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT notifications_kind_check CHECK (
    kind ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*([.][a-z][a-z0-9]*(-[a-z0-9]+)*)+$'
  ),
  CONSTRAINT notifications_params_check CHECK (
    jsonb_typeof(params) = 'object' AND octet_length(params::text) <= 2048
  ),
  CONSTRAINT notifications_read_check CHECK (read_at IS NULL OR read_at >= created_at)
);
CREATE INDEX notifications_recipient_idx
  ON app.notifications (company_id, recipient_membership_id, created_at DESC);

ALTER TABLE app.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_migrator ON app.notifications
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY notifications_tenant ON app.notifications
  TO zampayroll_app
  USING (company_id = app.current_company_id())
  WITH CHECK (company_id = app.current_company_id());
-- Anyone in the company may notify a colleague, but only the recipient reads
-- or marks their own notifications.
CREATE POLICY notifications_recipient_read ON app.notifications
  AS RESTRICTIVE FOR SELECT TO zampayroll_app
  USING (recipient_membership_id = app.current_membership_id());
CREATE POLICY notifications_recipient_update ON app.notifications
  AS RESTRICTIVE FOR UPDATE TO zampayroll_app
  USING (recipient_membership_id = app.current_membership_id())
  WITH CHECK (recipient_membership_id = app.current_membership_id());
REVOKE ALL ON app.notifications FROM PUBLIC, zampayroll_app;
GRANT SELECT, INSERT ON app.notifications TO zampayroll_app;
GRANT UPDATE (read_at) ON app.notifications TO zampayroll_app;

-- The runtime role has no direct access to the outbox: it holds addresses and
-- encrypted one-time tokens, and is reached only through the functions below.
CREATE TABLE app.email_outbox (
  id uuid PRIMARY KEY,
  company_id uuid REFERENCES app.companies (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  to_address varchar(254) NOT NULL,
  template varchar(64) NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_ciphertext text,
  status varchar(16) NOT NULL DEFAULT 'pending',
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  last_error_code varchar(64),
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT email_outbox_address_check CHECK (
    to_address = lower(btrim(to_address)) AND to_address ~ '^[^@\s]+@[^@\s]+$'
  ),
  CONSTRAINT email_outbox_template_check CHECK (template ~ '^[a-z][a-z0-9-]*$'),
  CONSTRAINT email_outbox_params_check CHECK (
    jsonb_typeof(params) = 'object' AND octet_length(params::text) <= 2048
  ),
  CONSTRAINT email_outbox_status_check CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  CONSTRAINT email_outbox_attempts_check CHECK (attempts BETWEEN 0 AND 5),
  -- A one-time token never outlives the message that carries it.
  CONSTRAINT email_outbox_secret_check CHECK (
    status IN ('pending', 'sending') OR secret_ciphertext IS NULL
  ),
  CONSTRAINT email_outbox_sent_check CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX email_outbox_due_idx ON app.email_outbox (next_attempt_at)
  WHERE status IN ('pending', 'sending');

ALTER TABLE app.email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.email_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY email_outbox_migrator ON app.email_outbox
  TO zampayroll_migrator USING (true) WITH CHECK (true);
REVOKE ALL ON app.email_outbox FROM PUBLIC, zampayroll_app;

CREATE FUNCTION app.enqueue_email(
  new_id uuid,
  requested_company uuid,
  requested_address text,
  requested_template text,
  requested_params jsonb,
  requested_secret text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  -- Company mail may only be queued from inside that company's transaction.
  IF requested_company IS NOT NULL
    AND requested_company IS DISTINCT FROM app.current_company_id() THEN
    RAISE EXCEPTION 'Email company does not match transaction context'
      USING ERRCODE = '42501';
  END IF;
  INSERT INTO app.email_outbox (id, company_id, to_address, template, params, secret_ciphertext)
  VALUES (new_id, requested_company, lower(btrim(requested_address)),
    requested_template, requested_params, requested_secret);
END
$function$;

-- Claims due messages for sending. A message stuck in "sending" (for example
-- after a crash) becomes due again when its lease expires.
CREATE FUNCTION app.claim_email_batch(batch_size integer, lease_seconds integer)
RETURNS TABLE (
  id uuid,
  to_address text,
  template text,
  params jsonb,
  secret_ciphertext text,
  attempts integer
)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  UPDATE app.email_outbox AS message
  SET status = 'sending',
      attempts = message.attempts + 1,
      next_attempt_at = statement_timestamp()
        + pg_catalog.make_interval(secs => GREATEST(30, LEAST(lease_seconds, 600))),
      updated_at = statement_timestamp()
  WHERE message.id IN (
    SELECT due.id FROM app.email_outbox AS due
    WHERE due.status IN ('pending', 'sending')
      AND due.next_attempt_at <= statement_timestamp()
      AND due.attempts < 5
    ORDER BY due.next_attempt_at, due.id
    LIMIT GREATEST(1, LEAST(batch_size, 50))
    FOR UPDATE SKIP LOCKED
  )
  RETURNING message.id, message.to_address::text, message.template::text,
    message.params, message.secret_ciphertext, message.attempts::integer
$function$;

CREATE FUNCTION app.complete_email(
  requested_id uuid,
  succeeded boolean,
  error_code text,
  audit_id uuid
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  message app.email_outbox;
BEGIN
  SELECT * INTO message FROM app.email_outbox WHERE id = requested_id FOR UPDATE;
  IF NOT FOUND OR message.status <> 'sending' THEN
    RETURN;
  END IF;
  IF succeeded THEN
    UPDATE app.email_outbox
    SET status = 'sent', sent_at = statement_timestamp(), secret_ciphertext = NULL,
        last_error_code = NULL, updated_at = statement_timestamp()
    WHERE id = requested_id;
  ELSIF message.attempts >= 5 THEN
    UPDATE app.email_outbox
    SET status = 'failed', secret_ciphertext = NULL,
        last_error_code = left(error_code, 64), updated_at = statement_timestamp()
    WHERE id = requested_id;
    INSERT INTO app.audit_events (
      id, company_id, actor_user_account_id, event_type, outcome, target_type,
      target_id, request_id, metadata
    ) VALUES (
      audit_id, message.company_id, NULL, 'notification.email-failed', 'failed',
      'email', requested_id, 'email-outbox',
      jsonb_build_object('template', message.template, 'error', left(error_code, 64))
    );
  ELSE
    UPDATE app.email_outbox
    SET status = 'pending',
        next_attempt_at = statement_timestamp()
          + pg_catalog.make_interval(mins => power(2, message.attempts)::integer),
        last_error_code = left(error_code, 64), updated_at = statement_timestamp()
    WHERE id = requested_id;
  END IF;
END
$function$;

REVOKE ALL ON FUNCTION app.enqueue_email(uuid, uuid, text, text, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.claim_email_batch(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.complete_email(uuid, boolean, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_email(uuid, uuid, text, text, jsonb, text) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.claim_email_batch(integer, integer) TO zampayroll_app;
GRANT EXECUTE ON FUNCTION app.complete_email(uuid, boolean, text, uuid) TO zampayroll_app;

-- Down Migration
DROP FUNCTION app.complete_email(uuid, boolean, text, uuid);
DROP FUNCTION app.claim_email_batch(integer, integer);
DROP FUNCTION app.enqueue_email(uuid, uuid, text, text, jsonb, text);
DROP TABLE app.email_outbox;
DROP TABLE app.notifications;
