import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import type { Permission } from '../modules/identity-access/domain/rbac.js';
import type { AuthorizationPrincipal } from '../modules/identity-access/security/index.js';
import {
  accruedHalfDays,
  formatDays,
  leaveBalance,
  parseDays,
  requestHalfDays,
  type LeaveAccrual,
} from '../modules/leave/domain/leave.js';
import { notifyMembers } from '../modules/notifications/notifications.js';
import { DomainError } from '../shared/domain/domain-error.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

/**
 * Leave (ADR 0026): company leave types, employee requests from My Work,
 * approval by someone with leave.approve who is not the employee, HR
 * adjustments and balances. Amounts are half-days on the wire as "2.5".
 */
const company = z.object({ companyId: z.uuid() });
const typeParams = company.extend({ typeId: z.uuid() });
const requestParams = company.extend({ requestId: z.uuid() });
const employeeParams = company.extend({ employeeId: z.uuid() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const yearQuery = z
  .object({ year: z.coerce.number().int().min(2000).max(2100).optional() })
  .strict();
const daysText = z.string().trim().max(8);
const typeBody = z
  .object({
    code: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.string().regex(/^[A-Z][A-Z0-9_-]{0,31}$/u)),
    name: z.string().trim().min(1).max(80),
    paid: z.boolean(),
    entitlementDays: daysText.nullable(),
    accrual: z.enum(['yearly', 'monthly']).default('yearly'),
  })
  .strict();
const noLinkedEmployee =
  'Your login is not linked to an employee record. Ask HR to link it.';
/** Requests per member in 24 hours (each notifies approvers). */
const requestsPerDay = 20;

interface TypeRow {
  id: string;
  code: string;
  name: string;
  paid: boolean;
  entitlementHalfDays: number | null;
  accrual: LeaveAccrual;
  active: boolean;
  version: string;
}
interface RequestRow {
  id: string;
  employeeId: string;
  employeeNumber: string;
  name: string;
  leaveTypeId: string;
  typeName: string;
  startsOn: string;
  endsOn: string;
  halfDays: number;
  reason: string;
  status: string;
  requestedAt: Date;
  decidedAt: Date | null;
  decisionNote: string;
  version: string;
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

function entitlementHalfDays(text: string | null): number | null {
  if (text === null) return null;
  try {
    const value = parseDays(text);
    if (value < 0 || value > 732) throw new Error('range');
    return value;
  } catch {
    throw new ApiError(
      400,
      'Enter the yearly entitlement in whole or half days, like 24 or 24.5, or leave it empty for no limit.',
    );
  }
}

const typeJson = (t: TypeRow) => ({
  id: t.id,
  code: t.code,
  name: t.name,
  paid: t.paid,
  entitlementDays:
    t.entitlementHalfDays === null ? null : formatDays(t.entitlementHalfDays),
  accrual: t.accrual,
  active: t.active,
  version: Number(t.version),
});

const requestJson = (r: RequestRow) => ({
  id: r.id,
  employeeId: r.employeeId,
  employeeNumber: r.employeeNumber,
  name: r.name,
  leaveTypeId: r.leaveTypeId,
  typeName: r.typeName,
  startsOn: r.startsOn,
  endsOn: r.endsOn,
  days: formatDays(r.halfDays),
  reason: r.reason,
  status: r.status,
  requestedAt: r.requestedAt,
  decidedAt: r.decidedAt,
  decisionNote: r.decisionNote,
  version: Number(r.version),
});

const selectRequests = `SELECT r.id, r.employee_id AS "employeeId", e.employee_number AS "employeeNumber",
    e.given_name || ' ' || e.family_name AS name, r.leave_type_id AS "leaveTypeId", t.name AS "typeName",
    r.starts_on::text AS "startsOn", r.ends_on::text AS "endsOn", r.half_days AS "halfDays",
    r.reason, r.status, r.requested_at AS "requestedAt", r.decided_at AS "decidedAt",
    r.decision_note AS "decisionNote", r.version::text AS version
  FROM app.leave_requests r
  JOIN app.employees e ON e.company_id = r.company_id AND e.id = r.employee_id
  JOIN app.leave_types t ON t.company_id = r.company_id AND t.id = r.leave_type_id
  WHERE r.company_id = app.current_company_id()`;

async function loadTypes(tx: TenantTransaction, activeOnly: boolean) {
  return (
    await tx.query<TypeRow>(
      `SELECT id, code, name, paid, entitlement_half_days AS "entitlementHalfDays", accrual,
              active, version::text AS version
       FROM app.leave_types WHERE company_id = app.current_company_id()
       ${activeOnly ? 'AND active' : ''} ORDER BY name, code`,
    )
  ).rows;
}

/** Balances for one employee and year, one per type, as of `asOf`. */
async function balances(
  tx: TenantTransaction,
  employeeId: string,
  year: number,
  asOf: string,
  types: readonly TypeRow[],
) {
  const employment = (
    await tx.query<{ startsOn: string; endsOn: string | null }>(
      `SELECT min(starts_on)::text AS "startsOn",
              CASE WHEN bool_or(ends_on IS NULL) THEN NULL ELSE max(ends_on)::text END AS "endsOn"
       FROM app.employments WHERE company_id = app.current_company_id() AND employee_id = $1`,
      [employeeId],
    )
  ).rows[0];
  const adjustments = (
    await tx.query<{ typeId: string; halfDays: number }>(
      `SELECT leave_type_id AS "typeId", half_days AS "halfDays" FROM app.leave_adjustments
       WHERE company_id = app.current_company_id() AND employee_id = $1 AND year = $2`,
      [employeeId, year],
    )
  ).rows;
  const requests = (
    await tx.query<{ typeId: string; halfDays: number; status: string }>(
      `SELECT leave_type_id AS "typeId", half_days AS "halfDays", status FROM app.leave_requests
       WHERE company_id = app.current_company_id() AND employee_id = $1
         AND status IN ('pending', 'approved') AND date_part('year', starts_on) = $2`,
      [employeeId, year],
    )
  ).rows;
  return types.map((type) => {
    const rule = {
      entitlementHalfDays: type.entitlementHalfDays,
      accrual: type.accrual,
    };
    const accrued = employment?.startsOn
      ? accruedHalfDays(
          rule,
          year,
          { startsOn: employment.startsOn, endsOn: employment.endsOn },
          asOf,
        )
      : rule.entitlementHalfDays === null
        ? null
        : 0;
    const balance = leaveBalance({
      rule,
      accrued,
      adjustments: adjustments
        .filter((a) => a.typeId === type.id)
        .map((a) => a.halfDays),
      approved: requests
        .filter((r) => r.typeId === type.id && r.status === 'approved')
        .map((r) => r.halfDays),
      pending: requests
        .filter((r) => r.typeId === type.id && r.status === 'pending')
        .map((r) => r.halfDays),
    });
    const days = (v: number | null) => (v === null ? null : formatDays(v));
    return {
      leaveTypeId: type.id,
      code: type.code,
      name: type.name,
      paid: type.paid,
      raw: balance,
      entitlement: days(balance.entitlement),
      accrued: days(balance.accrued),
      adjustments: formatDays(balance.adjustments),
      taken: formatDays(balance.taken),
      pending: formatDays(balance.pending),
      available: days(balance.available),
    };
  });
}

/** The balance without its internal half-day figures. */
function publicBalance(balance: Awaited<ReturnType<typeof balances>>[number]) {
  const copy: Partial<typeof balance> = { ...balance };
  delete copy.raw;
  return copy;
}

export const leaveRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  const authorize = <Result>(
    request: FastifyRequest,
    companyId: string,
    permission: Permission,
    write: boolean,
    operation: (
      tx: TenantTransaction,
      principal: Readonly<AuthorizationPrincipal>,
    ) => Promise<Result>,
  ) =>
    withAuthorizedCompanyTransaction(
      options.database,
      {
        companyId,
        environment: options.environment,
        request,
        permission,
        ...(write ? { requireCsrf: true } : {}),
      },
      operation,
    );
  const companyName = async (tx: TenantTransaction) =>
    (
      await tx.query<{ name: string }>(
        'SELECT name FROM app.companies WHERE id = app.current_company_id()',
      )
    ).rows[0]!.name;
  const ownEmployee = async (tx: TenantTransaction) => {
    const id = (
      await tx.query<{ id: string | null }>(
        'SELECT app.current_employee_id() AS id',
      )
    ).rows[0]?.id;
    if (!id) throw new ApiError(404, noLinkedEmployee);
    return id;
  };
  const requesterMembership = async (
    tx: TenantTransaction,
    requestId: string,
  ) =>
    (
      await tx.query<{ id: string }>(
        `SELECT requested_by_membership_id AS id FROM app.leave_requests
         WHERE company_id = app.current_company_id() AND id = $1`,
        [requestId],
      )
    ).rows[0]!.id;
  const transitionError = (error: unknown): never => {
    const code = (error as { code?: string }).code;
    if (code === '23P01')
      throw new ApiError(
        409,
        'These dates overlap leave that is already requested or approved.',
      );
    if (code === '42501')
      throw new ApiError(
        403,
        "Leave can't be decided by the person taking it.",
      );
    throw error;
  };

  // ---- Leave types --------------------------------------------------------
  app.get(
    '/companies/:companyId/leave-types',
    { config: { permission: 'leave.view' } },
    async (request, reply) => {
      const { companyId } = parse(company, request.params);
      const items = await authorize(
        request,
        companyId,
        'leave.view',
        false,
        async (tx) => (await loadTypes(tx, false)).map(typeJson),
      );
      return reply.header('cache-control', 'no-store').send({ items });
    },
  );

  app.post(
    '/companies/:companyId/leave-types',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId } = parse(company, request.params);
      const body = parse(typeBody, request.body);
      const entitlement = entitlementHalfDays(body.entitlementDays);
      const result = await authorize(
        request,
        companyId,
        'employee.edit',
        true,
        async (tx, principal) => {
          const id = randomUUID();
          try {
            await tx.query('SAVEPOINT leave_type');
            await tx.query(
              `INSERT INTO app.leave_types (id, company_id, code, name, paid, entitlement_half_days, accrual)
               VALUES ($1, app.current_company_id(), $2, $3, $4, $5, $6)`,
              [id, body.code, body.name, body.paid, entitlement, body.accrual],
            );
            await tx.query('RELEASE SAVEPOINT leave_type');
          } catch (error) {
            await tx.query('ROLLBACK TO SAVEPOINT leave_type');
            if ((error as { code?: string }).code === '23505')
              throw new ApiError(409, 'A leave type with this code exists.');
            throw error;
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'leave.type-created',
            targetType: 'leave-type',
            targetId: id,
          });
          return { id, version: 1 };
        },
      );
      return reply.header('cache-control', 'no-store').status(201).send(result);
    },
  );

  app.patch(
    '/companies/:companyId/leave-types/:typeId',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId, typeId } = parse(typeParams, request.params);
      const body = parse(
        z
          .object({
            expectedVersion: z.number().int().positive(),
            name: z.string().trim().min(1).max(80).optional(),
            paid: z.boolean().optional(),
            entitlementDays: daysText.nullable().optional(),
            accrual: z.enum(['yearly', 'monthly']).optional(),
            active: z.boolean().optional(),
          })
          .strict(),
        request.body,
      );
      const entitlement =
        body.entitlementDays === undefined
          ? undefined
          : entitlementHalfDays(body.entitlementDays);
      await authorize(
        request,
        companyId,
        'employee.edit',
        true,
        async (tx, principal) => {
          const updated = (
            await tx.query(
              `UPDATE app.leave_types SET
                 name = COALESCE($3, name),
                 paid = COALESCE($4, paid),
                 entitlement_half_days = CASE WHEN $5::boolean THEN $6::integer ELSE entitlement_half_days END,
                 accrual = COALESCE($7, accrual),
                 active = COALESCE($8, active),
                 version = version + 1, updated_at = statement_timestamp()
               WHERE company_id = app.current_company_id() AND id = $1 AND version = $2`,
              [
                typeId,
                body.expectedVersion,
                body.name ?? null,
                body.paid ?? null,
                entitlement !== undefined,
                entitlement ?? null,
                body.accrual ?? null,
                body.active ?? null,
              ],
            )
          ).rowCount;
          if (!updated)
            throw new ApiError(
              409,
              'This leave type changed. Reload and try again.',
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'leave.type-updated',
            targetType: 'leave-type',
            targetId: typeId,
          });
        },
      );
      return reply.header('cache-control', 'no-store').status(204).send();
    },
  );

  // ---- My leave -----------------------------------------------------------
  app.get(
    '/companies/:companyId/me/leave',
    { config: { permission: 'self.leave.request' } },
    async (request, reply) => {
      const { companyId } = parse(company, request.params);
      const { year: asked } = parse(yearQuery, request.query);
      const today = todayUtc();
      const year = asked ?? Number(today.slice(0, 4));
      const result = await authorize(
        request,
        companyId,
        'self.leave.request',
        false,
        async (tx) => {
          const employeeId = await ownEmployee(tx);
          const types = await loadTypes(tx, true);
          const asOf =
            String(year) === today.slice(0, 4) ? today : `${year}-12-31`;
          return {
            year,
            types: types.map(typeJson),
            balances: (await balances(tx, employeeId, year, asOf, types)).map(
              publicBalance,
            ),
            requests: (
              await tx.query<RequestRow>(
                `${selectRequests} AND r.employee_id = app.current_employee_id()
                   AND date_part('year', r.starts_on) = $1
                 ORDER BY r.starts_on DESC, r.requested_at DESC`,
                [year],
              )
            ).rows.map(requestJson),
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.post(
    '/companies/:companyId/me/leave/requests',
    { config: { permission: 'self.leave.request' } },
    async (request, reply) => {
      const { companyId } = parse(company, request.params);
      const body = parse(
        z
          .object({
            leaveTypeId: z.uuid(),
            startsOn: isoDate,
            endsOn: isoDate,
            halfDay: z.boolean().default(false),
            reason: z.string().trim().max(500).default(''),
          })
          .strict(),
        request.body,
      );
      let halfDays: number;
      try {
        halfDays = requestHalfDays(body.startsOn, body.endsOn, body.halfDay);
      } catch (error) {
        if (error instanceof DomainError)
          throw new ApiError(400, `${error.message}.`);
        throw error;
      }
      if (halfDays === 0)
        throw new ApiError(
          400,
          'These dates have no working days (Monday to Friday).',
        );
      const result = await authorize(
        request,
        companyId,
        'self.leave.request',
        true,
        async (tx, principal) => {
          await ownEmployee(tx);
          const type = (await loadTypes(tx, true)).find(
            (t) => t.id === body.leaveTypeId,
          );
          if (!type) throw new ApiError(404, 'That leave type is not offered.');
          const recent = (
            await tx.query<{ count: number }>(
              `SELECT count(*)::integer AS count FROM app.leave_requests
               WHERE company_id = app.current_company_id() AND requested_by_membership_id = $1
                 AND requested_at > statement_timestamp() - interval '24 hours'`,
              [principal.membershipId],
            )
          ).rows[0]!.count;
          if (recent >= requestsPerDay)
            throw new ApiError(
              429,
              'You have sent a lot of leave requests today. Try again tomorrow, or ask HR.',
            );
          const id = randomUUID();
          try {
            await tx.query('SAVEPOINT leave_request');
            await tx.query(
              `INSERT INTO app.leave_requests
                 (id, company_id, employee_id, leave_type_id, starts_on, ends_on, half_days, reason,
                  requested_by_membership_id)
               VALUES ($1, app.current_company_id(), app.current_employee_id(), $2, $3, $4, $5, $6, $7)`,
              [
                id,
                type.id,
                body.startsOn,
                body.endsOn,
                halfDays,
                body.reason,
                principal.membershipId,
              ],
            );
            await tx.query('RELEASE SAVEPOINT leave_request');
          } catch (error) {
            await tx.query('ROLLBACK TO SAVEPOINT leave_request');
            transitionError(error);
          }
          const approvers = (
            await tx.query<{ id: string }>(
              'SELECT app.leave_approvers(app.current_employee_id()) AS id',
            )
          ).rows.map((row) => row.id);
          await notifyMembers(tx, 'leave.requested', approvers, {
            requestId: id,
          });
          const name = await companyName(tx);
          for (const approver of approvers)
            await tx.query(
              'SELECT app.enqueue_member_email($1, $2, $3, $4::jsonb)',
              [
                randomUUID(),
                approver,
                'leave-requested',
                JSON.stringify({ companyName: name }),
              ],
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'leave.requested',
            targetType: 'leave-request',
            targetId: id,
          });
          return { id, days: formatDays(halfDays), version: 1 };
        },
      );
      return reply.header('cache-control', 'no-store').status(201).send(result);
    },
  );

  app.post(
    '/companies/:companyId/me/leave/requests/:requestId/withdraw',
    { config: { permission: 'self.leave.request' } },
    async (request, reply) => {
      const { companyId, requestId } = parse(requestParams, request.params);
      const { expectedVersion } = parse(
        z.object({ expectedVersion: z.number().int().positive() }).strict(),
        request.body,
      );
      await authorize(
        request,
        companyId,
        'self.leave.request',
        true,
        async (tx, principal) => {
          let updated: number | null = null;
          try {
            await tx.query('SAVEPOINT leave_withdraw');
            updated = (
              await tx.query(
                `UPDATE app.leave_requests SET status = 'withdrawn', version = version + 1
                 WHERE company_id = app.current_company_id() AND id = $1 AND version = $2
                   AND status = 'pending' AND employee_id = app.current_employee_id()
                   AND requested_by_membership_id = $3`,
                [requestId, expectedVersion, principal.membershipId],
              )
            ).rowCount;
            await tx.query('RELEASE SAVEPOINT leave_withdraw');
          } catch (error) {
            await tx.query('ROLLBACK TO SAVEPOINT leave_withdraw');
            transitionError(error);
          }
          if (!updated)
            throw new ApiError(
              409,
              'Only your own pending request can be withdrawn. Reload and try again.',
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'leave.withdrawn',
            targetType: 'leave-request',
            targetId: requestId,
          });
        },
      );
      return reply.header('cache-control', 'no-store').status(204).send();
    },
  );

  // ---- Approvals ----------------------------------------------------------
  app.get(
    '/companies/:companyId/leave-requests',
    { config: { permission: 'leave.view' } },
    async (request, reply) => {
      const { companyId } = parse(company, request.params);
      const query = parse(
        z
          .object({
            status: z.enum(['pending', 'approved', 'all']).default('pending'),
            offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
            limit: z.coerce.number().int().min(1).max(200).default(50),
          })
          .strict(),
        request.query,
      );
      const result = await authorize(
        request,
        companyId,
        'leave.view',
        false,
        async (tx) => {
          const rows = (
            await tx.query<RequestRow & { total: string }>(
              `${selectRequests.replace('SELECT r.id,', 'SELECT count(*) OVER () AS total, r.id,')}
                 AND ($1 = 'all' OR r.status = $1)
               ORDER BY CASE WHEN r.status = 'pending' THEN r.requested_at END ASC,
                        r.starts_on DESC, r.id
               LIMIT $2 OFFSET $3`,
              [query.status, query.limit, query.offset],
            )
          ).rows;
          return {
            items: rows.map(requestJson),
            total: Number(rows[0]?.total ?? 0),
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  const decide = (action: 'decide' | 'cancel') =>
    app.post(
      `/companies/:companyId/leave-requests/:requestId/${action}`,
      { config: { permission: 'leave.approve' } },
      async (request, reply) => {
        const { companyId, requestId } = parse(requestParams, request.params);
        const body = parse(
          action === 'decide'
            ? z
                .object({
                  expectedVersion: z.number().int().positive(),
                  approve: z.boolean(),
                  note: z.string().trim().max(500).default(''),
                })
                .strict()
            : z
                .object({
                  expectedVersion: z.number().int().positive(),
                  note: z.string().trim().min(3).max(500),
                })
                .strict(),
          request.body,
        );
        const status =
          action === 'cancel'
            ? 'cancelled'
            : (body as { approve: boolean }).approve
              ? 'approved'
              : 'rejected';
        await authorize(
          request,
          companyId,
          'leave.approve',
          true,
          async (tx, principal) => {
            const current = (
              await tx.query<RequestRow>(
                `${selectRequests} AND r.id = $1 FOR UPDATE OF r`,
                [requestId],
              )
            ).rows[0];
            if (!current) throw new ApiError(404, 'Leave request not found.');
            if (Number(current.version) !== body.expectedVersion)
              throw new ApiError(
                409,
                'This request changed. Reload and try again.',
              );
            const from = action === 'cancel' ? 'approved' : 'pending';
            if (current.status !== from)
              throw new ApiError(
                409,
                action === 'cancel'
                  ? 'Only approved leave can be cancelled.'
                  : 'This request has already been decided.',
              );
            if (status === 'approved') {
              const year = Number(current.startsOn.slice(0, 4));
              const types = await loadTypes(tx, false);
              const type = types.find((t) => t.id === current.leaveTypeId)!;
              const asOf = `${current.endsOn.slice(0, 7)}-28`;
              const balance = (
                await balances(tx, current.employeeId, year, asOf, [type])
              )[0]!;
              if (
                balance.raw.available !== null &&
                balance.raw.available < current.halfDays
              )
                throw new ApiError(
                  409,
                  `${current.name} has ${formatDays(balance.raw.available)} days of ${type.name} available by then, and this request needs ${formatDays(current.halfDays)}. Add an adjustment first if the extra days are agreed.`,
                );
            }
            try {
              await tx.query('SAVEPOINT leave_decide');
              await tx.query(
                `UPDATE app.leave_requests
                 SET status = $3, decided_by_membership_id = $4, decided_at = statement_timestamp(),
                     decision_note = $5, version = version + 1
                 WHERE company_id = app.current_company_id() AND id = $1 AND version = $2`,
                [
                  requestId,
                  body.expectedVersion,
                  status,
                  principal.membershipId,
                  body.note,
                ],
              );
              await tx.query('RELEASE SAVEPOINT leave_decide');
            } catch (error) {
              await tx.query('ROLLBACK TO SAVEPOINT leave_decide');
              transitionError(error);
            }
            const requester = await requesterMembership(tx, requestId);
            await notifyMembers(tx, `leave.${status}` as const, [requester], {
              requestId,
            });
            await tx.query(
              'SELECT app.enqueue_member_email($1, $2, $3, $4::jsonb)',
              [
                randomUUID(),
                requester,
                'leave-decided',
                JSON.stringify({
                  companyName: await companyName(tx),
                  decision: status,
                }),
              ],
            );
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: `leave.${status}` as const,
              targetType: 'leave-request',
              targetId: requestId,
            });
          },
        );
        return reply.header('cache-control', 'no-store').status(204).send();
      },
    );
  decide('decide');
  decide('cancel');

  // ---- One employee -------------------------------------------------------
  app.get(
    '/companies/:companyId/employees/:employeeId/leave',
    { config: { permission: 'leave.view' } },
    async (request, reply) => {
      const { companyId, employeeId } = parse(employeeParams, request.params);
      const { year: asked } = parse(yearQuery, request.query);
      const today = todayUtc();
      const year = asked ?? Number(today.slice(0, 4));
      const result = await authorize(
        request,
        companyId,
        'leave.view',
        false,
        async (tx) => {
          const exists = (
            await tx.query(
              'SELECT 1 FROM app.employees WHERE company_id = app.current_company_id() AND id = $1',
              [employeeId],
            )
          ).rowCount;
          if (!exists) throw new ApiError(404, 'Employee was not found');
          const types = await loadTypes(tx, false);
          const asOf =
            String(year) === today.slice(0, 4) ? today : `${year}-12-31`;
          return {
            year,
            balances: (await balances(tx, employeeId, year, asOf, types)).map(
              publicBalance,
            ),
            requests: (
              await tx.query<RequestRow>(
                `${selectRequests} AND r.employee_id = $1 AND date_part('year', r.starts_on) = $2
                 ORDER BY r.starts_on DESC`,
                [employeeId, year],
              )
            ).rows.map(requestJson),
            adjustments: (
              await tx.query<{
                id: string;
                leaveTypeId: string;
                halfDays: number;
                reason: string;
                createdAt: Date;
              }>(
                `SELECT id, leave_type_id AS "leaveTypeId", half_days AS "halfDays", reason,
                        created_at AS "createdAt"
                 FROM app.leave_adjustments
                 WHERE company_id = app.current_company_id() AND employee_id = $1 AND year = $2
                 ORDER BY created_at`,
                [employeeId, year],
              )
            ).rows.map(({ halfDays, ...rest }) => ({
              ...rest,
              days: formatDays(halfDays),
            })),
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.post(
    '/companies/:companyId/employees/:employeeId/leave-adjustments',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId, employeeId } = parse(employeeParams, request.params);
      const body = parse(
        z
          .object({
            leaveTypeId: z.uuid(),
            year: z.number().int().min(2000).max(2100),
            days: daysText,
            reason: z.string().trim().min(3).max(300),
          })
          .strict(),
        request.body,
      );
      let halfDays: number;
      try {
        halfDays = parseDays(body.days);
      } catch {
        throw new ApiError(400, 'Enter whole or half days, like 2, 2.5 or -1.');
      }
      if (halfDays === 0)
        throw new ApiError(400, 'An adjustment needs a number of days.');
      const result = await authorize(
        request,
        companyId,
        'employee.edit',
        true,
        async (tx, principal) => {
          const id = randomUUID();
          try {
            await tx.query('SAVEPOINT leave_adjustment');
            await tx.query(
              `INSERT INTO app.leave_adjustments
                 (id, company_id, employee_id, leave_type_id, year, half_days, reason, created_by_membership_id)
               VALUES ($1, app.current_company_id(), $2, $3, $4, $5, $6, $7)`,
              [
                id,
                employeeId,
                body.leaveTypeId,
                body.year,
                halfDays,
                body.reason,
                principal.membershipId,
              ],
            );
            await tx.query('RELEASE SAVEPOINT leave_adjustment');
          } catch (error) {
            await tx.query('ROLLBACK TO SAVEPOINT leave_adjustment');
            if ((error as { code?: string }).code === '23503')
              throw new ApiError(404, 'Employee or leave type was not found.');
            throw error;
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'leave.adjusted',
            targetType: 'employee',
            targetId: employeeId,
          });
          return { id };
        },
      );
      return reply.header('cache-control', 'no-store').status(201).send(result);
    },
  );
};
