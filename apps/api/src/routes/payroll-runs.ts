import type { DataKeyring } from '../shared/security/data-encryption.js';
import {
  membersWithPermission,
  notifyMembers,
} from '../modules/notifications/notifications.js';
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import type { Environment } from '../config/environment.js';
import { createPayrollPeriod } from '../modules/payroll/domain/payroll-period.js';
import {
  createDraftPayrollRun,
  calculatePayrollRun,
  approvePayrollRun,
  finalizePayrollRun,
  type PayrollRun,
  type PayrollRunCalculationEntry,
  assertPayrollRunReversible,
} from '../modules/payroll/domain/payroll-run.js';
import { zambianMonthlyPayrollCalculator } from '../modules/payroll/calculation/zambian-monthly-calculator.js';
import type { PayrollCalculationOutcome } from '../modules/payroll/calculation/types.js';
import {
  assertMonthlyPeriod,
  prepareInputs,
  encode,
  decode,
  fingerprint,
  type PreparedInput,
  money,
  payableEmployment,
  inChunks,
} from '../modules/payroll/application/preparation.js';
import { maximumEmployeesPerPayrollRun } from '../modules/payroll/application/run-limits.js';
import { DomainError } from '../shared/domain/domain-error.js';
import { parseEntityId } from '../shared/domain/entity-id.js';
import { parseInstant } from '../shared/domain/instant.js';
import { serializeMoney } from '../shared/domain/money.js';
import { loadPayrollConfiguration } from './statutory-configurations.js';
import { ApiError } from './api-error.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';
import { appendSuccessfulAuditEvent } from './audit.js';

export const runParams = z
  .object({ companyId: z.uuid(), runId: z.uuid() })
  .strict();
export function parse<S extends z.ZodType>(
  schema: S,
  value: unknown,
): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new ApiError(
      400,
      result.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; '),
    );
  return result.data;
}
interface RunRow {
  id: string;
  companyId: string;
  payrollPeriodId: string;
  statutoryConfigurationId: string;
  status: 'draft' | 'calculated' | 'approved' | 'finalized';
  createdAt: Date;
  createdBy: string;
  calculatedAt: Date | null;
  calculatedBy: string | null;
  approvedAt: Date | null;
  approvedBy: string | null;
  finalizedAt: Date | null;
  finalizedBy: string | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  reversedAt: Date | null;
  reversalReason: string | null;
  version: string;
  code: string;
  startsOn: string;
  endsOn: string;
  paymentDate: string;
  kind: string;
}
interface EmploymentChoice {
  employeeId: string;
  id: string;
  name: string;
  employeeNumber: string;
  status: string;
  endsOn: string | null;
}
export interface RunEmployeeRow {
  id: string;
  employeeId: string;
  employmentId: string;
  input: unknown;
  outcome: unknown;
}
const selectRun = `SELECT r.id, r.company_id AS "companyId", r.payroll_period_id AS "payrollPeriodId", r.statutory_configuration_id AS "statutoryConfigurationId", r.status, r.created_at AS "createdAt", r.created_by_membership_id AS "createdBy", r.calculated_at AS "calculatedAt", r.calculated_by_membership_id AS "calculatedBy", r.approved_at AS "approvedAt", r.approved_by_membership_id AS "approvedBy", r.finalized_at AS "finalizedAt", r.finalized_by_membership_id AS "finalizedBy", r.row_version::text AS version, r.cancelled_at AS "cancelledAt", r.cancellation_reason AS "cancellationReason", r.reversed_at AS "reversedAt", r.reversal_reason AS "reversalReason", p.code, p.starts_on::text AS "startsOn", p.ends_on::text AS "endsOn", p.payment_date::text AS "paymentDate", p.kind FROM app.payroll_runs r JOIN app.payroll_periods p ON p.company_id = r.company_id AND p.id = r.payroll_period_id WHERE r.company_id = app.current_company_id()`;
export async function loadRun(tx: TenantTransaction, id: string) {
  const record = (await tx.query<RunRow>(`${selectRun} AND r.id = $1`, [id]))
    .rows[0];
  if (!record) throw new ApiError(404, 'Payroll run was not found');
  const employees = (
    await tx.query<RunEmployeeRow>(
      `SELECT id, employee_id AS "employeeId", employment_id AS "employmentId", input_snapshot AS input, result_snapshot AS outcome FROM app.payroll_run_employees WHERE company_id = app.current_company_id() AND payroll_run_id = $1 ORDER BY employee_id`,
      [id],
    )
  ).rows;
  const config = await loadPayrollConfiguration(
    tx,
    record.statutoryConfigurationId,
  );
  let entries: PayrollRunCalculationEntry[] | undefined;
  // Retired configurations remain valid evidence for previously pinned runs.
  const run = createDraftPayrollRun({
    id: record.id,
    companyId: record.companyId,
    createdAt: record.createdAt.toISOString(),
    createdByMembershipId: record.createdBy,
    employeeIds: employees.map((e) => e.employeeId),
    payrollPeriod: createPayrollPeriod({
      ...record,
      id: record.payrollPeriodId,
    }),
    statutoryConfiguration: { ...config, status: 'verified' },
  });
  const restored: Readonly<PayrollRun> = {
    ...run,
    status: record.status,
    calculation:
      record.calculatedAt && record.calculatedBy
        ? {
            calculatedAt: parseInstant(record.calculatedAt.toISOString()),
            calculatedByMembershipId: parseEntityId(
              record.calculatedBy,
              'CompanyMembership',
            ),
            // Decoded on first use: most steps only need to know a
            // calculation exists, and decoding every snapshot of a large run
            // is a large share of a step's time (docs/performance.md).
            get entries() {
              entries ??= employees.map((e) => ({
                input: decode<PreparedInput>(e.input),
                outcome: decode<PayrollCalculationOutcome>(e.outcome),
              }));
              return entries;
            },
          }
        : undefined,
    approval:
      record.approvedAt && record.approvedBy
        ? {
            approvedAt: parseInstant(record.approvedAt.toISOString()),
            approvedByMembershipId: parseEntityId(
              record.approvedBy,
              'CompanyMembership',
            ),
          }
        : undefined,
    finalization:
      record.finalizedAt && record.finalizedBy
        ? {
            finalizedAt: parseInstant(record.finalizedAt.toISOString()),
            finalizedByMembershipId: parseEntityId(
              record.finalizedBy,
              'CompanyMembership',
            ),
          }
        : undefined,
  };
  return { record, employees, run: restored };
}
/** JSON view of a snapshot with every Money value as a decimal string. */
export function serializeOutcome(result: object) {
  return JSON.parse(
    JSON.stringify(result, (_, value: unknown) => {
      if (
        value &&
        typeof value === 'object' &&
        'minorUnits' in value &&
        typeof value.minorUnits === 'bigint'
      )
        return serializeMoney(money(value.minorUnits));
      return value;
    }),
  ) as Record<string, unknown>;
}
export function totals(outcomes: PayrollCalculationOutcome[]) {
  const keys = [
    'grossPay',
    'taxableIncome',
    'paye',
    'napsa',
    'nhima',
    'otherDeductions',
    'netPay',
  ] as const;
  const sums = Object.fromEntries(
    keys.map((key) => [
      key,
      serializeMoney(
        money(outcomes.reduce((sum, o) => sum + o[key].minorUnits, 0n)),
      ),
    ]),
  );
  const contributions = outcomes.reduce(
    (sum, o) =>
      sum +
      o.employerContributions.reduce((s, c) => s + c.amount.minorUnits, 0n),
    0n,
  );
  return {
    ...sums,
    employerContributions: serializeMoney(money(contributions)),
    employerCost: serializeMoney(
      money(
        contributions +
          outcomes.reduce((s, o) => s + o.grossPay.minorUnits, 0n),
      ),
    ),
  };
}
/**
 * One page of a run's people (P30). Totals always cover the whole run; the
 * employee list is filtered, sorted and cut on the server, so a 5,000-person
 * run no longer sends every person's figures at once.
 */
export const runPageSchema = z
  .object({
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    search: z.string().trim().max(100).default(''),
    sort: z.enum(['name', 'number', 'net-pay']).default('name'),
  })
  .strict();
export type RunPage = z.infer<typeof runPageSchema>;
export const defaultRunPage: RunPage = runPageSchema.parse({});

export async function runView(
  tx: TenantTransaction,
  id: string,
  page: RunPage | { limit: 0 } = defaultRunPage,
) {
  const { record, employees, run } = await loadRun(tx, id);
  const outcomes: PayrollCalculationOutcome[] = [];
  const people = employees.map((e) => {
    // Only the parts shown are decoded: the rest of the input snapshot (the
    // pinned statutory configuration) is the bulk of it.
    const input = e.input as Partial<Record<'identity' | 'proration', unknown>>;
    const identity = input.identity as
      | Pick<
          PreparedInput['identity'],
          'name' | 'employeeNumber' | 'positionTitle'
        >
      | undefined;
    const outcome = e.outcome
      ? decode<PayrollCalculationOutcome>(e.outcome)
      : null;
    if (outcome) outcomes.push(outcome);
    return { row: e, input, identity, outcome };
  });
  const base = {
    ...record,
    version: Number(record.version),
    configurationVersion: run.statutoryConfigurationVersion,
    totals: totals(outcomes),
    employeeCount: employees.length,
  };
  if (page.limit === 0) return base;
  const { offset, limit, search, sort } = page as RunPage;
  const needle = search.toLocaleLowerCase('en');
  const matching = people.filter(
    (p) =>
      needle === '' ||
      `${p.identity?.name ?? ''} ${p.identity?.employeeNumber ?? ''}`
        .toLocaleLowerCase('en')
        .includes(needle),
  );
  const byName = (a: (typeof people)[number], b: (typeof people)[number]) =>
    (a.identity?.name ?? '').localeCompare(b.identity?.name ?? '', 'en') ||
    (a.identity?.employeeNumber ?? '').localeCompare(
      b.identity?.employeeNumber ?? '',
      'en',
    );
  matching.sort((a, b) => {
    if (sort === 'number')
      return (
        (a.identity?.employeeNumber ?? '').localeCompare(
          b.identity?.employeeNumber ?? '',
          'en',
          { numeric: true },
        ) || byName(a, b)
      );
    if (sort === 'net-pay') {
      const left = a.outcome?.netPay.minorUnits ?? -1n;
      const right = b.outcome?.netPay.minorUnits ?? -1n;
      return left === right ? byName(a, b) : left > right ? -1 : 1;
    }
    return byName(a, b);
  });
  const slice = matching.slice(offset, offset + limit);

  // Net pay in the latest earlier finalized run, for this page only.
  const previousRun = (
    await tx.query<{ id: string; startsOn: string }>(
      `SELECT r.id, p.starts_on::text AS "startsOn"
       FROM app.payroll_runs r
       JOIN app.payroll_periods p ON p.company_id = r.company_id AND p.id = r.payroll_period_id
       WHERE r.company_id = app.current_company_id() AND r.status = 'finalized'
         AND r.reversed_at IS NULL
         AND r.cancelled_at IS NULL AND p.starts_on < $1::date
       ORDER BY p.starts_on DESC, r.id LIMIT 1`,
      [record.startsOn],
    )
  ).rows[0];
  const previousNet = new Map<string, ReturnType<typeof serializeMoney>>();
  if (previousRun && slice.length > 0) {
    const rows = (
      await tx.query<{ employeeId: string; outcome: unknown }>(
        `SELECT employee_id AS "employeeId", result_snapshot AS outcome
         FROM app.payroll_run_employees
         WHERE company_id = app.current_company_id() AND payroll_run_id = $1
           AND employee_id = ANY($2::uuid[]) AND result_snapshot IS NOT NULL`,
        [previousRun.id, slice.map((p) => p.row.employeeId)],
      )
    ).rows;
    for (const r of rows)
      previousNet.set(
        r.employeeId,
        serializeMoney(decode<PayrollCalculationOutcome>(r.outcome).netPay),
      );
  }

  return {
    ...base,
    previousRun: previousRun ?? null,
    page: { offset, limit, search, sort, matching: matching.length },
    employees: slice.map(({ row, input, identity, outcome }) => ({
      id: row.employeeId,
      // Name, number and position only. The snapshot also holds NRC, tax
      // and bank details, which payroll.view alone must not reveal (P12);
      // documents and the employee profile give them to those allowed.
      identity: identity
        ? {
            name: identity.name,
            employeeNumber: identity.employeeNumber,
            positionTitle: identity.positionTitle,
          }
        : null,
      outcome: outcome ? serializeOutcome(outcome) : null,
      proration: input.proration
        ? serializeOutcome(decode<object>(input.proration))
        : null,
      previousNetPay: previousRun
        ? (previousNet.get(row.employeeId) ?? null)
        : undefined,
    })),
  };
}
export const payrollRunRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
}> = async (app, options) => {
  app.get(
    '/companies/:companyId/payroll-overview',
    { config: { permission: 'payroll.view' } },
    async (request, reply) => {
      const { companyId } = parse(
        z.object({ companyId: z.uuid() }),
        request.params,
      );
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'payroll.view',
        },
        async (tx) => {
          // "Missing salaries" compares two uncorrelated sets, each read
          // once and hashed (NOT IN, and an IN kept as a sub-plan by IS
          // TRUE; both ids are NOT NULL). The correlated NOT EXISTS it
          // replaces was planned as nested loops for a newly imported
          // company (stale statistics) and passed the 5 s statement
          // timeout at 300 employees (docs/archive/workstreams/payroll-run-scale.md).
          const counts = (
            await tx.query<{
              employees: number;
              missingSalaries: number;
              verifiedRules: number;
              periods: number;
            }>(`SELECT
        (SELECT count(*)::int FROM app.employees WHERE company_id=app.current_company_id() AND status='active') AS employees,
        (SELECT count(*)::int FROM app.employees e WHERE e.company_id=app.current_company_id() AND e.status='active' AND e.id NOT IN (SELECT j.employee_id FROM app.employments j WHERE j.company_id=app.current_company_id() AND j.starts_on<=CURRENT_DATE AND (j.ends_on IS NULL OR j.ends_on>=CURRENT_DATE) AND (j.id IN (SELECT s.employment_id FROM app.salaries s WHERE s.company_id=app.current_company_id() AND s.starts_on<=CURRENT_DATE AND (s.ends_on IS NULL OR s.ends_on>=CURRENT_DATE))) IS TRUE)) AS "missingSalaries",
        (SELECT count(*)::int FROM app.statutory_configurations WHERE company_id=app.current_company_id() AND status='verified' AND effective_from<=CURRENT_DATE AND (effective_to IS NULL OR effective_to>=CURRENT_DATE)) AS "verifiedRules",
        (SELECT count(*)::int FROM app.payroll_periods WHERE company_id=app.current_company_id()) AS periods`)
          ).rows[0]!;
          const runs = (
            await tx.query<RunRow>(
              `${selectRun} AND r.cancelled_at IS NULL ORDER BY p.starts_on DESC,r.id LIMIT 6`,
            )
          ).rows;
          const latest = runs[0]
            ? await runView(tx, runs[0].id, { limit: 0 })
            : null;
          return { counts, runs, latest };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
  app.get(
    '/companies/:companyId/payroll-runs',
    { config: { permission: 'payroll.view' } },
    async (request, reply) => {
      const { companyId } = parse(
        z.object({ companyId: z.uuid() }),
        request.params,
      );
      const query = parse(
        z
          .object({
            limit: z.coerce.number().int().min(1).max(100).default(50),
            employeeId: z.uuid().optional(),
          })
          .strict(),
        request.query,
      );
      const items = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'payroll.view',
        },
        async (tx) =>
          (
            await tx.query(
              `${selectRun} AND ($1::uuid IS NULL OR EXISTS (SELECT 1 FROM app.payroll_run_employees re WHERE re.company_id = r.company_id AND re.payroll_run_id = r.id AND re.employee_id = $1)) ORDER BY p.starts_on DESC, r.id LIMIT $2`,
              [query.employeeId ?? null, query.limit],
            )
          ).rows,
      );
      return reply
        .header('cache-control', 'no-store')
        .send({ items, limit: query.limit });
    },
  );
  app.get(
    '/companies/:companyId/payroll-runs/:runId',
    { config: { permission: 'payroll.view' } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const page = parse(runPageSchema, request.query);
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'payroll.view',
        },
        (tx) => runView(tx, runId, page),
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
  // Everyone who can be selected for a new run, in one response: the run
  // form preselects all active employees, which a 100-row employee page
  // cannot do for a large company. Reads one more than the run limit so the
  // form can say when a company is over it.
  app.get(
    '/companies/:companyId/payroll-run-candidates',
    { config: { permission: 'payroll.create' } },
    async (request, reply) => {
      const { companyId } = parse(
        z.object({ companyId: z.uuid() }),
        request.params,
      );
      parse(z.object({}).strict(), request.query);
      const items = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'payroll.create',
        },
        async (tx) =>
          (
            await tx.query<{
              id: string;
              employeeNumber: string;
              givenName: string;
              familyName: string;
            }>(
              `SELECT id, employee_number AS "employeeNumber", given_name AS "givenName", family_name AS "familyName" FROM app.employees WHERE company_id = app.current_company_id() AND status = 'active' ORDER BY employee_number, id LIMIT $1`,
              [maximumEmployeesPerPayrollRun + 1],
            )
          ).rows,
      );
      return reply.header('cache-control', 'no-store').send({
        items: items.slice(0, maximumEmployeesPerPayrollRun),
        limit: maximumEmployeesPerPayrollRun,
        overLimit: items.length > maximumEmployeesPerPayrollRun,
      });
    },
  );
  app.post(
    '/companies/:companyId/payroll-runs',
    { config: { permission: 'payroll.create' } },
    async (request, reply) => {
      const { companyId } = parse(
        z.object({ companyId: z.uuid() }),
        request.params,
      );
      const body = parse(
        z
          .object({
            payrollPeriodId: z.uuid(),
            statutoryConfigurationId: z.uuid(),
            employeeIds: z
              .array(z.uuid())
              .min(1)
              .max(maximumEmployeesPerPayrollRun),
          })
          .strict(),
        request.body,
      );
      const id = randomUUID();
      try {
        await withAuthorizedCompanyTransaction(
          options.database,
          {
            companyId,
            environment: options.environment,
            request,
            permission: 'payroll.create',
            requireCsrf: true,
          },
          async (tx, principal) => {
            await tx.query(
              'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
              [`${companyId}:payroll`],
            );
            const p = (
              await tx.query<{
                id: string;
                companyId: string;
                code: string;
                startsOn: string;
                endsOn: string;
                paymentDate: string;
                kind: string;
              }>(
                `SELECT id,company_id AS "companyId",code,starts_on::text AS "startsOn",ends_on::text AS "endsOn",payment_date::text AS "paymentDate",kind FROM app.payroll_periods WHERE company_id = app.current_company_id() AND id = $1`,
                [body.payrollPeriodId],
              )
            ).rows[0];
            if (!p) throw new ApiError(404, 'Payroll period was not found');
            const run = createDraftPayrollRun({
              id,
              companyId,
              createdAt: new Date().toISOString(),
              createdByMembershipId: principal.membershipId,
              employeeIds: body.employeeIds,
              payrollPeriod: createPayrollPeriod(p),
              statutoryConfiguration: await loadPayrollConfiguration(
                tx,
                body.statutoryConfigurationId,
              ),
            });
            assertMonthlyPeriod(run);
            await tx.query(
              `INSERT INTO app.payroll_runs(id,company_id,payroll_period_id,statutory_configuration_id,created_by_membership_id) VALUES($1,$2,$3,$4,$5)`,
              [
                id,
                companyId,
                body.payrollPeriodId,
                body.statutoryConfigurationId,
                principal.membershipId,
              ],
            );
            // Any employment overlapping the month qualifies; starters and
            // leavers are prorated when the run is calculated (ADR 0018).
            // One read (from the selected ids outward, see preparation.ts)
            // and one multi-row insert per chunk of employees.
            for (const chunk of inChunks(run.employeeIds)) {
              const found = new Map<string, EmploymentChoice[]>();
              for (const row of (
                await tx.query<EmploymentChoice>(
                  `SELECT j.employee_id AS "employeeId", j.id, e.given_name || ' ' || e.family_name AS name, e.employee_number AS "employeeNumber", e.status, j.ends_on::text AS "endsOn" FROM unnest($1::uuid[]) AS selected(employee_id) JOIN app.employments j ON j.company_id = app.current_company_id() AND j.employee_id = selected.employee_id JOIN app.employees e ON e.company_id = j.company_id AND e.id = j.employee_id WHERE j.starts_on <= $3::date AND (j.ends_on IS NULL OR j.ends_on >= $2::date) ORDER BY j.employee_id, j.starts_on`,
                  [chunk, p.startsOn, p.endsOn],
                )
              ).rows)
                found.set(row.employeeId, [
                  ...(found.get(row.employeeId) ?? []),
                  row,
                ]);
              const selected = chunk.map((employeeId) => {
                const employments = found.get(employeeId) ?? [];
                const employment = employments[0];
                if (
                  employments.length !== 1 ||
                  !employment ||
                  !payableEmployment(
                    employment.status,
                    employment.endsOn,
                    p.endsOn,
                  )
                )
                  throw new ApiError(
                    400,
                    `${employment?.employeeNumber ?? employeeId}: select an employee with one active employment during the month.`,
                  );
                return employment;
              });
              await tx.query(
                `INSERT INTO app.payroll_run_employees(id,company_id,payroll_run_id,employee_id,employment_id,input_snapshot) SELECT selected.id, $1, $2, selected.employee_id, selected.employment_id, selected.input_snapshot::jsonb FROM unnest($3::uuid[], $4::uuid[], $5::uuid[], $6::text[]) AS selected(id, employee_id, employment_id, input_snapshot)`,
                [
                  companyId,
                  id,
                  selected.map(() => randomUUID()),
                  selected.map((e) => e.employeeId),
                  selected.map((e) => e.id),
                  selected.map((e) =>
                    encode({
                      identity: {
                        name: e.name,
                        employeeNumber: e.employeeNumber,
                      },
                    }),
                  ),
                ],
              );
            }
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: 'payroll.run-created',
              targetType: 'payroll-run',
              targetId: id,
            });
          },
        );
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === '23505'
        )
          throw new ApiError(
            409,
            'This period already has a payroll run. Open the existing run.',
          );
        throw error;
      }
      return reply
        .status(201)
        .header('cache-control', 'no-store')
        .send({ id, status: 'draft', version: 1 });
    },
  );
  // ADR 0028: who was told their payslip is ready, and how the email went.
  app.get(
    '/companies/:companyId/payroll-runs/:runId/payslip-deliveries',
    { config: { permission: 'payroll.view' } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'payroll.view',
        },
        async (tx) => {
          const items = (
            await tx.query<{
              employeeId: string;
              employeeNumber: string;
              name: string;
              hasLogin: boolean;
              emailStatus: string;
              attempts: number;
              lastErrorCode: string | null;
              sentAt: Date | null;
              resentCount: number;
            }>(
              `SELECT s.employee_id AS "employeeId", e.employee_number AS "employeeNumber",
                      e.given_name || ' ' || e.family_name AS name, s.has_login AS "hasLogin",
                      s.email_status AS "emailStatus", s.attempts, s.last_error_code AS "lastErrorCode",
                      s.sent_at AS "sentAt", s.resent_count AS "resentCount"
               FROM app.payslip_delivery_status($1) AS s
               JOIN app.employees e ON e.company_id = app.current_company_id() AND e.id = s.employee_id
               ORDER BY CASE s.email_status WHEN 'failed' THEN 0 WHEN 'no-login' THEN 1 ELSE 2 END,
                        e.family_name, e.given_name, e.employee_number`,
              [runId],
            )
          ).rows;
          const counts: Record<string, number> = {};
          for (const item of items)
            counts[item.emailStatus] = (counts[item.emailStatus] ?? 0) + 1;
          return { counts, items: items.slice(0, 500), total: items.length };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
  app.post(
    '/companies/:companyId/payroll-runs/:runId/payslip-deliveries/resend',
    { config: { permission: 'payroll.finalize' } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'payroll.finalize',
          requireCsrf: true,
        },
        async (tx, principal) => {
          let queued: number;
          try {
            await tx.query('SAVEPOINT resend');
            queued = (
              await tx.query<{ queued: number }>(
                'SELECT app.resend_payslip_notices($1) AS queued',
                [runId],
              )
            ).rows[0]!.queued;
            await tx.query('RELEASE SAVEPOINT resend');
          } catch (error) {
            await tx.query('ROLLBACK TO SAVEPOINT resend');
            if ((error as { code?: string }).code === '55000')
              throw new ApiError(
                409,
                'Payslip notices are sent only for finalized payroll that was not reversed.',
              );
            throw error;
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.payslip-notices-resent',
            targetType: 'payroll-run',
            targetId: runId,
            metadata: { queued: String(queued) },
          });
          return { queued };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  // ADR 0025: reversing finalized payroll that was not filed or relied on by
  // later payroll. The run and its snapshots stay exactly as finalized; the
  // reversal is recorded on it and its period can be paid again.
  app.post(
    '/companies/:companyId/payroll-runs/:runId/reverse',
    { config: { permission: 'payroll.reverse' } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const body = parse(
        z
          .object({
            expectedVersion: z.number().int().positive(),
            reason: z.string().trim().min(10).max(500),
            confirmed: z.literal(true),
          })
          .strict(),
        request.body,
      );
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'payroll.reverse',
          requireCsrf: true,
        },
        async (tx, principal) => {
          await tx.query(
            'SELECT id FROM app.payroll_runs WHERE company_id = app.current_company_id() AND id = $1 FOR UPDATE',
            [runId],
          );
          const { record } = await loadRun(tx, runId);
          if (record.status !== 'finalized' || record.cancelledAt)
            throw new ApiError(
              409,
              'Only finalized payroll can be reversed. Cancel a payroll that is not finalized instead.',
            );
          if (record.reversedAt)
            throw new ApiError(409, 'This payroll has already been reversed.');
          if (record.finalizedBy === principal.membershipId)
            throw new ApiError(
              409,
              "The person who finalized this payroll can't also reverse it. Ask another Owner or Administrator.",
            );
          assertPayrollRunReversible(
            {
              status: record.status,
              finalizedByMembershipId: record.finalizedBy,
              cancelled: !!record.cancelledAt,
              reversed: !!record.reversedAt,
            },
            principal.membershipId,
            body.reason,
          );
          if (Number(record.version) !== body.expectedVersion)
            throw new ApiError(
              409,
              'This payroll changed. Reload it and try again.',
            );
          const filed = (
            await tx.query<{ authority: string }>(
              `SELECT DISTINCT authority FROM app.payroll_filing_events
               WHERE company_id = app.current_company_id() AND payroll_run_id = $1
                 AND status IN ('submitted', 'accepted')
               ORDER BY authority`,
              [runId],
            )
          ).rows.map((r) => r.authority.toUpperCase());
          if (filed.length)
            throw new ApiError(
              409,
              `This payroll was recorded as filed with ${filed.join(', ')}, so it can't be reversed. Correct it in a later payroll with one-off amounts instead.`,
            );
          const later = (
            await tx.query<{ code: string }>(
              `SELECT DISTINCT p.code
               FROM app.payroll_runs r
               JOIN app.payroll_periods p ON p.company_id = r.company_id AND p.id = r.payroll_period_id
               WHERE r.company_id = app.current_company_id() AND r.id <> $1
                 AND r.status = 'finalized' AND r.reversed_at IS NULL
                 AND r.finalized_at > (SELECT finalized_at FROM app.payroll_runs WHERE company_id = app.current_company_id() AND id = $1)
                 AND EXISTS (
                   SELECT 1 FROM app.payroll_run_employees later_line
                   JOIN app.payroll_run_employees this_line
                     ON this_line.company_id = later_line.company_id
                    AND this_line.employee_id = later_line.employee_id
                    AND this_line.payroll_run_id = $1
                   WHERE later_line.company_id = r.company_id AND later_line.payroll_run_id = r.id)
               ORDER BY p.code LIMIT 5`,
              [runId],
            )
          ).rows.map((r) => r.code);
          if (later.length)
            throw new ApiError(
              409,
              `Later payroll (${later.join(', ')}) was calculated on top of this one. Reverse the later payroll first, or correct this one in a later payroll.`,
            );
          await tx.query(
            `UPDATE app.payroll_runs
             SET reversed_at = statement_timestamp(), reversed_by_membership_id = $2,
                 reversal_reason = $3, row_version = row_version + 1,
                 updated_at = statement_timestamp()
             WHERE company_id = app.current_company_id() AND id = $1`,
            [runId, principal.membershipId, body.reason],
          );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.run-reversed',
            targetType: 'payroll-run',
            targetId: runId,
          });
          return runView(tx, runId);
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
  app.post(
    '/companies/:companyId/payroll-runs/:runId/cancel',
    { config: { permission: 'payroll.create' } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const body = parse(
        z
          .object({
            expectedVersion: z.number().int().positive(),
            reason: z.string().trim().min(1).max(500),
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
          permission: 'payroll.create',
          requireCsrf: true,
        },
        async (tx, principal) => {
          const { record } = await loadRun(tx, runId);
          if (record.status === 'finalized' || record.cancelledAt)
            throw new ApiError(
              409,
              'Only an active draft, calculated or approved payroll can be cancelled.',
            );
          if (Number(record.version) !== body.expectedVersion)
            throw new ApiError(
              409,
              'Payroll changed. Reload before cancelling.',
            );
          await tx.query(
            `UPDATE app.payroll_runs SET cancelled_at=statement_timestamp(),cancellation_reason=$2,row_version=row_version+1,updated_at=statement_timestamp() WHERE company_id=app.current_company_id() AND id=$1`,
            [runId, body.reason],
          );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.run-cancelled',
            targetType: 'payroll-run',
            targetId: runId,
          });
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .send({ id: runId, cancelled: true });
    },
  );
  for (const action of ['calculate', 'approve', 'finalize'] as const) {
    app.post(
      `/companies/:companyId/payroll-runs/:runId/${action}`,
      {
        config: {
          permission:
            action === 'calculate'
              ? 'payroll.create'
              : action === 'approve'
                ? 'payroll.approve'
                : 'payroll.finalize',
        },
      },
      async (request, reply) => {
        const { companyId, runId } = parse(runParams, request.params);
        const body = parse(
          z
            .object({
              expectedVersion: z.number().int().positive(),
              confirmed: z.literal(true).optional(),
            })
            .strict(),
          request.body,
        );
        const result = await withAuthorizedCompanyTransaction(
          options.database,
          {
            companyId,
            environment: options.environment,
            request,
            permission:
              action === 'calculate'
                ? 'payroll.create'
                : action === 'approve'
                  ? 'payroll.approve'
                  : 'payroll.finalize',
            requireCsrf: true,
          },
          async (tx, principal) => {
            await tx.query(
              'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
              [`${companyId}:payroll`],
            );
            await tx.query(
              'SELECT id FROM app.payroll_runs WHERE company_id = app.current_company_id() AND id = $1 FOR UPDATE',
              [runId],
            );
            const { record, run, employees } = await loadRun(tx, runId);
            if (Number(record.version) !== body.expectedVersion)
              throw new ApiError(
                409,
                'Payroll changed since you opened it. Reload and review the latest calculation.',
              );
            if (record.cancelledAt)
              throw new ApiError(
                409,
                'Cancelled payroll is immutable. Prepare a replacement run.',
              );
            if (run.status === 'finalized')
              throw new ApiError(409, 'Finalized payroll is immutable.');
            // Share-lock sources through commit so concurrent edits cannot cross the finalization boundary.
            await tx.query(
              'SELECT id FROM app.employees WHERE company_id = app.current_company_id() FOR SHARE',
            );
            await tx.query(
              'SELECT id FROM app.employments WHERE company_id = app.current_company_id() FOR SHARE',
            );
            await tx.query(
              'SELECT id FROM app.salaries WHERE company_id = app.current_company_id() FOR SHARE',
            );
            await tx.query(
              'SELECT id FROM app.compensation_components WHERE company_id = app.current_company_id() FOR SHARE',
            );
            await tx.query(
              'SELECT employee_id FROM app.employee_payroll_details WHERE company_id = app.current_company_id() FOR SHARE',
            );
            await tx.query(
              'SELECT company_id FROM app.company_payroll_policies WHERE company_id = app.current_company_id() FOR SHARE',
            );
            const inputs = await prepareInputs(tx, run, options.keyring);
            if (action !== 'calculate') {
              if (!body.confirmed)
                throw new ApiError(
                  400,
                  'Confirm that the payroll and statutory deductions have been reviewed.',
                );
              if (!run.calculation)
                throw new ApiError(
                  409,
                  'Calculate and review payroll before approval.',
                );
              if (
                fingerprint(inputs) !==
                fingerprint(
                  employees.map((e) => decode<PreparedInput>(e.input)),
                )
              )
                throw new ApiError(
                  409,
                  'Employee details, compensation, tax history or the proration setting changed. Recalculate and review before approval.',
                );
              const employer = inputs[0]?.identity.employerDetails;
              if (
                !employer?.tpin ||
                !employer.napsaNumber ||
                !employer.nhimaNumber
              ) {
                throw new ApiError(
                  400,
                  'Add employer TPIN, NAPSA and NHIMA registrations in Settings, then recalculate before approval.',
                );
              }
              const incomplete = inputs.filter(
                (i) =>
                  !i.identity.details.tpin ||
                  !i.identity.details.napsaNumber ||
                  !i.identity.details.nhimaNumber,
              );
              if (incomplete.length)
                throw new ApiError(
                  400,
                  `${incomplete.map((i) => i.identity.employeeNumber).join(', ')}: add TPIN, NAPSA and NHIMA identifiers in the employee profile before approval.`,
                );
            }
            if (action === 'finalize') {
              finalizePayrollRun(
                run,
                principal.membershipId,
                new Date().toISOString(),
              );
              await tx.query(
                `UPDATE app.payroll_runs SET status='finalized', finalized_by_membership_id=$2, finalized_at=statement_timestamp(), row_version=row_version+1, updated_at=statement_timestamp() WHERE company_id = app.current_company_id() AND id=$1`,
                [runId, principal.membershipId],
              );
              await notifyPayrollTeam(
                tx,
                'payroll.finalized',
                runId,
                principal.membershipId,
              );
              // ADR 0028: tell each person with a login that their payslip
              // is ready, in the same transaction (one set-based statement).
              await tx.query('SELECT app.queue_payslip_notices($1)', [runId]);
            } else if (action === 'approve') {
              approvePayrollRun(
                run,
                principal.membershipId,
                new Date().toISOString(),
              );
              await tx.query(
                `UPDATE app.payroll_runs SET status='approved', approved_by_membership_id=$2, approved_at=statement_timestamp(), row_version=row_version+1, updated_at=statement_timestamp() WHERE company_id = app.current_company_id() AND id=$1`,
                [runId, principal.membershipId],
              );
              await notifyPayrollTeam(
                tx,
                'payroll.approved',
                runId,
                principal.membershipId,
              );
            } else {
              let calculated: Readonly<PayrollRun>;
              try {
                calculated = calculatePayrollRun(
                  run,
                  inputs,
                  zambianMonthlyPayrollCalculator,
                  principal.membershipId,
                  new Date().toISOString(),
                );
              } catch (error) {
                if (error instanceof DomainError)
                  throw new ApiError(
                    400,
                    `Payroll could not be calculated: ${error.message}. ${String(error.details?.rule ?? '').replaceAll('_', ' ')}. Review compensation and statutory rules.`,
                  );
                throw error;
              }
              await storeCalculation(
                tx,
                companyId,
                runId,
                employees,
                calculated.calculation!.entries,
              );
              await tx.query(
                `UPDATE app.payroll_runs SET status='calculated',calculation_version='ZAMBIA-MONTHLY-1',rounding_policy='ZMW-2DP-HALF-UP',calculated_by_membership_id=$2,calculated_at=statement_timestamp(),row_version=row_version+1,updated_at=statement_timestamp() WHERE company_id=app.current_company_id() AND id=$1`,
                [runId, principal.membershipId],
              );
            }
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: `payroll.run-${
                action === 'finalize'
                  ? 'finalized'
                  : action === 'approve'
                    ? 'approved'
                    : 'calculated'
              }`,
              targetType: 'payroll-run',
              targetId: runId,
            });
            return runView(tx, runId);
          },
        );
        return reply.header('cache-control', 'no-store').send(result);
      },
    );
  }
};

/**
 * Writes a calculation: per chunk of employees, one statement for the
 * employee snapshots, one to zero any earlier component lines and one
 * multi-row upsert of the new lines. The rows and values are exactly those
 * the per-employee statements wrote before; the database still checks every
 * written row (row triggers on run employees, statement-level checks on
 * component lines, ADR 0021), and the run's status update afterwards still
 * requires every selected employee to be calculated (ADR 0006).
 */
async function storeCalculation(
  tx: TenantTransaction,
  companyId: string,
  runId: string,
  employees: readonly RunEmployeeRow[],
  entries: readonly Readonly<PayrollRunCalculationEntry>[],
): Promise<void> {
  const byEmployee = new Map(employees.map((e) => [e.employeeId, e]));
  const rows = entries.map((entry) => {
    const employee = byEmployee.get(entry.input.employee.employeeId);
    if (!employee) throw new Error('Calculated employee is not in the run');
    if (employee.employmentId !== entry.input.employment.employmentId)
      throw new ApiError(
        409,
        'The selected employment changed. Review the payroll period and employment history.',
      );
    const lines = new Set<string>();
    for (const line of entry.outcome.breakdown) {
      // One line per kind and code (the upsert key). Never collapse two.
      const key = `${line.kind}:${line.code}`;
      if (lines.has(key))
        throw new Error('Calculation produced a duplicate component line');
      lines.add(key);
    }
    return { employee, entry };
  });
  for (const chunk of inChunks(rows)) {
    const ids = chunk.map((r) => r.employee.id);
    const updated = await tx.query(
      `UPDATE app.payroll_run_employees AS re SET status='calculated',input_snapshot=calculated.input_snapshot::jsonb,result_snapshot=calculated.result_snapshot::jsonb,row_version=re.row_version+1,updated_at=statement_timestamp() FROM unnest($1::uuid[], $2::text[], $3::text[]) AS calculated(id, input_snapshot, result_snapshot) WHERE re.company_id=app.current_company_id() AND re.id=calculated.id`,
      [
        ids,
        chunk.map((r) => encode(r.entry.input)),
        chunk.map((r) => encode(r.entry.outcome)),
      ],
    );
    if (updated.rowCount !== chunk.length)
      throw new Error('Payroll employee snapshots changed during calculation');
    // Retain obsolete non-finalized component identities at zero; current snapshots are authoritative.
    await tx.query(
      'UPDATE app.payroll_run_components SET amount_minor_units=0 WHERE company_id=app.current_company_id() AND payroll_run_employee_id = ANY($1::uuid[])',
      [ids],
    );
    const lines = chunk.flatMap((r) =>
      r.entry.outcome.breakdown.map((line) => ({
        employeeRowId: r.employee.id,
        line,
      })),
    );
    await tx.query(
      `INSERT INTO app.payroll_run_components(id,company_id,payroll_run_employee_id,payroll_run_id,code,kind,amount_minor_units,currency,currency_scale) SELECT line.id, $1, line.payroll_run_employee_id, $2, line.code, line.kind, line.amount_minor_units, 'ZMW', 2 FROM unnest($3::uuid[], $4::uuid[], $5::text[], $6::text[], $7::bigint[]) AS line(id, payroll_run_employee_id, code, kind, amount_minor_units) ON CONFLICT(company_id,payroll_run_employee_id,kind,code) DO UPDATE SET amount_minor_units=EXCLUDED.amount_minor_units,row_version=app.payroll_run_components.row_version+1,updated_at=statement_timestamp()`,
      [
        companyId,
        runId,
        lines.map(() => randomUUID()),
        lines.map((l) => l.employeeRowId),
        lines.map((l) => l.line.code),
        lines.map((l) => l.line.kind),
        lines.map((l) => l.line.amount.minorUnits.toString()),
      ],
    );
  }
}

/** Tells the rest of the payroll team that a run moved forward. */
async function notifyPayrollTeam(
  tx: TenantTransaction,
  kind: 'payroll.approved' | 'payroll.finalized',
  runId: string,
  actorMembershipId: string,
): Promise<void> {
  const period = (
    await tx.query<{ startsOn: string }>(
      `SELECT period.starts_on::text AS "startsOn"
       FROM app.payroll_runs AS run
       JOIN app.payroll_periods AS period
         ON period.company_id = run.company_id AND period.id = run.payroll_period_id
       WHERE run.company_id = app.current_company_id() AND run.id = $1`,
      [runId],
    )
  ).rows[0];
  const recipients = await membersWithPermission(
    tx,
    'payroll.view',
    actorMembershipId,
  );
  await notifyMembers(tx, kind, recipients, {
    runId,
    periodStartsOn: period?.startsOn ?? '',
  });
}
