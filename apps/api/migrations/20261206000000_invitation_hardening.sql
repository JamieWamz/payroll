-- Up Migration
-- Hardens company and employee invitations (security review, 30 November 2026):
-- * Invitations created from now on last at most 48 hours. Existing rows keep
--   their expiry, so the CHECK is NOT VALID; it still applies to new rows.
-- * An employee invitation is accepted only with the employee number the
--   employer assigned. Five wrong numbers make the invitation unusable.
-- * The database itself refuses an invitation for a role the inviter may not
--   grant, or whose permissions the inviter doesn't hold.

ALTER TABLE app.company_invitations
  ADD COLUMN failed_number_attempts smallint NOT NULL DEFAULT 0,
  ADD CONSTRAINT company_invitations_failed_number_attempts_check
    CHECK (failed_number_attempts BETWEEN 0 AND 5),
  ADD CONSTRAINT company_invitations_lifetime_check
    CHECK (expires_at <= created_at + interval '48 hours') NOT VALID;

CREATE FUNCTION app.can_grant_role(requested_role text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, app
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM app.standard_roles AS role
    WHERE role.code = requested_role
      AND app.has_permission(role.grant_permission)
  ) AND NOT EXISTS (
    SELECT 1 FROM app.standard_role_permissions AS granted
    WHERE granted.role_code = requested_role
      AND NOT app.has_permission(granted.permission_key)
  )
$function$;
REVOKE ALL ON FUNCTION app.can_grant_role(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.can_grant_role(text) TO zampayroll_app;

DROP POLICY company_invitations_access_scope ON app.company_invitations;
CREATE POLICY company_invitations_access_scope ON app.company_invitations
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK (app.can_grant_role(role_code));

CREATE OR REPLACE FUNCTION app.inspect_company_invitation(requested_digest text)
RETURNS TABLE(company_id uuid,company_name text,email text,role_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
 SELECT i.company_id,c.name::text,i.email::text,i.role_code::text FROM app.company_invitations i
 JOIN app.companies c ON c.id=i.company_id AND c.status='active'
 JOIN app.company_memberships m ON m.company_id=i.company_id AND m.id=i.invited_by_membership_id AND m.status='active'
 JOIN app.standard_roles invited ON invited.code=i.role_code
 WHERE i.token_digest=requested_digest AND i.status='pending' AND i.expires_at>statement_timestamp()
 AND i.failed_number_attempts < 5
 AND (i.employee_id IS NULL OR (
  EXISTS(SELECT 1 FROM app.employees e WHERE e.company_id=i.company_id AND e.id=i.employee_id AND e.status='active')
  AND NOT EXISTS(SELECT 1 FROM app.company_memberships linked WHERE linked.company_id=i.company_id AND linked.employee_id=i.employee_id)))
 AND EXISTS(
  SELECT 1 FROM app.membership_roles a
  JOIN app.roles r ON r.company_id=a.company_id AND r.id=a.role_id AND r.status='active'
  JOIN app.standard_role_permissions p ON p.role_code=r.code
  WHERE a.company_id=m.company_id AND a.membership_id=m.id AND a.assigned_on<=CURRENT_DATE
   AND p.permission_key=invited.grant_permission)
$function$;

-- Checks the employee number for an employee invitation before acceptance,
-- in its own transaction so that a wrong guess is counted even though the
-- request then fails. Returns true for a valid invitation that needs no
-- number. Every false answer looks the same to the caller.
CREATE FUNCTION app.check_invitation_employee_number(requested_digest text, supplied_employee_number text, audit_id uuid, correlation_id text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
DECLARE invitation app.company_invitations; matched boolean;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM app.inspect_company_invitation(requested_digest)) THEN RETURN false; END IF;
 SELECT * INTO invitation FROM app.company_invitations WHERE token_digest=requested_digest FOR UPDATE;
 IF invitation.employee_id IS NULL THEN RETURN true; END IF;
 IF invitation.failed_number_attempts >= 5 THEN RETURN false; END IF;
 IF btrim(COALESCE(supplied_employee_number,'')) = '' THEN RETURN false; END IF;
 SELECT lower(btrim(e.employee_number))=lower(btrim(supplied_employee_number)) INTO matched
  FROM app.employees e WHERE e.company_id=invitation.company_id AND e.id=invitation.employee_id;
 IF matched THEN RETURN true; END IF;
 UPDATE app.company_invitations
  SET failed_number_attempts=failed_number_attempts+1, version=version+1, updated_at=statement_timestamp()
  WHERE id=invitation.id;
 INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata)
  VALUES(audit_id,invitation.company_id,NULL,'team.invitation-number-rejected','denied','invitation',invitation.id,correlation_id,
   jsonb_build_object('attempts',invitation.failed_number_attempts+1));
 RETURN false;
END
$function$;
REVOKE ALL ON FUNCTION app.check_invitation_employee_number(text,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.check_invitation_employee_number(text,text,uuid,text) TO zampayroll_app;

DROP FUNCTION app.accept_company_invitation(text,uuid,text,text,text,uuid,uuid,uuid,text);
CREATE FUNCTION app.accept_company_invitation(requested_digest text,new_user_id uuid,new_display_name text,new_password_hash text,authenticated_digest text,new_membership_id uuid,new_role_id uuid,audit_id uuid,correlation_id text,supplied_employee_number text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
DECLARE invitation app.company_invitations; destination uuid; account_id uuid; selected_role uuid;
BEGIN
 SELECT i.company_id INTO destination FROM app.inspect_company_invitation(requested_digest) i;
 IF destination IS NULL THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(destination::text||':payroll',0));
 SELECT * INTO invitation FROM app.company_invitations WHERE token_digest=requested_digest FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM app.inspect_company_invitation(requested_digest)) THEN RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023'; END IF;
 IF invitation.employee_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM app.employees e WHERE e.company_id=invitation.company_id AND e.id=invitation.employee_id
   AND lower(btrim(e.employee_number))=lower(btrim(COALESCE(supplied_employee_number,'')))) THEN
  RAISE EXCEPTION 'Invitation is invalid or expired' USING ERRCODE='22023';
 END IF;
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
 INSERT INTO app.company_memberships(id,company_id,user_account_id,employee_id) VALUES(new_membership_id,destination,account_id,invitation.employee_id);
 INSERT INTO app.membership_roles(company_id,membership_id,role_id,assigned_on) VALUES(destination,new_membership_id,selected_role,CURRENT_DATE);
 UPDATE app.company_invitations SET status='accepted',accepted_by_user_id=account_id,version=version+1,updated_at=statement_timestamp() WHERE id=invitation.id;
 INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata) VALUES(audit_id,destination,account_id,'team.invitation-accepted','succeeded','membership',new_membership_id,correlation_id,jsonb_build_object('role',invitation.role_code));
 RETURN account_id;
END
$function$;
REVOKE ALL ON FUNCTION app.accept_company_invitation(text,uuid,text,text,text,uuid,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_company_invitation(text,uuid,text,text,text,uuid,uuid,uuid,text,text) TO zampayroll_app;

-- Down Migration
DROP FUNCTION app.accept_company_invitation(text,uuid,text,text,text,uuid,uuid,uuid,text,text);
CREATE FUNCTION app.accept_company_invitation(requested_digest text,new_user_id uuid,new_display_name text,new_password_hash text,authenticated_digest text,new_membership_id uuid,new_role_id uuid,audit_id uuid,correlation_id text)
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
 INSERT INTO app.company_memberships(id,company_id,user_account_id,employee_id) VALUES(new_membership_id,destination,account_id,invitation.employee_id);
 INSERT INTO app.membership_roles(company_id,membership_id,role_id,assigned_on) VALUES(destination,new_membership_id,selected_role,CURRENT_DATE);
 UPDATE app.company_invitations SET status='accepted',accepted_by_user_id=account_id,version=version+1,updated_at=statement_timestamp() WHERE id=invitation.id;
 INSERT INTO app.audit_events(id,company_id,actor_user_account_id,event_type,outcome,target_type,target_id,request_id,metadata) VALUES(audit_id,destination,account_id,'team.invitation-accepted','succeeded','membership',new_membership_id,correlation_id,jsonb_build_object('role',invitation.role_code));
 RETURN account_id;
END
$function$;
REVOKE ALL ON FUNCTION app.accept_company_invitation(text,uuid,text,text,text,uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_company_invitation(text,uuid,text,text,text,uuid,uuid,uuid,text) TO zampayroll_app;

DROP FUNCTION app.check_invitation_employee_number(text,text,uuid,text);

CREATE OR REPLACE FUNCTION app.inspect_company_invitation(requested_digest text)
RETURNS TABLE(company_id uuid,company_name text,email text,role_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $function$
 SELECT i.company_id,c.name::text,i.email::text,i.role_code::text FROM app.company_invitations i
 JOIN app.companies c ON c.id=i.company_id AND c.status='active'
 JOIN app.company_memberships m ON m.company_id=i.company_id AND m.id=i.invited_by_membership_id AND m.status='active'
 JOIN app.standard_roles invited ON invited.code=i.role_code
 WHERE i.token_digest=requested_digest AND i.status='pending' AND i.expires_at>statement_timestamp()
 AND (i.employee_id IS NULL OR (
  EXISTS(SELECT 1 FROM app.employees e WHERE e.company_id=i.company_id AND e.id=i.employee_id AND e.status='active')
  AND NOT EXISTS(SELECT 1 FROM app.company_memberships linked WHERE linked.company_id=i.company_id AND linked.employee_id=i.employee_id)))
 AND EXISTS(
  SELECT 1 FROM app.membership_roles a
  JOIN app.roles r ON r.company_id=a.company_id AND r.id=a.role_id AND r.status='active'
  JOIN app.standard_role_permissions p ON p.role_code=r.code
  WHERE a.company_id=m.company_id AND a.membership_id=m.id AND a.assigned_on<=CURRENT_DATE
   AND p.permission_key=invited.grant_permission)
$function$;

DROP POLICY company_invitations_access_scope ON app.company_invitations;
CREATE POLICY company_invitations_access_scope ON app.company_invitations
  AS RESTRICTIVE FOR ALL TO zampayroll_app
  USING ((SELECT app.has_permission('company.view')))
  WITH CHECK ((SELECT app.has_permission('users.manage')) OR (SELECT app.has_permission('employee.invite')));

DROP FUNCTION app.can_grant_role(text);

ALTER TABLE app.company_invitations
  DROP CONSTRAINT company_invitations_lifetime_check,
  DROP CONSTRAINT company_invitations_failed_number_attempts_check,
  DROP COLUMN failed_number_attempts;
