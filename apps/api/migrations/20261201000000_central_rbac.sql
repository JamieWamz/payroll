-- Up Migration
-- ADR 0017: one central role and permission catalogue.
--
-- Permissions now come only from app.standard_role_permissions, joined on
-- app.roles.code. app.role_permissions is kept as read-only history and is no
-- longer consulted. Existing roles are mapped:
--   owner            -> owner            (no change; MFA arrives later)
--   payroll-operator -> payroll-manager  (gains approve and finalize)
--   payroll-reviewer -> payroll-manager  (gains preparing payroll and editing)
--   report-reader    -> accountant       (gains viewing statutory rules)
-- Where a company had both payroll roles they are merged into one
-- payroll-manager role. The down migration maps payroll-manager back to
-- payroll-operator and cannot split such merges.

CREATE TABLE app.permission_catalogue (
  key varchar(128) PRIMARY KEY,
  description varchar(200) NOT NULL,
  CONSTRAINT permission_catalogue_key_check CHECK (
    key ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*([.][a-z][a-z0-9]*(-[a-z0-9]+)*)+$'
  ),
  CONSTRAINT permission_catalogue_description_check CHECK (
    description = btrim(description) AND char_length(description) BETWEEN 1 AND 200
  )
);

CREATE TABLE app.standard_roles (
  code varchar(64) PRIMARY KEY,
  name varchar(80) NOT NULL UNIQUE,
  display_order smallint NOT NULL UNIQUE,
  grant_permission varchar(128) NOT NULL
    REFERENCES app.permission_catalogue (key),
  requires_mfa boolean NOT NULL,
  CONSTRAINT standard_roles_code_check CHECK (
    code ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'
  )
);

CREATE TABLE app.standard_role_permissions (
  role_code varchar(64) NOT NULL REFERENCES app.standard_roles (code),
  permission_key varchar(128) NOT NULL REFERENCES app.permission_catalogue (key),
  PRIMARY KEY (role_code, permission_key)
);

INSERT INTO app.permission_catalogue (key, description) VALUES
  ('company.view', 'See the company profile and registrations'),
  ('company.edit', 'Change company details and settings'),
  ('users.manage', 'Invite people and manage their access'),
  ('users.manage-admins', 'Grant or remove Owner and Administrator access'),
  ('billing.manage', 'Manage the subscription and invoices'),
  ('audit.view', 'See the activity log'),
  ('employee.view', 'See employee records'),
  ('employee.edit', 'Add and change employee records'),
  ('employee.sensitive.view', 'See NRC, passport, TPIN and bank details'),
  ('employee.invite', 'Invite employees to self-service'),
  ('compensation.view', 'See salaries, allowances and deductions'),
  ('compensation.edit', 'Change salaries, allowances and deductions'),
  ('payroll.view', 'See payroll runs and results'),
  ('payroll.create', 'Prepare and calculate payroll and pay months'),
  ('payroll.approve', 'Approve a calculated payroll'),
  ('payroll.finalize', 'Finalize an approved payroll and record filings'),
  ('reports.view', 'See and download payroll reports and files'),
  ('statutory.view', 'See PAYE, NAPSA and NHIMA rules'),
  ('statutory.verify', 'Create and verify PAYE, NAPSA and NHIMA rules'),
  ('leave.view', 'See leave requests and balances'),
  ('leave.approve', 'Approve or reject leave requests'),
  ('documents.upload', 'Upload employee documents'),
  ('documents.view', 'See employee documents'),
  ('self.profile.view', 'See your own profile'),
  ('self.payslips.view', 'See your own payslips'),
  ('self.leave.request', 'Request your own leave'),
  ('self.documents.view', 'See your own documents'),
  ('self.notifications.view', 'See your own notifications');

INSERT INTO app.standard_roles (code, name, display_order, grant_permission, requires_mfa) VALUES
  ('owner', 'Owner', 1, 'users.manage-admins', true),
  ('administrator', 'Administrator', 2, 'users.manage-admins', true),
  ('hr-manager', 'HR Manager', 3, 'users.manage', false),
  ('payroll-manager', 'Payroll Manager', 4, 'users.manage', false),
  ('manager', 'Manager', 5, 'users.manage', false),
  ('accountant', 'Accountant', 6, 'users.manage', false),
  ('employee', 'Employee', 7, 'employee.invite', false);

INSERT INTO app.standard_role_permissions (role_code, permission_key)
SELECT 'owner', key FROM app.permission_catalogue
UNION ALL
SELECT 'administrator', key FROM app.permission_catalogue
  WHERE key NOT IN ('billing.manage', 'users.manage-admins')
UNION ALL
SELECT 'hr-manager', unnest(ARRAY[
  'company.view', 'employee.view', 'employee.edit', 'employee.sensitive.view',
  'employee.invite', 'compensation.view', 'leave.view', 'leave.approve',
  'documents.upload', 'documents.view'])
UNION ALL
SELECT 'payroll-manager', unnest(ARRAY[
  'company.view', 'employee.view', 'employee.edit', 'employee.sensitive.view',
  'employee.invite', 'compensation.view', 'compensation.edit', 'payroll.view',
  'payroll.create', 'payroll.approve', 'payroll.finalize', 'reports.view',
  'statutory.view'])
UNION ALL
SELECT 'manager', unnest(ARRAY['leave.view', 'leave.approve'])
UNION ALL
SELECT 'accountant', unnest(ARRAY[
  'company.view', 'payroll.view', 'reports.view', 'statutory.view'])
UNION ALL
SELECT role.code, self.key
FROM app.standard_roles AS role
CROSS JOIN (VALUES
  ('self.profile.view'), ('self.payslips.view'), ('self.leave.request'),
  ('self.documents.view'), ('self.notifications.view')) AS self(key)
WHERE role.code NOT IN ('owner', 'administrator');

ALTER TABLE app.permission_catalogue ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.permission_catalogue FORCE ROW LEVEL SECURITY;
ALTER TABLE app.standard_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.standard_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.standard_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.standard_role_permissions FORCE ROW LEVEL SECURITY;
CREATE POLICY permission_catalogue_migrator ON app.permission_catalogue
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY permission_catalogue_read ON app.permission_catalogue
  FOR SELECT TO zampayroll_app USING (true);
CREATE POLICY standard_roles_migrator ON app.standard_roles
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY standard_roles_read ON app.standard_roles
  FOR SELECT TO zampayroll_app USING (true);
CREATE POLICY standard_role_permissions_migrator ON app.standard_role_permissions
  TO zampayroll_migrator USING (true) WITH CHECK (true);
CREATE POLICY standard_role_permissions_read ON app.standard_role_permissions
  FOR SELECT TO zampayroll_app USING (true);
REVOKE ALL ON app.permission_catalogue, app.standard_roles,
  app.standard_role_permissions FROM PUBLIC, zampayroll_app;
GRANT SELECT ON app.permission_catalogue, app.standard_roles,
  app.standard_role_permissions TO zampayroll_app;

-- Map existing company roles onto the standard codes.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1 FROM app.roles
    WHERE code NOT IN ('owner', 'payroll-operator', 'payroll-reviewer', 'report-reader')
  ) THEN
    RAISE EXCEPTION 'Unrecognised role codes exist; map them before applying the central catalogue';
  END IF;
END
$migration$;

-- Merge payroll-reviewer into payroll-operator where a company has both.
UPDATE app.membership_roles AS assignment
SET role_id = operator.id, version = assignment.version + 1,
    updated_at = statement_timestamp()
FROM app.roles AS reviewer
JOIN app.roles AS operator
  ON operator.company_id = reviewer.company_id AND operator.code = 'payroll-operator'
WHERE assignment.company_id = reviewer.company_id
  AND assignment.role_id = reviewer.id
  AND reviewer.code = 'payroll-reviewer'
  AND NOT EXISTS (
    SELECT 1 FROM app.membership_roles AS other
    WHERE other.company_id = assignment.company_id
      AND other.membership_id = assignment.membership_id
      AND other.role_id = operator.id
  );
DELETE FROM app.membership_roles AS assignment
USING app.roles AS reviewer
WHERE assignment.company_id = reviewer.company_id
  AND assignment.role_id = reviewer.id
  AND reviewer.code = 'payroll-reviewer'
  AND EXISTS (
    SELECT 1 FROM app.roles AS operator
    WHERE operator.company_id = reviewer.company_id AND operator.code = 'payroll-operator'
  );
DELETE FROM app.role_permissions AS permission
USING app.roles AS reviewer
WHERE permission.company_id = reviewer.company_id
  AND permission.role_id = reviewer.id
  AND reviewer.code = 'payroll-reviewer'
  AND EXISTS (
    SELECT 1 FROM app.roles AS operator
    WHERE operator.company_id = reviewer.company_id AND operator.code = 'payroll-operator'
  );
DELETE FROM app.roles AS reviewer
WHERE reviewer.code = 'payroll-reviewer'
  AND EXISTS (
    SELECT 1 FROM app.roles AS operator
    WHERE operator.company_id = reviewer.company_id AND operator.code = 'payroll-operator'
  );

UPDATE app.roles AS role
SET code = mapped.code, name = standard.name, version = role.version + 1,
    updated_at = statement_timestamp()
FROM (VALUES
  ('owner', 'owner'),
  ('payroll-operator', 'payroll-manager'),
  ('payroll-reviewer', 'payroll-manager'),
  ('report-reader', 'accountant')) AS mapped(previous, code)
JOIN app.standard_roles AS standard ON standard.code = mapped.code
WHERE role.code = mapped.previous;

ALTER TABLE app.roles
  ADD CONSTRAINT roles_standard_code_fk FOREIGN KEY (code)
    REFERENCES app.standard_roles (code) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE app.company_invitations
  DROP CONSTRAINT company_invitations_role_code_check;
UPDATE app.company_invitations
SET role_code = CASE role_code
    WHEN 'payroll-operator' THEN 'payroll-manager'
    WHEN 'payroll-reviewer' THEN 'payroll-manager'
    ELSE 'accountant' END,
  version = version + 1,
  updated_at = statement_timestamp();
ALTER TABLE app.company_invitations
  ADD CONSTRAINT company_invitations_role_code_fk FOREIGN KEY (role_code)
    REFERENCES app.standard_roles (code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT company_invitations_role_code_check CHECK (role_code <> 'owner');

CREATE OR REPLACE FUNCTION app.resolve_company_authorization(
  requested_token_digest text,
  requested_company_id uuid,
  idle_extension_seconds integer
)
RETURNS TABLE (
  session_id uuid,
  user_account_id uuid,
  membership_id uuid,
  csrf_token_digest char(64),
  permission_keys text[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF requested_company_id IS DISTINCT FROM app.current_company_id() THEN
    RAISE EXCEPTION 'Requested company does not match transaction context'
      USING ERRCODE = '42501';
  END IF;

  IF idle_extension_seconds < 60 OR idle_extension_seconds > 86400 THEN
    RAISE EXCEPTION 'session idle extension is outside the supported range'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH refreshed_session AS (
    UPDATE app.sessions AS session
    SET last_seen_at = statement_timestamp(),
        idle_expires_at = LEAST(
          session.absolute_expires_at,
          statement_timestamp()
            + pg_catalog.make_interval(secs => idle_extension_seconds)
        ),
        version = session.version + 1
    FROM app.user_accounts AS account
    WHERE session.token_digest = requested_token_digest
      AND session.user_account_id = account.id
      AND account.status = 'active'
      AND session.revoked_at IS NULL
      AND session.idle_expires_at > statement_timestamp()
      AND session.absolute_expires_at > statement_timestamp()
    RETURNING
      session.id,
      session.user_account_id,
      session.csrf_token_digest
  )
  SELECT
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest,
    COALESCE(
      array_agg(
        DISTINCT permission.permission_key::text
        ORDER BY permission.permission_key::text
      )
        FILTER (WHERE permission.permission_key IS NOT NULL),
      ARRAY[]::text[]
    )
  FROM refreshed_session AS authenticated
  LEFT JOIN app.company_memberships AS membership
    ON membership.company_id = requested_company_id
    AND membership.user_account_id = authenticated.user_account_id
    AND membership.status = 'active'
  LEFT JOIN app.companies AS company
    ON company.id = membership.company_id
    AND company.status = 'active'
  LEFT JOIN app.membership_roles AS assignment
    ON assignment.company_id = company.id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  LEFT JOIN app.roles AS role
    ON role.company_id = assignment.company_id
    AND role.id = assignment.role_id
    AND role.status = 'active'
  LEFT JOIN app.standard_role_permissions AS permission
    ON permission.role_code = role.code
  GROUP BY
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest;
END
$function$;

CREATE OR REPLACE FUNCTION app.register_company_owner(
  new_user_account_id uuid,
  new_company_id uuid,
  new_membership_id uuid,
  new_role_id uuid,
  normalized_email text,
  normalized_display_name text,
  normalized_company_code text,
  normalized_company_name text,
  encoded_password_hash text,
  audit_event_id uuid,
  correlation_id text,
  ip_fingerprint text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  INSERT INTO app.user_accounts (id, email, display_name)
  VALUES (new_user_account_id, normalized_email, normalized_display_name);
  INSERT INTO app.password_credentials (user_account_id, password_hash)
  VALUES (new_user_account_id, encoded_password_hash);
  INSERT INTO app.companies (id, code, name)
  VALUES (new_company_id, normalized_company_code, normalized_company_name);
  INSERT INTO app.company_memberships (id, company_id, user_account_id)
  VALUES (new_membership_id, new_company_id, new_user_account_id);
  INSERT INTO app.roles (id, company_id, code, name)
  SELECT new_role_id, new_company_id, standard.code, standard.name
  FROM app.standard_roles AS standard WHERE standard.code = 'owner';
  INSERT INTO app.membership_roles (company_id, membership_id, role_id, assigned_on)
  VALUES (new_company_id, new_membership_id, new_role_id, CURRENT_DATE);
  INSERT INTO app.audit_events (
    id, company_id, actor_user_account_id, event_type, outcome, target_type,
    target_id, request_id, source_ip_fingerprint, metadata
  ) VALUES (
    audit_event_id, new_company_id, new_user_account_id,
    'authentication.registration', 'succeeded', 'company', new_company_id,
    correlation_id, ip_fingerprint, '{}'::jsonb
  );
END
$function$;

CREATE OR REPLACE FUNCTION app.accept_workspace_invitation(
  requested_digest text, new_user_id uuid, new_company_id uuid,
  new_membership_id uuid, new_role_id uuid, normalized_display_name text,
  encoded_password_hash text, authenticated_digest text,
  audit_event_id uuid, correlation_id text
)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, app AS $function$
DECLARE invitation app.workspace_invitations; account_id uuid;
BEGIN
  SELECT * INTO invitation FROM app.workspace_invitations
    WHERE token_digest = requested_digest FOR UPDATE;
  IF NOT FOUND OR invitation.status <> 'pending' OR invitation.expires_at <= statement_timestamp() THEN
    RAISE EXCEPTION 'Invitation is unavailable' USING ERRCODE = '22023';
  END IF;
  SELECT id INTO account_id FROM app.user_accounts WHERE email = invitation.email;
  IF account_id IS NULL THEN
    IF encoded_password_hash IS NULL THEN
      RAISE EXCEPTION 'Account credentials are required' USING ERRCODE = '22023';
    END IF;
    PERFORM app.register_company_owner(new_user_id,new_company_id,new_membership_id,new_role_id,
      invitation.email,normalized_display_name,invitation.company_code,invitation.company_name,
      encoded_password_hash,audit_event_id,correlation_id,NULL);
  ELSE
    IF account_id <> new_user_id OR NOT EXISTS (
      SELECT 1 FROM app.sessions s JOIN app.user_accounts u ON u.id=s.user_account_id
      WHERE u.id=account_id AND u.status='active' AND s.token_digest=authenticated_digest
        AND s.revoked_at IS NULL AND s.idle_expires_at>statement_timestamp()
        AND s.absolute_expires_at>statement_timestamp()
    ) THEN
      RAISE EXCEPTION 'Authenticated account does not match invitation' USING ERRCODE='42501';
    END IF;
    INSERT INTO app.companies(id,code,name) VALUES(new_company_id,invitation.company_code,invitation.company_name);
    INSERT INTO app.company_memberships(id,company_id,user_account_id) VALUES(new_membership_id,new_company_id,account_id);
    INSERT INTO app.roles(id,company_id,code,name)
      SELECT new_role_id,new_company_id,s.code,s.name FROM app.standard_roles s WHERE s.code='owner';
    INSERT INTO app.membership_roles(company_id,membership_id,role_id,assigned_on)
      VALUES(new_company_id,new_membership_id,new_role_id,CURRENT_DATE);
    INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata)
      VALUES(audit_event_id,new_company_id,account_id,'authentication.registration','succeeded','company',new_company_id,correlation_id,'{}');
  END IF;
  UPDATE app.workspace_invitations SET status='accepted',accepted_at=statement_timestamp(),
    accepted_company_id=new_company_id,accepted_by_user_id=new_user_id WHERE id=invitation.id;
  INSERT INTO app.workspace_invitation_events(id,invitation_id,action,actor)
    VALUES(gen_random_uuid(),invitation.id,'accepted',new_user_id::text);
END
$function$;

-- An invitation stays valid only while its inviter may still grant the role.
CREATE OR REPLACE FUNCTION app.inspect_company_invitation(requested_digest text)
RETURNS TABLE(company_id uuid,company_name text,email text,role_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
 SELECT i.company_id,c.name::text,i.email::text,i.role_code::text FROM app.company_invitations i
 JOIN app.companies c ON c.id=i.company_id AND c.status='active'
 JOIN app.company_memberships m ON m.company_id=i.company_id AND m.id=i.invited_by_membership_id AND m.status='active'
 JOIN app.standard_roles invited ON invited.code=i.role_code
 WHERE i.token_digest=requested_digest AND i.status='pending' AND i.expires_at>statement_timestamp()
 AND EXISTS(
  SELECT 1 FROM app.membership_roles a
  JOIN app.roles r ON r.company_id=a.company_id AND r.id=a.role_id AND r.status='active'
  JOIN app.standard_role_permissions p ON p.role_code=r.code
  WHERE a.company_id=m.company_id AND a.membership_id=m.id AND a.assigned_on<=CURRENT_DATE
   AND p.permission_key=invited.grant_permission)
$function$;

CREATE OR REPLACE FUNCTION app.accept_company_invitation(requested_digest text,new_user_id uuid,new_display_name text,new_password_hash text,authenticated_digest text,new_membership_id uuid,new_role_id uuid,audit_id uuid,correlation_id text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
DECLARE invitation app.company_invitations; destination uuid; account_id uuid; selected_role uuid;
BEGIN
 SELECT i.company_id INTO destination FROM app.inspect_company_invitation(requested_digest) i;
 IF destination IS NULL THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(destination::text||':payroll',0));
 SELECT * INTO invitation FROM app.company_invitations WHERE token_digest=requested_digest FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM app.inspect_company_invitation(requested_digest)) THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 SELECT id INTO account_id FROM app.user_accounts WHERE email=invitation.email;
 IF account_id IS NULL THEN
  IF new_password_hash IS NULL THEN RAISE EXCEPTION 'Account credentials are required' USING ERRCODE='22023'; END IF;
  INSERT INTO app.user_accounts(id,email,display_name) VALUES(new_user_id,invitation.email,new_display_name);
  INSERT INTO app.password_credentials(user_account_id,password_hash) VALUES(new_user_id,new_password_hash);
  account_id:=new_user_id;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM app.sessions s JOIN app.user_accounts u ON u.id=s.user_account_id AND u.status='active' WHERE s.user_account_id=account_id AND s.token_digest=authenticated_digest AND s.revoked_at IS NULL AND s.idle_expires_at>statement_timestamp() AND s.absolute_expires_at>statement_timestamp()) THEN
   RAISE EXCEPTION 'Authenticated account does not match invitation' USING ERRCODE='42501';
  END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM app.company_memberships WHERE company_id=destination AND user_account_id=account_id) THEN RAISE EXCEPTION 'Account already has a company membership; manage its access from Team' USING ERRCODE='23505'; END IF;
 INSERT INTO app.roles(id,company_id,code,name)
  SELECT new_role_id,destination,s.code,s.name FROM app.standard_roles s WHERE s.code=invitation.role_code
  ON CONFLICT(company_id,code) DO NOTHING;
 SELECT id INTO selected_role FROM app.roles WHERE company_id=destination AND code=invitation.role_code AND status='active';
 IF selected_role IS NULL THEN RAISE EXCEPTION 'Role is not available' USING ERRCODE='22023'; END IF;
 INSERT INTO app.company_memberships(id,company_id,user_account_id) VALUES(new_membership_id,destination,account_id);
 INSERT INTO app.membership_roles(company_id,membership_id,role_id,assigned_on) VALUES(destination,new_membership_id,selected_role,CURRENT_DATE);
 UPDATE app.company_invitations SET status='accepted',accepted_by_user_id=account_id,version=version+1,updated_at=statement_timestamp() WHERE id=invitation.id;
 INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata) VALUES(audit_id,destination,account_id,'team.invitation-accepted','succeeded','membership',new_membership_id,correlation_id,jsonb_build_object('role',invitation.role_code));
 RETURN account_id;
END
$function$;

-- Change a member's single role, enforcing the ADR 0017 guard rails.
CREATE FUNCTION app.change_membership_role(
  target_membership_id uuid,
  expected_version bigint,
  new_role_code text,
  actor_membership_id uuid,
  new_role_id uuid,
  audit_id uuid,
  correlation_id text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE
  tenant uuid := app.current_company_id();
  actor_user uuid;
  actor_permissions text[];
  target_codes text[];
  required text;
  selected_role uuid;
BEGIN
  IF tenant IS NULL THEN
    RAISE EXCEPTION 'Tenant context is required' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(tenant::text || ':team', 0));

  SELECT membership.user_account_id,
    COALESCE(array_agg(DISTINCT permission.permission_key::text)
      FILTER (WHERE permission.permission_key IS NOT NULL), ARRAY[]::text[])
  INTO actor_user, actor_permissions
  FROM app.company_memberships AS membership
  LEFT JOIN app.membership_roles AS assignment
    ON assignment.company_id = membership.company_id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  LEFT JOIN app.roles AS role
    ON role.company_id = assignment.company_id AND role.id = assignment.role_id
    AND role.status = 'active'
  LEFT JOIN app.standard_role_permissions AS permission
    ON permission.role_code = role.code
  WHERE membership.company_id = tenant AND membership.id = actor_membership_id
    AND membership.status = 'active'
  GROUP BY membership.user_account_id;

  IF actor_user IS NULL OR NOT 'users.manage' = ANY(actor_permissions) THEN
    RAISE EXCEPTION 'Team access is forbidden' USING ERRCODE = '42501';
  END IF;
  IF target_membership_id = actor_membership_id THEN
    RAISE EXCEPTION 'You cannot change your own role' USING ERRCODE = '42501';
  END IF;

  SELECT grant_permission INTO required FROM app.standard_roles WHERE code = new_role_code;
  IF required IS NULL THEN
    RAISE EXCEPTION 'Unknown role' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(array_agg(role.code::text), ARRAY[]::text[]) INTO target_codes
  FROM app.membership_roles AS assignment
  JOIN app.roles AS role
    ON role.company_id = assignment.company_id AND role.id = assignment.role_id
  WHERE assignment.company_id = tenant AND assignment.membership_id = target_membership_id;

  IF cardinality(target_codes) <> 1 THEN
    RAISE EXCEPTION 'This member does not have exactly one role' USING ERRCODE = '22023';
  END IF;
  IF NOT required = ANY(actor_permissions) OR EXISTS (
    SELECT 1 FROM app.standard_roles AS standard
    WHERE standard.code = ANY(target_codes)
      AND NOT standard.grant_permission = ANY(actor_permissions)
  ) THEN
    RAISE EXCEPTION 'Only an Owner can grant or remove Owner and Administrator access'
      USING ERRCODE = '42501';
  END IF;
  IF 'owner' = ANY(target_codes) AND new_role_code <> 'owner' AND NOT EXISTS (
    SELECT 1
    FROM app.membership_roles AS assignment
    JOIN app.roles AS role
      ON role.company_id = assignment.company_id AND role.id = assignment.role_id
      AND role.code = 'owner' AND role.status = 'active'
    JOIN app.company_memberships AS membership
      ON membership.company_id = assignment.company_id
      AND membership.id = assignment.membership_id AND membership.status = 'active'
    WHERE assignment.company_id = tenant AND assignment.membership_id <> target_membership_id
  ) THEN
    RAISE EXCEPTION 'A company must keep at least one active Owner' USING ERRCODE = '22023';
  END IF;

  UPDATE app.company_memberships
  SET version = version + 1, updated_at = statement_timestamp()
  WHERE company_id = tenant AND id = target_membership_id AND version = expected_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Membership has changed' USING ERRCODE = '40001';
  END IF;

  INSERT INTO app.roles (id, company_id, code, name)
  SELECT new_role_id, tenant, standard.code, standard.name
  FROM app.standard_roles AS standard WHERE standard.code = new_role_code
  ON CONFLICT (company_id, code) DO NOTHING;
  SELECT id INTO selected_role FROM app.roles
  WHERE company_id = tenant AND code = new_role_code AND status = 'active';
  IF selected_role IS NULL THEN
    RAISE EXCEPTION 'Role is not available' USING ERRCODE = '22023';
  END IF;

  UPDATE app.membership_roles
  SET role_id = selected_role, version = version + 1, updated_at = statement_timestamp()
  WHERE company_id = tenant AND membership_id = target_membership_id;

  INSERT INTO app.audit_events (
    id, company_id, actor_user_account_id, event_type, outcome, target_type,
    target_id, request_id, metadata
  ) VALUES (
    audit_id, tenant, actor_user, 'team.role-changed', 'succeeded', 'membership',
    target_membership_id, correlation_id,
    jsonb_build_object('from', target_codes[1], 'to', new_role_code)
  );
END
$function$;
REVOKE ALL ON FUNCTION app.change_membership_role(uuid, bigint, text, uuid, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.change_membership_role(uuid, bigint, text, uuid, uuid, uuid, text) TO zampayroll_app;

-- Down Migration
-- Restores per-company permission lists. Roles created after the upgrade
-- (other than owner, payroll-manager and accountant) block the downgrade,
-- and merged payroll roles stay merged as payroll-operator.
DO $migration$
BEGIN
  IF EXISTS (SELECT 1 FROM app.roles WHERE code NOT IN ('owner', 'payroll-manager', 'accountant'))
    OR EXISTS (SELECT 1 FROM app.company_invitations WHERE role_code NOT IN ('payroll-manager', 'accountant')) THEN
    RAISE EXCEPTION 'Roles introduced by the central catalogue are in use; reassign them before downgrading';
  END IF;
END
$migration$;

DROP FUNCTION app.change_membership_role(uuid, bigint, text, uuid, uuid, uuid, text);

ALTER TABLE app.company_invitations
  DROP CONSTRAINT company_invitations_role_code_check,
  DROP CONSTRAINT company_invitations_role_code_fk;
UPDATE app.company_invitations
SET role_code = CASE role_code WHEN 'payroll-manager' THEN 'payroll-operator' ELSE 'report-reader' END;
ALTER TABLE app.company_invitations
  ADD CONSTRAINT company_invitations_role_code_check
    CHECK (role_code IN ('payroll-operator','payroll-reviewer','report-reader'));

ALTER TABLE app.roles DROP CONSTRAINT roles_standard_code_fk;
UPDATE app.roles
SET code = CASE code WHEN 'payroll-manager' THEN 'payroll-operator' WHEN 'accountant' THEN 'report-reader' ELSE code END,
    name = CASE code WHEN 'payroll-manager' THEN 'Payroll operator' WHEN 'accountant' THEN 'Report reader' ELSE name END;

INSERT INTO app.role_permissions (company_id, role_id, permission_key)
SELECT role.company_id, role.id, permission.key
FROM app.roles AS role
JOIN (VALUES
  ('owner', ARRAY['company.read','company.update','users.manage','workforce.read','workforce.write','compensation.read','compensation.write','payroll.read','payroll.calculate','payroll.finalize','reports.read','statutory-config.read','statutory-config.verify']),
  ('payroll-operator', ARRAY['company.read','workforce.read','workforce.write','compensation.read','compensation.write','payroll.read','payroll.calculate','reports.read','statutory-config.read']),
  ('report-reader', ARRAY['company.read','payroll.read','reports.read'])
) AS legacy(code, keys) ON legacy.code = role.code
CROSS JOIN LATERAL unnest(legacy.keys) AS permission(key)
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION app.resolve_company_authorization(
  requested_token_digest text,
  requested_company_id uuid,
  idle_extension_seconds integer
)
RETURNS TABLE (
  session_id uuid,
  user_account_id uuid,
  membership_id uuid,
  csrf_token_digest char(64),
  permission_keys text[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  IF requested_company_id IS DISTINCT FROM app.current_company_id() THEN
    RAISE EXCEPTION 'Requested company does not match transaction context'
      USING ERRCODE = '42501';
  END IF;

  IF idle_extension_seconds < 60 OR idle_extension_seconds > 86400 THEN
    RAISE EXCEPTION 'session idle extension is outside the supported range'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH refreshed_session AS (
    UPDATE app.sessions AS session
    SET last_seen_at = statement_timestamp(),
        idle_expires_at = LEAST(
          session.absolute_expires_at,
          statement_timestamp()
            + pg_catalog.make_interval(secs => idle_extension_seconds)
        ),
        version = session.version + 1
    FROM app.user_accounts AS account
    WHERE session.token_digest = requested_token_digest
      AND session.user_account_id = account.id
      AND account.status = 'active'
      AND session.revoked_at IS NULL
      AND session.idle_expires_at > statement_timestamp()
      AND session.absolute_expires_at > statement_timestamp()
    RETURNING
      session.id,
      session.user_account_id,
      session.csrf_token_digest
  )
  SELECT
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest,
    COALESCE(
      array_agg(
        DISTINCT permission.permission_key::text
        ORDER BY permission.permission_key::text
      )
        FILTER (WHERE permission.permission_key IS NOT NULL),
      ARRAY[]::text[]
    )
  FROM refreshed_session AS authenticated
  LEFT JOIN app.company_memberships AS membership
    ON membership.company_id = requested_company_id
    AND membership.user_account_id = authenticated.user_account_id
    AND membership.status = 'active'
  LEFT JOIN app.companies AS company
    ON company.id = membership.company_id
    AND company.status = 'active'
  LEFT JOIN app.membership_roles AS assignment
    ON assignment.company_id = company.id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  LEFT JOIN app.roles AS role
    ON role.company_id = assignment.company_id
    AND role.id = assignment.role_id
    AND role.status = 'active'
  LEFT JOIN app.role_permissions AS permission
    ON permission.company_id = role.company_id
    AND permission.role_id = role.id
  GROUP BY
    authenticated.id,
    authenticated.user_account_id,
    membership.id,
    authenticated.csrf_token_digest;
END
$function$;

CREATE OR REPLACE FUNCTION app.register_company_owner(
  new_user_account_id uuid,
  new_company_id uuid,
  new_membership_id uuid,
  new_role_id uuid,
  normalized_email text,
  normalized_display_name text,
  normalized_company_code text,
  normalized_company_name text,
  encoded_password_hash text,
  audit_event_id uuid,
  correlation_id text,
  ip_fingerprint text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
BEGIN
  INSERT INTO app.user_accounts (id, email, display_name)
  VALUES (new_user_account_id, normalized_email, normalized_display_name);

  INSERT INTO app.password_credentials (user_account_id, password_hash)
  VALUES (new_user_account_id, encoded_password_hash);

  INSERT INTO app.companies (id, code, name)
  VALUES (new_company_id, normalized_company_code, normalized_company_name);

  INSERT INTO app.company_memberships (
    id,
    company_id,
    user_account_id
  ) VALUES (new_membership_id, new_company_id, new_user_account_id);

  INSERT INTO app.roles (id, company_id, code, name)
  VALUES (new_role_id, new_company_id, 'owner', 'Owner');

  INSERT INTO app.membership_roles (
    company_id,
    membership_id,
    role_id,
    assigned_on
  ) VALUES (new_company_id, new_membership_id, new_role_id, CURRENT_DATE);

  INSERT INTO app.role_permissions (company_id, role_id, permission_key)
  SELECT new_company_id, new_role_id, permission.permission_key
  FROM unnest(ARRAY[
    'company.read',
    'company.update',
    'users.manage',
    'workforce.read',
    'workforce.write',
    'compensation.read',
    'compensation.write',
    'payroll.read',
    'payroll.calculate',
    'payroll.finalize',
    'reports.read',
    'statutory-config.read',
    'statutory-config.verify'
  ]) AS permission(permission_key);

  INSERT INTO app.audit_events (
    id,
    company_id,
    actor_user_account_id,
    event_type,
    outcome,
    target_type,
    target_id,
    request_id,
    source_ip_fingerprint,
    metadata
  ) VALUES (
    audit_event_id,
    new_company_id,
    new_user_account_id,
    'authentication.registration',
    'succeeded',
    'company',
    new_company_id,
    correlation_id,
    ip_fingerprint,
    '{}'::jsonb
  );
END
$function$;

CREATE OR REPLACE FUNCTION app.accept_workspace_invitation(
  requested_digest text, new_user_id uuid, new_company_id uuid,
  new_membership_id uuid, new_role_id uuid, normalized_display_name text,
  encoded_password_hash text, authenticated_digest text,
  audit_event_id uuid, correlation_id text
)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, app AS $function$
DECLARE invitation app.workspace_invitations; account_id uuid;
BEGIN
  SELECT * INTO invitation FROM app.workspace_invitations
    WHERE token_digest = requested_digest FOR UPDATE;
  IF NOT FOUND OR invitation.status <> 'pending' OR invitation.expires_at <= statement_timestamp() THEN
    RAISE EXCEPTION 'Invitation is unavailable' USING ERRCODE = '22023';
  END IF;
  SELECT id INTO account_id FROM app.user_accounts WHERE email = invitation.email;
  IF account_id IS NULL THEN
    IF encoded_password_hash IS NULL THEN
      RAISE EXCEPTION 'Account credentials are required' USING ERRCODE = '22023';
    END IF;
    PERFORM app.register_company_owner(new_user_id,new_company_id,new_membership_id,new_role_id,
      invitation.email,normalized_display_name,invitation.company_code,invitation.company_name,
      encoded_password_hash,audit_event_id,correlation_id,NULL);
  ELSE
    IF account_id <> new_user_id OR NOT EXISTS (
      SELECT 1 FROM app.sessions s JOIN app.user_accounts u ON u.id=s.user_account_id
      WHERE u.id=account_id AND u.status='active' AND s.token_digest=authenticated_digest
        AND s.revoked_at IS NULL AND s.idle_expires_at>statement_timestamp()
        AND s.absolute_expires_at>statement_timestamp()
    ) THEN
      RAISE EXCEPTION 'Authenticated account does not match invitation' USING ERRCODE='42501';
    END IF;
    INSERT INTO app.companies(id,code,name) VALUES(new_company_id,invitation.company_code,invitation.company_name);
    INSERT INTO app.company_memberships(id,company_id,user_account_id) VALUES(new_membership_id,new_company_id,account_id);
    INSERT INTO app.roles(id,company_id,code,name) VALUES(new_role_id,new_company_id,'owner','Owner');
    INSERT INTO app.membership_roles(company_id,membership_id,role_id,assigned_on)
      VALUES(new_company_id,new_membership_id,new_role_id,CURRENT_DATE);
    INSERT INTO app.role_permissions(company_id,role_id,permission_key)
      SELECT new_company_id,new_role_id,unnest(ARRAY[
        'company.read','company.update','users.manage','workforce.read','workforce.write',
        'compensation.read','compensation.write','payroll.read','payroll.calculate','payroll.finalize',
        'reports.read','statutory-config.read','statutory-config.verify'
      ]);
    INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata)
      VALUES(audit_event_id,new_company_id,account_id,'authentication.registration','succeeded','company',new_company_id,correlation_id,'{}');
  END IF;
  UPDATE app.workspace_invitations SET status='accepted',accepted_at=statement_timestamp(),
    accepted_company_id=new_company_id,accepted_by_user_id=new_user_id WHERE id=invitation.id;
  INSERT INTO app.workspace_invitation_events(id,invitation_id,action,actor)
    VALUES(gen_random_uuid(),invitation.id,'accepted',new_user_id::text);
END
$function$;

CREATE OR REPLACE FUNCTION app.inspect_company_invitation(requested_digest text)
RETURNS TABLE(company_id uuid,company_name text,email text,role_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
 SELECT i.company_id,c.name::text,i.email::text,i.role_code::text FROM app.company_invitations i
 JOIN app.companies c ON c.id=i.company_id AND c.status='active'
 JOIN app.company_memberships m ON m.company_id=i.company_id AND m.id=i.invited_by_membership_id AND m.status='active'
 WHERE i.token_digest=requested_digest AND i.status='pending' AND i.expires_at>statement_timestamp()
 AND EXISTS(SELECT 1 FROM app.membership_roles a JOIN app.roles r ON r.company_id=a.company_id AND r.id=a.role_id AND r.status='active' JOIN app.role_permissions p ON p.company_id=r.company_id AND p.role_id=r.id WHERE a.company_id=m.company_id AND a.membership_id=m.id AND a.assigned_on<=CURRENT_DATE AND p.permission_key='users.manage')
$function$;

CREATE OR REPLACE FUNCTION app.accept_company_invitation(requested_digest text,new_user_id uuid,new_display_name text,new_password_hash text,authenticated_digest text,new_membership_id uuid,new_role_id uuid,audit_id uuid,correlation_id text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
DECLARE invitation app.company_invitations; destination uuid; account_id uuid; selected_role uuid; permissions text[];
BEGIN
 SELECT i.company_id INTO destination FROM app.inspect_company_invitation(requested_digest) i;
 IF destination IS NULL THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(destination::text||':payroll',0));
 SELECT * INTO invitation FROM app.company_invitations WHERE token_digest=requested_digest FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM app.inspect_company_invitation(requested_digest)) THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 SELECT id INTO account_id FROM app.user_accounts WHERE email=invitation.email;
 IF account_id IS NULL THEN
  IF new_password_hash IS NULL THEN RAISE EXCEPTION 'Account credentials are required' USING ERRCODE='22023'; END IF;
  INSERT INTO app.user_accounts(id,email,display_name) VALUES(new_user_id,invitation.email,new_display_name);
  INSERT INTO app.password_credentials(user_account_id,password_hash) VALUES(new_user_id,new_password_hash);
  account_id:=new_user_id;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM app.sessions s JOIN app.user_accounts u ON u.id=s.user_account_id AND u.status='active' WHERE s.user_account_id=account_id AND s.token_digest=authenticated_digest AND s.revoked_at IS NULL AND s.idle_expires_at>statement_timestamp() AND s.absolute_expires_at>statement_timestamp()) THEN
   RAISE EXCEPTION 'Authenticated account does not match invitation' USING ERRCODE='42501';
  END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM app.company_memberships WHERE company_id=destination AND user_account_id=account_id) THEN RAISE EXCEPTION 'Account already has a company membership; manage its access from Team' USING ERRCODE='23505'; END IF;
 INSERT INTO app.roles(id,company_id,code,name) VALUES(new_role_id,destination,invitation.role_code,CASE invitation.role_code WHEN 'payroll-operator' THEN 'Payroll operator' WHEN 'payroll-reviewer' THEN 'Payroll reviewer' ELSE 'Report reader' END) ON CONFLICT(company_id,code) DO NOTHING;
 SELECT id INTO selected_role FROM app.roles WHERE company_id=destination AND code=invitation.role_code;
 permissions:=CASE invitation.role_code
 WHEN 'payroll-operator' THEN ARRAY['company.read','workforce.read','workforce.write','compensation.read','compensation.write','payroll.read','payroll.calculate','reports.read','statutory-config.read']
 WHEN 'payroll-reviewer' THEN ARRAY['company.read','workforce.read','compensation.read','payroll.read','payroll.finalize','reports.read','statutory-config.read']
 ELSE ARRAY['company.read','payroll.read','reports.read'] END;
 IF EXISTS(SELECT 1 FROM app.role_permissions WHERE company_id=destination AND role_id=selected_role AND NOT(permission_key=ANY(permissions))) THEN RAISE EXCEPTION 'Role conflicts with invitation permissions' USING ERRCODE='22023'; END IF;
 INSERT INTO app.role_permissions(company_id,role_id,permission_key) SELECT destination,selected_role,unnest(permissions) ON CONFLICT DO NOTHING;
 INSERT INTO app.company_memberships(id,company_id,user_account_id) VALUES(new_membership_id,destination,account_id);
 INSERT INTO app.membership_roles(company_id,membership_id,role_id,assigned_on) VALUES(destination,new_membership_id,selected_role,CURRENT_DATE);
 UPDATE app.company_invitations SET status='accepted',accepted_by_user_id=account_id,version=version+1,updated_at=statement_timestamp() WHERE id=invitation.id;
 INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata) VALUES(audit_id,destination,account_id,'team.invitation-accepted','succeeded','membership',new_membership_id,correlation_id,jsonb_build_object('role',invitation.role_code));
 RETURN account_id;
END
$function$;

DROP TABLE app.standard_role_permissions;
DROP TABLE app.standard_roles;
DROP TABLE app.permission_catalogue;
