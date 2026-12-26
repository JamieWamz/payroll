import { randomUUID } from 'node:crypto';

import type { TenantTransaction } from '../infrastructure/database.js';
import {
  createAuditEventDraft,
  type AuditMetadata,
  type AuthorizationPrincipal,
} from '../modules/identity-access/security/index.js';

/**
 * Every event type the API appends from TypeScript. Events appended inside
 * security-definer functions (sign-in, two-step, password reset, role
 * changes, email failures) are listed in docs/architecture.md.
 */
export const auditEventTypes = [
  'bank-payment.format-submitted',
  'bank-payment.template-bank-tested',
  'bank-payment.template-retired',
  'bank-payment.template-saved',
  'billing.document-downloaded',
  'company.profile-updated',
  'compensation.component-created',
  'compensation.component-ended',
  'compensation.salary-created',
  'compensation.salary-ended',
  'employee.contact-details-viewed',
  'employee.data-exported',
  'employee.document-acknowledged',
  'employee.document-downloaded',
  'employee.document-removed',
  'employee.document-uploaded',
  'employee.profile-change-approved',
  'employee.profile-change-rejected',
  'employee.profile-change-requested',
  'employee.profile-change-withdrawn',
  'employee.sensitive-viewed',
  'gratuity-policy.created',
  'gratuity-policy.ended',
  'leave.adjusted',
  'leave.approved',
  'leave.cancelled',
  'leave.rejected',
  'leave.requested',
  'leave.type-created',
  'leave.type-updated',
  'leave.withdrawn',
  'operations.export-preview-generated',
  'operations.fnb-preview-generated',
  'operations.settings-created',
  'payroll.comparison-downloaded',
  'payroll.comparison-updated',
  'payroll.comparison-uploaded',
  'payroll.details-updated',
  'payroll.pay-input-added',
  'payroll.pay-input-removed',
  'payroll.payslip-notices-resent',
  'payroll.document-downloaded',
  'payroll.filing-recorded',
  'payroll.layout-saved',
  'payroll.layout-stopped',
  'payroll.run-approved',
  'payroll.run-calculated',
  'payroll.run-finalized',
  'payroll.run-reversed',
  'payroll.period-created',
  'payroll.policy-updated',
  'payroll.run-cancelled',
  'payroll.run-created',
  'statutory-configuration.draft-created',
  'statutory-configuration.retired',
  'statutory-configuration.verified',
  'team.employee-invited',
  'team.invitation-created',
  'team.invitation-revoked',
  'team.member-access-limited',
  'team.member-access-unlimited',
  'team.member-active',
  'team.member-suspended',
  'workforce.employee-created',
  'workforce.employee-import-cancelled',
  'workforce.employee-import-committed',
  'workforce.employee-import-reverted',
  'workforce.employee-import-updated',
  'workforce.employee-import-uploaded',
  'workforce.employee-imported',
  'workforce.employee-updated',
  'workforce.employment-created',
  'workforce.employment-ended',
] as const;
export type AuditEventType = (typeof auditEventTypes)[number];

export async function appendSuccessfulAuditEvent(
  transaction: TenantTransaction,
  principal: Readonly<AuthorizationPrincipal>,
  requestId: string,
  event: {
    eventType: AuditEventType;
    targetId: string;
    targetType: string;
    /** Small flat facts only: never values of personal or secret fields. */
    metadata?: AuditMetadata;
  },
): Promise<void> {
  const draft = createAuditEventDraft({
    actorUserAccountId: principal.userAccountId,
    companyId: principal.companyId,
    eventType: event.eventType,
    id: randomUUID(),
    metadata: event.metadata ?? {},
    outcome: 'succeeded',
    requestId,
    targetId: event.targetId,
    targetType: event.targetType,
  });
  await transaction.query(
    `SELECT app.append_audit_event(
       $1, $2, $3, $4, 'succeeded', $5, $6, $7, NULL, $8::jsonb
     )`,
    [
      draft.id,
      principal.companyId,
      principal.userAccountId,
      draft.eventType,
      draft.targetType,
      draft.targetId,
      requestId,
      JSON.stringify(draft.metadata),
    ],
  );
}
