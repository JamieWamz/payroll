import { randomUUID } from 'node:crypto';

import type { TenantTransaction } from '../../infrastructure/database.js';
import type { Permission } from '../identity-access/domain/rbac.js';

export const notificationKinds = [
  'payroll.approved',
  'payroll.finalized',
  'profile.change-requested',
  'profile.change-approved',
  'profile.change-rejected',
  'leave.requested',
  'leave.approved',
  'leave.rejected',
  'leave.cancelled',
  'payslip.ready',
  'document.shared',
  'billing.invoice-issued',
  'billing.payment-received',
] as const;
export type NotificationKind = (typeof notificationKinds)[number];

/**
 * Records in-app notifications inside the caller's transaction. Params are
 * small flat strings that never hold secrets or personal identifiers.
 */
export async function notifyMembers(
  transaction: TenantTransaction,
  kind: NotificationKind,
  recipientMembershipIds: readonly string[],
  params: Readonly<Record<string, string>> = {},
): Promise<void> {
  for (const membershipId of new Set(recipientMembershipIds)) {
    await transaction.query(
      `INSERT INTO app.notifications (id, company_id, recipient_membership_id, kind, params)
       VALUES ($1, app.current_company_id(), $2, $3, $4::jsonb)`,
      [randomUUID(), membershipId, kind, JSON.stringify(params)],
    );
  }
}

/** Active members holding a permission, apart from the person acting. */
export async function membersWithPermission(
  transaction: TenantTransaction,
  permission: Permission,
  exceptMembershipId: string,
): Promise<string[]> {
  const result = await transaction.query<{ id: string }>(
    `SELECT DISTINCT membership.id
     FROM app.company_memberships AS membership
     JOIN app.membership_roles AS assignment
       ON assignment.company_id = membership.company_id
       AND assignment.membership_id = membership.id
       AND assignment.assigned_on <= CURRENT_DATE
     JOIN app.roles AS role
       ON role.company_id = assignment.company_id
       AND role.id = assignment.role_id
       AND role.status = 'active'
     JOIN app.standard_role_permissions AS permission
       ON permission.role_code = role.code
     WHERE membership.company_id = app.current_company_id()
       AND membership.status = 'active'
       AND (membership.access_expires_at IS NULL
            OR membership.access_expires_at > statement_timestamp())
       AND membership.id <> $2
       AND permission.permission_key = $1`,
    [permission, exceptMembershipId],
  );
  return result.rows.map((row) => row.id);
}
