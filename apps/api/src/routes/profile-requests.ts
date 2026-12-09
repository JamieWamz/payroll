import type { DataKeyring } from '../shared/security/data-encryption.js';
import {
  openDetails,
  openValue,
  sealValue,
} from '../shared/security/sensitive-fields.js';
import { randomUUID } from 'node:crypto';

import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import type { AuthorizationPrincipal } from '../modules/identity-access/security/index.js';
import {
  notifyMembers,
  type NotificationKind,
} from '../modules/notifications/notifications.js';
import {
  bankSection,
  contactSection,
  maskAccountNumber,
  maskBankValues,
  nextOfKinSection,
  parseProposedChange,
  profileSections,
  type ContactDetailsRow,
  type ProfileSection,
  type ProposedChange,
} from '../modules/workforce/application/profile-change.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

// Employee profile change requests (ADR 0020). Employees suggest changes to
// their own contact details, next of kin and bank account from My Work; HR
// reviews them. app.decide_profile_request applies an approved change.

const companyParams = z.object({ companyId: z.uuid() });
const requestParams = companyParams.extend({ requestId: z.uuid() });
const employeeParams = companyParams.extend({ employeeId: z.uuid() });
const noQuery = z.object({}).strict();
const emptyBody = z.object({}).strict();

/** The same answer for every request the caller can't have. */
export const requestNotFound = 'Change request not found.';
const noLinkedEmployee = 'Your login is not linked to an employee record.';

interface RequestRow {
  id: string;
  employeeId: string;
  section: ProfileSection;
  proposed: ProposedChange;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  reviewNote: string | null;
  createdAt: string;
  decidedAt: string | null;
}

const requestColumns = `r.id, r.employee_id AS "employeeId", r.section, r.proposed, r.status,
  r.review_note AS "reviewNote", r.created_at AS "createdAt", r.decided_at AS "decidedAt"`;

async function readContactRow(
  tx: TenantTransaction,
  employeeId: string,
): Promise<ContactDetailsRow | undefined> {
  return (
    await tx.query<ContactDetailsRow>(
      `SELECT phone, personal_email, address, town, province, kin1_name, kin1_relationship,
         kin1_phone, kin2_name, kin2_relationship, kin2_phone, version
       FROM app.employee_contact_details
       WHERE company_id = app.current_company_id() AND employee_id = $1`,
      [employeeId],
    )
  ).rows[0];
}

async function readBankDetails(
  tx: TenantTransaction,
  keyring: DataKeyring,
  employeeId: string,
): Promise<Record<string, unknown> | undefined> {
  const stored = (
    await tx.query<{ details: Record<string, unknown> }>(
      `SELECT details FROM app.employee_payroll_details
       WHERE company_id = app.current_company_id() AND employee_id = $1`,
      [employeeId],
    )
  ).rows[0]?.details;
  return stored === undefined ? undefined : openDetails(keyring, stored);
}

/** ADR 0029: a proposed bank account number is sealed at rest. */
function openProposed<T extends { section: string; proposed: ProposedChange }>(
  keyring: DataKeyring,
  row: T,
): T {
  if (row.section !== 'bank') return row;
  const proposed = row.proposed as unknown as Record<string, unknown>;
  return {
    ...row,
    proposed: {
      ...proposed,
      accountNumber: openValue(
        keyring,
        'accountNumber',
        proposed['accountNumber'],
      ),
    } as unknown as ProposedChange,
  };
}

async function currentValues(
  tx: TenantTransaction,
  keyring: DataKeyring,
  section: ProfileSection,
  employeeId: string,
): Promise<ProposedChange> {
  if (section === 'bank')
    return bankSection(await readBankDetails(tx, keyring, employeeId));
  const row = await readContactRow(tx, employeeId);
  return section === 'contact' ? contactSection(row) : nextOfKinSection(row);
}

/**
 * The version of the record a request would change: payroll details for
 * bank changes, contact details otherwise; 0 when there is none yet.
 */
async function sectionVersion(
  tx: TenantTransaction,
  section: ProfileSection,
  employeeId: string,
): Promise<number> {
  const table =
    section === 'bank'
      ? 'app.employee_payroll_details'
      : 'app.employee_contact_details';
  return (
    (
      await tx.query<{ version: number }>(
        `SELECT version FROM ${table}
         WHERE company_id = app.current_company_id() AND employee_id = $1`,
        [employeeId],
      )
    ).rows[0]?.version ?? 0
  );
}

/** At most this many requests per member in 24 hours (each emails HR). */
const requestsPerDay = 10;

/** In-app notification and email for each reviewer; ids and section only. */
async function notifyReviewers(
  tx: TenantTransaction,
  requestId: string,
  section: ProfileSection,
  employeeId: string,
  companyName: string,
): Promise<void> {
  const reviewers = (
    await tx.query<{ id: string }>(
      'SELECT app.profile_change_reviewers($1, $2) AS id',
      [section, employeeId],
    )
  ).rows.map((row) => row.id);
  await notifyMembers(tx, 'profile.change-requested', reviewers, {
    requestId,
    section,
  });
  for (const reviewer of reviewers)
    await tx.query('SELECT app.enqueue_member_email($1, $2, $3, $4::jsonb)', [
      randomUUID(),
      reviewer,
      'profile-change-requested',
      JSON.stringify({ section, companyName }),
    ]);
}

async function emailMember(
  tx: TenantTransaction,
  membershipId: string,
  template: 'profile-change-decided' | 'profile-bank-change-alert',
  params: Record<string, string>,
): Promise<void> {
  await tx.query('SELECT app.enqueue_member_email($1, $2, $3, $4::jsonb)', [
    randomUUID(),
    membershipId,
    template,
    JSON.stringify(params),
  ]);
}

async function companyName(tx: TenantTransaction): Promise<string> {
  return (
    (
      await tx.query<{ name: string }>(
        'SELECT name FROM app.companies WHERE id = app.current_company_id()',
      )
    ).rows[0]?.name ?? 'Your company'
  );
}

function holds(
  principal: Readonly<AuthorizationPrincipal>,
  permission: string,
): boolean {
  return (principal.permissionIdentifiers as readonly string[]).includes(
    permission,
  );
}

/** Own requests show the employee's own values, with the account number masked. */
function ownRequestView(row: RequestRow) {
  return {
    id: row.id,
    section: row.section,
    status: row.status,
    proposed:
      row.section === 'bank' ? maskBankValues(row.proposed) : row.proposed,
    reviewNote: row.status === 'rejected' ? row.reviewNote : null,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
  };
}

function postgresCode(error: unknown): unknown {
  return (error as { code?: unknown }).code;
}

export const profileRequestRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
}> = async (app, options) => {
  const authorize = <Result>(
    request: Parameters<typeof withAuthorizedCompanyTransaction>[1]['request'],
    companyId: string,
    permission:
      | 'self.profile.view'
      | 'self.profile.edit'
      | 'employee.edit'
      | 'employee.sensitive.view',
    write: boolean,
    operation: Parameters<typeof withAuthorizedCompanyTransaction<Result>>[2],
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

  // The caller's own details and recent requests. The employee comes from the
  // session, never from the request.
  app.get(
    '/companies/:companyId/me/profile',
    { config: { permission: 'self.profile.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      parse(noQuery, request.query ?? {});
      const result = await authorize(
        request,
        companyId,
        'self.profile.view',
        false,
        async (tx, principal) => {
          const employeeId = (
            await tx.query<{ id: string | null }>(
              'SELECT app.current_employee_id() AS id',
            )
          ).rows[0]?.id;
          if (!employeeId) return { linked: false as const };
          const row = await readContactRow(tx, employeeId);
          const bank = bankSection(
            await readBankDetails(tx, options.keyring, employeeId),
          );
          const requests = (
            await tx.query<RequestRow>(
              `SELECT ${requestColumns} FROM app.employee_profile_requests AS r
               WHERE r.company_id = app.current_company_id()
                 AND r.employee_id = app.current_employee_id()
               ORDER BY r.created_at DESC, r.id
               LIMIT 20`,
            )
          ).rows.map((r) => openProposed(options.keyring, r));
          return {
            linked: true as const,
            canSuggest: holds(principal, 'self.profile.edit'),
            contact: contactSection(row),
            nextOfKin: nextOfKinSection(row),
            bank: {
              ...bank,
              accountNumber: maskAccountNumber(bank.accountNumber),
            },
            requests: requests.map(ownRequestView),
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.post(
    '/companies/:companyId/me/profile/requests',
    { config: { permission: 'self.profile.edit' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      // Strict: an employeeId (or anything else) in the body is rejected.
      const body = parse(
        z
          .object({ section: z.enum(profileSections), proposed: z.unknown() })
          .strict(),
        request.body,
      );
      const proposed = parseProposedChange(body.section, body.proposed);
      if (!proposed.ok) throw new ApiError(400, proposed.message);
      const id = randomUUID();
      const result = await authorize(
        request,
        companyId,
        'self.profile.edit',
        true,
        async (tx, principal) => {
          const employeeId = (
            await tx.query<{ id: string | null }>(
              'SELECT app.current_employee_id() AS id',
            )
          ).rows[0]?.id;
          if (!employeeId) throw new ApiError(404, noLinkedEmployee);
          const recent = (
            await tx.query<{ count: number }>(
              `SELECT count(*)::integer AS count FROM app.employee_profile_requests
               WHERE company_id = app.current_company_id()
                 AND requested_by_membership_id = $1
                 AND created_at > statement_timestamp() - interval '24 hours'`,
              [principal.membershipId],
            )
          ).rows[0]!.count;
          if (recent >= requestsPerDay)
            throw new ApiError(
              429,
              'You have sent a lot of changes today. Try again tomorrow, or ask HR.',
            );
          try {
            await tx.query(
              `INSERT INTO app.employee_profile_requests
                 (id, company_id, employee_id, section, proposed, requested_by_membership_id)
               VALUES ($1, app.current_company_id(), app.current_employee_id(), $2, $3::jsonb, $4)`,
              [
                id,
                body.section,
                JSON.stringify(
                  body.section === 'bank'
                    ? {
                        ...(proposed.value as unknown as Record<
                          string,
                          unknown
                        >),
                        accountNumber: sealValue(
                          options.keyring,
                          'accountNumber',
                          String(
                            (
                              proposed.value as unknown as Record<
                                string,
                                unknown
                              >
                            )['accountNumber'] ?? '',
                          ),
                        ),
                      }
                    : proposed.value,
                ),
                principal.membershipId,
              ],
            );
          } catch (error) {
            if (postgresCode(error) === '23505')
              throw new ApiError(
                409,
                'You already have a change waiting for review in this section. Withdraw it first to suggest a different one.',
              );
            if (postgresCode(error) === '23514')
              throw new ApiError(
                409,
                'Your details can no longer be changed here. Ask HR.',
              );
            throw error;
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'employee.profile-change-requested',
            targetType: 'employee-profile-request',
            targetId: id,
            metadata: { section: body.section },
          });
          const company = await companyName(tx);
          await notifyReviewers(tx, id, body.section, employeeId, company);
          if (body.section === 'bank')
            await emailMember(
              tx,
              principal.membershipId,
              'profile-bank-change-alert',
              { event: 'requested', companyName: company },
            );
          const created = (
            await tx.query<RequestRow>(
              `SELECT ${requestColumns} FROM app.employee_profile_requests AS r
               WHERE r.company_id = app.current_company_id() AND r.id = $1`,
              [id],
            )
          ).rows[0]!;
          return ownRequestView(openProposed(options.keyring, created));
        },
      );
      return reply.code(201).header('cache-control', 'no-store').send(result);
    },
  );

  app.post(
    '/companies/:companyId/me/profile/requests/:requestId/withdraw',
    { config: { permission: 'self.profile.edit' } },
    async (request, reply) => {
      const { companyId, requestId } = parse(requestParams, request.params);
      parse(emptyBody, request.body ?? {});
      await authorize(
        request,
        companyId,
        'self.profile.edit',
        true,
        async (tx, principal) => {
          let section: string;
          try {
            section = (
              await tx.query<{ section: string }>(
                'SELECT app.withdraw_profile_request($1) AS section',
                [requestId],
              )
            ).rows[0]!.section;
          } catch (error) {
            if (postgresCode(error) === 'P0002')
              throw new ApiError(404, requestNotFound);
            throw error;
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'employee.profile-change-withdrawn',
            targetType: 'employee-profile-request',
            targetId: requestId,
            metadata: { section },
          });
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .send({ status: 'withdrawn' });
    },
  );

  // The review queue: who and which section, without the values. RLS hides
  // bank requests from members without employee.sensitive.view.
  app.get(
    '/companies/:companyId/profile-requests',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const query = parse(
        z
          .object({
            status: z
              .enum(['pending', 'approved', 'rejected', 'withdrawn'])
              .default('pending'),
          })
          .strict(),
        request.query ?? {},
      );
      const result = await authorize(
        request,
        companyId,
        'employee.edit',
        false,
        async (tx) => {
          const rows = await tx.query<{
            id: string;
            section: ProfileSection;
            status: string;
            createdAt: string;
            decidedAt: string | null;
            employeeId: string;
            employeeNumber: string;
            name: string;
          }>(
            `SELECT r.id, r.section, r.status, r.created_at AS "createdAt", r.decided_at AS "decidedAt",
               e.id AS "employeeId", e.employee_number AS "employeeNumber",
               concat_ws(' ', e.given_name, e.middle_name, e.family_name) AS name
             FROM app.employee_profile_requests AS r
             JOIN app.employees AS e ON e.company_id = r.company_id AND e.id = r.employee_id
             WHERE r.company_id = app.current_company_id() AND r.status = $1
             ORDER BY r.created_at, r.id
             LIMIT 200`,
            [query.status],
          );
          return {
            items: rows.rows.map((row) => ({
              id: row.id,
              section: row.section,
              status: row.status,
              createdAt: row.createdAt,
              decidedAt: row.decidedAt,
              employee: {
                id: row.employeeId,
                employeeNumber: row.employeeNumber,
                name: row.name,
              },
            })),
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  // One request with current and proposed values side by side. Showing them
  // is a view of personal data, so it needs employee.sensitive.view and is
  // audited like the profile's sensitive fields.
  app.get(
    '/companies/:companyId/profile-requests/:requestId',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId, requestId } = parse(requestParams, request.params);
      parse(noQuery, request.query ?? {});
      const result = await authorize(
        request,
        companyId,
        'employee.edit',
        false,
        async (tx, principal) => {
          if (!holds(principal, 'employee.sensitive.view'))
            throw new ApiError(
              403,
              'Reviewing changes needs access to employees’ personal details.',
            );
          const row = (
            await tx.query<
              RequestRow & {
                employeeNumber: string;
                name: string;
                requestedBy: string;
              }
            >(
              `SELECT ${requestColumns}, e.employee_number AS "employeeNumber",
                 concat_ws(' ', e.given_name, e.middle_name, e.family_name) AS name,
                 r.requested_by_membership_id AS "requestedBy"
               FROM app.employee_profile_requests AS r
               JOIN app.employees AS e ON e.company_id = r.company_id AND e.id = r.employee_id
               WHERE r.company_id = app.current_company_id() AND r.id = $1`,
              [requestId],
            )
          ).rows.map((r) => openProposed(options.keyring, r))[0];
          if (!row) throw new ApiError(404, requestNotFound);
          const current = await currentValues(
            tx,
            options.keyring,
            row.section,
            row.employeeId,
          );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType:
              row.section === 'bank'
                ? 'employee.sensitive-viewed'
                : 'employee.contact-details-viewed',
            targetType: 'employee',
            targetId: row.employeeId,
            metadata: { fields: row.section },
          });
          const openRuns =
            row.section === 'bank' && row.status === 'pending'
              ? ((
                  await tx.query<{ count: number }>(
                    `SELECT count(*)::integer AS count
                     FROM app.payroll_run_employees AS line
                     JOIN app.payroll_runs AS run
                       ON run.company_id = line.company_id AND run.id = line.payroll_run_id
                     WHERE line.company_id = app.current_company_id()
                       AND line.employee_id = $1
                       AND run.status IN ('calculated', 'approved')
                       AND run.cancelled_at IS NULL`,
                    [row.employeeId],
                  )
                ).rows[0]?.count ?? 0)
              : 0;
          return {
            id: row.id,
            section: row.section,
            status: row.status,
            reviewNote: row.reviewNote,
            createdAt: row.createdAt,
            decidedAt: row.decidedAt,
            employee: {
              id: row.employeeId,
              employeeNumber: row.employeeNumber,
              name: row.name,
            },
            current,
            proposed: row.proposed,
            ownRequest:
              row.requestedBy === principal.membershipId ||
              row.employeeId ===
                (
                  await tx.query<{ id: string | null }>(
                    'SELECT app.current_employee_id() AS id',
                  )
                ).rows[0]?.id,
            openRuns,
            version: await sectionVersion(tx, row.section, row.employeeId),
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  for (const decision of ['approve', 'reject'] as const) {
    app.post(
      `/companies/:companyId/profile-requests/:requestId/${decision}`,
      { config: { permission: 'employee.edit' } },
      async (request, reply) => {
        const { companyId, requestId } = parse(requestParams, request.params);
        const body = parse(
          decision === 'reject'
            ? z
                .object({
                  note: z
                    .string()
                    .trim()
                    .min(1, 'Give a reason the employee will see.')
                    .max(500)
                    .regex(/^[^\p{Cc}]*$/u),
                })
                .strict()
            : z
                .object({ expectedVersion: z.number().int().nonnegative() })
                .strict(),
          request.body ?? {},
        ) as { note?: string; expectedVersion?: number };
        const result = await authorize(
          request,
          companyId,
          'employee.edit',
          true,
          async (tx, principal) => {
            let decided: {
              employee_id: string;
              section: ProfileSection;
              requested_by_membership_id: string;
              open_runs: number;
            };
            if (body.expectedVersion !== undefined) {
              // Approve only what the reviewer saw: the record must not have
              // changed since they opened the request (same lock as the
              // function and the payroll-details route).
              const target = (
                await tx.query<{ employeeId: string; section: ProfileSection }>(
                  `SELECT employee_id AS "employeeId", section
                   FROM app.employee_profile_requests
                   WHERE company_id = app.current_company_id() AND id = $1`,
                  [requestId],
                )
              ).rows[0];
              if (target) {
                await tx.query(
                  'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
                  [`${companyId}:${target.employeeId}:details`],
                );
                if (
                  (await sectionVersion(
                    tx,
                    target.section,
                    target.employeeId,
                  )) !== body.expectedVersion
                )
                  throw new ApiError(
                    409,
                    'These details changed after you opened the request. Reload and check the change again.',
                  );
              }
            }
            try {
              decided = (
                await tx.query<typeof decided>(
                  'SELECT * FROM app.decide_profile_request($1, $2, $3)',
                  [requestId, decision === 'approve', body.note ?? null],
                )
              ).rows[0]!;
            } catch (error) {
              const code = postgresCode(error);
              if (code === 'P0002') throw new ApiError(404, requestNotFound);
              if (code === '42501')
                throw new ApiError(
                  403,
                  'You can’t review a change to your own details. Ask another reviewer.',
                );
              if (code === '55000')
                throw new ApiError(
                  409,
                  'This request can no longer be decided: it was decided or withdrawn, or the employee or their login is no longer active.',
                );
              if (code === '22023')
                throw new ApiError(400, 'Give a reason the employee will see.');
              throw error;
            }
            const approved = decision === 'approve';
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: approved
                ? 'employee.profile-change-approved'
                : 'employee.profile-change-rejected',
              targetType: 'employee-profile-request',
              targetId: requestId,
              metadata: {
                section: decided.section,
                ...(approved && decided.section === 'bank'
                  ? { open_runs: decided.open_runs }
                  : {}),
              },
            });
            const kind: NotificationKind = approved
              ? 'profile.change-approved'
              : 'profile.change-rejected';
            await notifyMembers(
              tx,
              kind,
              [decided.requested_by_membership_id],
              {
                requestId,
                section: decided.section,
              },
            );
            const company = await companyName(tx);
            await emailMember(
              tx,
              decided.requested_by_membership_id,
              decided.section === 'bank'
                ? 'profile-bank-change-alert'
                : 'profile-change-decided',
              decided.section === 'bank'
                ? {
                    event: approved ? 'approved' : 'rejected',
                    companyName: company,
                  }
                : {
                    section: decided.section,
                    decision: approved ? 'approved' : 'rejected',
                    companyName: company,
                  },
            );
            return {
              status: approved ? 'approved' : 'rejected',
              openRuns: decided.open_runs,
            };
          },
        );
        return reply.header('cache-control', 'no-store').send(result);
      },
    );
  }

  // An employee's contact details and next of kin, for HR. Audited.
  app.get(
    '/companies/:companyId/employees/:employeeId/contact-details',
    { config: { permission: 'employee.sensitive.view' } },
    async (request, reply) => {
      const { companyId, employeeId } = parse(employeeParams, request.params);
      parse(noQuery, request.query ?? {});
      const result = await authorize(
        request,
        companyId,
        'employee.sensitive.view',
        false,
        async (tx, principal) => {
          const exists = await tx.query(
            'SELECT 1 FROM app.employees WHERE company_id = app.current_company_id() AND id = $1',
            [employeeId],
          );
          if (!exists.rows.length)
            throw new ApiError(404, 'Employee not found.');
          const row = await readContactRow(tx, employeeId);
          if (row)
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: 'employee.contact-details-viewed',
              targetType: 'employee',
              targetId: employeeId,
            });
          return {
            contact: contactSection(row),
            nextOfKin: nextOfKinSection(row),
            version: row?.version ?? 0,
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
};
