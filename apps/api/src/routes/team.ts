import { randomUUID } from 'node:crypto';
import rateLimit from '@fastify/rate-limit';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Database } from '../infrastructure/database.js';
import type { Environment } from '../config/environment.js';
import { createUserAccount } from '../modules/identity-access/domain/index.js';
import {
  createOpaqueSecurityToken,
  digestSecurityToken,
  type OpaqueSecurityToken,
} from '../modules/identity-access/security/index.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';
import { parse } from './payroll-runs.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { ApiError } from './api-error.js';
import type { DataKeyring } from '../shared/security/data-encryption.js';
import { enqueueEmail } from '../modules/notifications/outbox.js';
import type { TenantTransaction } from '../infrastructure/database.js';
import type { AuthorizationPrincipal } from '../modules/identity-access/security/index.js';
import {
  canGrantRole,
  invitableStaffRoles,
  isRoleCode,
  roleCodes,
  standardRoles,
  type StandardRoleCode,
} from '../modules/identity-access/domain/rbac.js';

const adminGrantMessage =
  'Only an Owner can grant or remove Owner and Administrator access.';

function rolesNeedingOwner(roles: readonly string[]): boolean {
  return roles.some(
    (role) =>
      isRoleCode(role) &&
      standardRoles[role].grantPermission === 'users.manage-admins',
  );
}
const companyParams = z.object({ companyId: z.uuid() });
/** Creating or revoking invitations: per client, per minute. */
const invitationRateLimit = { max: 10, timeWindow: '1 minute' };

/** Today's calendar date in Lusaka (UTC+2, no daylight saving). */
function lusakaToday(): string {
  return new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10);
}
function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
/** ADR 0032: time-limited members cannot invite or change access limits. */
async function refuseTimeLimitedActor(
  tx: TenantTransaction,
  membershipId: string,
): Promise<void> {
  const limited = (
    await tx.query<{ limited: boolean }>(
      `SELECT access_expires_at IS NOT NULL AS limited FROM app.company_memberships
       WHERE company_id = app.current_company_id() AND id = $1`,
      [membershipId],
    )
  ).rows[0]?.limited;
  if (limited)
    throw new ApiError(
      403,
      'Your access is temporary, so you cannot invite people or change access limits. Ask the Owner.',
    );
}

export const teamRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
}> = async (app, options) => {
  await app.register(rateLimit, { global: false });
  app.get(
    '/companies/:companyId/access',
    { config: { permission: 'self.profile.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const access = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'self.profile.view',
        },
        async (_tx, principal) => ({
          permissions: principal.permissionIdentifiers,
        }),
      );
      return reply.header('cache-control', 'no-store').send(access);
    },
  );
  app.get(
    '/companies/:companyId/team',
    { config: { permission: 'users.manage' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'users.manage',
        },
        async (tx, principal) => ({
          currentMembershipId: principal.membershipId,
          members: (
            await tx.query(
              `SELECT t.id, t.display_name AS "displayName", t.email, t.status, t.version::int,
                      t.role_codes AS roles, m.access_expires_at AS "accessExpiresAt"
               FROM app.list_company_team() AS t
               LEFT JOIN app.company_memberships AS m
                 ON m.company_id = app.current_company_id() AND m.id = t.id
               ORDER BY t.display_name, t.id`,
            )
          ).rows,
          invitations: (
            await tx.query(
              `SELECT id,email,role_code AS role,CASE WHEN status='pending' AND expires_at<=statement_timestamp() THEN 'expired' ELSE status END AS status,expires_at AS "expiresAt",version FROM app.company_invitations WHERE company_id=app.current_company_id() ORDER BY created_at DESC,id LIMIT 100`,
            )
          ).rows,
        }),
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
  app.post(
    '/companies/:companyId/team/invitations',
    { config: { permission: 'users.manage', rateLimit: invitationRateLimit } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const body = parse(
        z
          .object({
            email: z.string().max(254),
            role: z.enum(invitableStaffRoles),
          })
          .strict(),
        request.body,
      );
      const email = createUserAccount({
        id: randomUUID(),
        email: body.email,
        displayName: 'Invitation',
      }).email;
      const token = createOpaqueSecurityToken();
      const invitation = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'users.manage',
          requireCsrf: true,
        },
        async (tx, principal) => {
          await refuseTimeLimitedActor(tx, principal.membershipId);
          if (!canGrantRole(principal.permissionIdentifiers, body.role))
            throw new ApiError(403, adminGrantMessage);
          return createInvitation(tx, principal, options.keyring, request.id, {
            email,
            role: body.role,
            token,
          });
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .status(201)
        .send({ ...invitation, token });
    },
  );
  app.post(
    '/companies/:companyId/team/invitations/:id/revoke',
    { config: { permission: 'users.manage', rateLimit: invitationRateLimit } },
    async (request, reply) => {
      const { companyId, id } = parse(
        companyParams.extend({ id: z.uuid() }),
        request.params,
      );
      const { expectedVersion } = parse(
        z.object({ expectedVersion: z.number().int().positive() }).strict(),
        request.body,
      );
      await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'users.manage',
          requireCsrf: true,
        },
        async (tx, principal) => {
          const pending = (
            await tx.query<{ role: string }>(
              'SELECT role_code AS role FROM app.company_invitations WHERE company_id=app.current_company_id() AND id=$1',
              [id],
            )
          ).rows[0];
          if (
            pending &&
            isRoleCode(pending.role) &&
            !canGrantRole(principal.permissionIdentifiers, pending.role)
          )
            throw new ApiError(403, adminGrantMessage);
          const result = await tx.query(
            "UPDATE app.company_invitations SET status='revoked',version=version+1,updated_at=statement_timestamp() WHERE company_id=app.current_company_id() AND id=$1 AND status='pending' AND version=$2 RETURNING id",
            [id, expectedVersion],
          );
          if (!result.rows.length)
            throw new ApiError(
              409,
              'Invitation has changed or is no longer pending. Refresh the team list.',
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'team.invitation-revoked',
            targetType: 'invitation',
            targetId: id,
          });
        },
      );
      return reply.status(204).send();
    },
  );
  app.patch(
    '/companies/:companyId/team/members/:id',
    { config: { permission: 'users.manage' } },
    async (request, reply) => {
      const { companyId, id } = parse(
        companyParams.extend({ id: z.uuid() }),
        request.params,
      );
      const body = parse(
        z
          .object({
            expectedVersion: z.number().int().positive(),
            status: z.enum(['active', 'suspended']).optional(),
            // ADR 0032: temporary access ends at the start of this day
            // (Lusaka time), at most 30 days ahead; null removes the limit.
            accessEndsOn: z
              .string()
              .regex(/^\d{4}-\d{2}-\d{2}$/u)
              .nullable()
              .optional(),
          })
          .strict()
          .refine(
            (b) => b.status !== undefined || b.accessEndsOn !== undefined,
            { message: 'Nothing to change' },
          ),
        request.body,
      );
      await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'users.manage',
          requireCsrf: true,
        },
        async (tx, principal) => {
          const member = (
            await tx.query<{ roles: string[] }>(
              'SELECT role_codes AS roles FROM app.list_company_team() WHERE id=$1',
              [id],
            )
          ).rows[0];
          if (!member) throw new ApiError(404, 'Team member not found.');
          if (id === principal.membershipId || member.roles.includes('owner'))
            throw new ApiError(
              409,
              'Owner and self access cannot be changed here.',
            );
          if (
            rolesNeedingOwner(member.roles) &&
            !(principal.permissionIdentifiers as readonly string[]).includes(
              'users.manage-admins',
            )
          )
            throw new ApiError(403, adminGrantMessage);
          let accessExpiresAt: string | null | undefined;
          if (body.accessEndsOn !== undefined) {
            // ADR 0032: someone whose own access is time-limited cannot
            // change anyone's limit (review fix).
            await refuseTimeLimitedActor(tx, principal.membershipId);
          }
          if (body.accessEndsOn !== undefined && body.accessEndsOn !== null) {
            const today = lusakaToday();
            const real =
              new Date(`${body.accessEndsOn}T00:00:00Z`)
                .toISOString()
                .slice(0, 10) === body.accessEndsOn;
            if (
              !real ||
              body.accessEndsOn <= today ||
              body.accessEndsOn > addDays(today, 30)
            )
              throw new ApiError(
                400,
                'Temporary access must end between tomorrow and 30 days from today.',
              );
            accessExpiresAt = new Date(
              `${body.accessEndsOn}T00:00:00+02:00`,
            ).toISOString();
          } else accessExpiresAt = body.accessEndsOn;
          const updated = await tx.query(
            `UPDATE app.company_memberships
             SET status = COALESCE($1, status),
                 access_expires_at = CASE WHEN $4::boolean THEN $5::timestamptz ELSE access_expires_at END,
                 version = version + 1, updated_at = statement_timestamp()
             WHERE company_id = app.current_company_id() AND id = $2 AND version = $3 RETURNING id`,
            [
              body.status ?? null,
              id,
              body.expectedVersion,
              accessExpiresAt !== undefined,
              accessExpiresAt ?? null,
            ],
          );
          if (!updated.rows.length)
            throw new ApiError(
              409,
              'Membership has changed. Refresh the team list.',
            );
          if (body.status)
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: `team.member-${body.status}`,
              targetType: 'membership',
              targetId: id,
            });
          if (accessExpiresAt !== undefined)
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType:
                accessExpiresAt === null
                  ? 'team.member-access-unlimited'
                  : 'team.member-access-limited',
              targetType: 'membership',
              targetId: id,
              ...(body.accessEndsOn
                ? { metadata: { ends_on: body.accessEndsOn } }
                : {}),
            });
        },
      );
      return reply.status(204).send();
    },
  );
  app.put(
    '/companies/:companyId/team/members/:id/role',
    { config: { permission: 'users.manage' } },
    async (request, reply) => {
      const { companyId, id } = parse(
        companyParams.extend({ id: z.uuid() }),
        request.params,
      );
      const body = parse(
        z
          .object({
            expectedVersion: z.number().int().positive(),
            role: z.enum(roleCodes),
          })
          .strict(),
        request.body,
      );
      await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'users.manage',
          requireCsrf: true,
        },
        async (tx, principal) => {
          const member = (
            await tx.query<{ roles: string[] }>(
              'SELECT role_codes AS roles FROM app.list_company_team() WHERE id=$1',
              [id],
            )
          ).rows[0];
          if (!member) throw new ApiError(404, 'Team member not found.');
          if (id === principal.membershipId)
            throw new ApiError(409, 'You cannot change your own role.');
          if (
            !canGrantRole(principal.permissionIdentifiers, body.role) ||
            (rolesNeedingOwner(member.roles) &&
              !(principal.permissionIdentifiers as readonly string[]).includes(
                'users.manage-admins',
              ))
          )
            throw new ApiError(403, adminGrantMessage);
          try {
            await tx.query(
              'SELECT app.change_membership_role($1,$2,$3,$4,$5,$6,$7)',
              [
                id,
                body.expectedVersion,
                body.role,
                principal.membershipId,
                randomUUID(),
                randomUUID(),
                request.id,
              ],
            );
          } catch (error) {
            const code = (error as { code?: unknown }).code;
            if (code === '40001')
              throw new ApiError(
                409,
                'Membership has changed. Refresh the team list.',
              );
            if (code === '22023')
              throw new ApiError(409, (error as Error).message + '.');
            if (code === '42501') throw new ApiError(403, adminGrantMessage);
            throw error;
          }
        },
      );
      return reply.status(204).send();
    },
  );
  app.post(
    '/companies/:companyId/employees/:employeeId/invitations',
    {
      config: { permission: 'employee.invite', rateLimit: invitationRateLimit },
    },
    async (request, reply) => {
      const { companyId, employeeId } = parse(
        companyParams.extend({ employeeId: z.uuid() }),
        request.params,
      );
      const body = parse(
        z.object({ email: z.string().max(254) }).strict(),
        request.body,
      );
      const email = createUserAccount({
        id: randomUUID(),
        email: body.email,
        displayName: 'Invitation',
      }).email;
      const token = createOpaqueSecurityToken();
      const invitation = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'employee.invite',
          requireCsrf: true,
        },
        async (tx, principal) => {
          const employee = (
            await tx.query<{ status: string; linked: boolean }>(
              `SELECT e.status, EXISTS (
                 SELECT 1 FROM app.company_memberships m
                 WHERE m.company_id = e.company_id AND m.employee_id = e.id
               ) AS linked
               FROM app.employees e
               WHERE e.company_id = app.current_company_id() AND e.id = $1`,
              [employeeId],
            )
          ).rows[0];
          if (!employee) throw new ApiError(404, 'Employee not found.');
          if (employee.status !== 'active')
            throw new ApiError(
              409,
              'Only active employees can be invited to self-service.',
            );
          if (employee.linked)
            throw new ApiError(409, 'This employee already has a login.');
          return createInvitation(tx, principal, options.keyring, request.id, {
            email,
            role: 'employee',
            token,
            employeeId,
          });
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .status(201)
        .send({ ...invitation, token });
    },
  );
};

async function createInvitation(
  tx: TenantTransaction,
  principal: Readonly<AuthorizationPrincipal>,
  keyring: DataKeyring,
  requestId: string,
  invitation: {
    email: string;
    role: StandardRoleCode;
    token: OpaqueSecurityToken;
    employeeId?: string;
  },
): Promise<{ id: string; expiresAt: string }> {
  if (
    (
      await tx.query('SELECT 1 FROM app.list_company_team() WHERE email=$1', [
        invitation.email,
      ])
    ).rows.length
  )
    throw new ApiError(
      409,
      'This account already belongs to the company. Manage its access below.',
    );
  if (
    (
      await tx.query(
        "SELECT 1 FROM app.company_invitations WHERE company_id=app.current_company_id() AND (email=$1 OR employee_id=$2) AND status='pending' AND expires_at>statement_timestamp()",
        [invitation.email, invitation.employeeId ?? null],
      )
    ).rows.length
  )
    throw new ApiError(
      409,
      'An active invitation already exists. Revoke it before creating a replacement.',
    );
  const id = randomUUID();
  const result = (
    await tx.query<{ id: string; expiresAt: string }>(
      'INSERT INTO app.company_invitations(id,company_id,email,role_code,token_digest,invited_by_membership_id,employee_id,expires_at) VALUES($1,app.current_company_id(),$2,$3,$4,$5,$6,statement_timestamp()+interval \'48 hours\') RETURNING id,expires_at AS "expiresAt"',
      [
        id,
        invitation.email,
        invitation.role,
        digestSecurityToken(invitation.token),
        principal.membershipId,
        invitation.employeeId ?? null,
      ],
    )
  ).rows[0]!;
  const company = (
    await tx.query<{ name: string }>(
      'SELECT name FROM app.companies WHERE id = app.current_company_id()',
    )
  ).rows[0];
  await enqueueEmail(tx, keyring, {
    companyId: principal.companyId,
    to: invitation.email,
    template: 'invitation',
    params: {
      companyName: company?.name ?? 'Your company',
      roleName: standardRoles[invitation.role].name,
      ...(invitation.employeeId ? { employeeInvitation: 'true' } : {}),
    },
    secret: invitation.token,
  });
  await appendSuccessfulAuditEvent(tx, principal, requestId, {
    eventType: invitation.employeeId
      ? 'team.employee-invited'
      : 'team.invitation-created',
    targetType: 'invitation',
    targetId: id,
  });
  return result;
}
