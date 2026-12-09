-- Up Migration
-- ADR 0026: who to tell about a leave request. An employee's session cannot
-- read other members' roles, so, as for profile changes, a reviewed
-- security-definer function returns the active members who may approve this
-- employee's leave: they hold leave.approve, are not the caller and are not
-- the employee. It returns membership ids only, and only to a caller who may
-- request leave or approve it.
--
-- Grants: revoked from PUBLIC, executable by the runtime role only.

CREATE FUNCTION app.leave_approvers(requested_employee uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $function$
  SELECT DISTINCT membership.id
  FROM app.company_memberships AS membership
  JOIN app.membership_roles AS assignment
    ON assignment.company_id = membership.company_id
    AND assignment.membership_id = membership.id
    AND assignment.assigned_on <= CURRENT_DATE
  JOIN app.roles AS role
    ON role.company_id = assignment.company_id AND role.id = assignment.role_id AND role.status = 'active'
  WHERE app.current_company_id() IS NOT NULL
    AND (app.has_permission('self.leave.request') OR app.has_permission('leave.approve'))
    AND membership.company_id = app.current_company_id()
    AND membership.status = 'active'
    AND membership.id IS DISTINCT FROM app.current_membership_id()
    AND membership.employee_id IS DISTINCT FROM requested_employee
    AND EXISTS (
      SELECT 1 FROM app.standard_role_permissions AS p
      WHERE p.role_code = role.code AND p.permission_key = 'leave.approve')
$function$;
REVOKE ALL ON FUNCTION app.leave_approvers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.leave_approvers(uuid) TO zampayroll_app;

-- Down Migration
DROP FUNCTION app.leave_approvers(uuid);
