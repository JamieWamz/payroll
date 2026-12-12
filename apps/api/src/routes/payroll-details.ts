import type { DataKeyring } from '../shared/security/data-encryption.js';
import {
  openDetails,
  sealDetails,
} from '../shared/security/sensitive-fields.js';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Database } from '../infrastructure/database.js';
import type { Environment } from '../config/environment.js';
import { parseLocalDate } from '../shared/domain/local-date.js';
import { ApiError } from './api-error.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';
import { appendSuccessfulAuditEvent } from './audit.js';

const text = z
  .string()
  .trim()
  .max(160)
  .regex(/^[^\p{Cc}]*$/u);
const tpin = z
  .union([
    z.literal(''),
    z.string().regex(/^\d{10}$/, 'TPIN must contain 10 digits'),
  ])
  .default('');
const amount = z.string().regex(/^(0|[1-9]\d{0,12})(\.\d{1,2})?$/);
export const employeePayrollDetailsSchema = z
  .object({
    tpin,
    napsaNumber: text.default(''),
    nhimaNumber: text.default(''),
    nrc: text.default(''),
    email: z.union([z.email(), z.literal('')]).default(''),
    bankName: text.default(''),
    accountName: text.default(''),
    accountNumber: text.default(''),
    branchCode: text.default(''),
    bankCode: text.default(''),
    openingAsOf: z.string().max(10).default(''),
    openingTaxableIncome: amount.default('0.00'),
    openingPaye: amount.default('0.00'),
    openingNapsaEmployee: amount.default('0.00'),
    openingNapsaEmployer: amount.default('0.00'),
    openingNapsaEarnings: amount.default('0.00'),
  })
  .strict();
export type EmployeePayrollDetails = z.infer<
  typeof employeePayrollDetailsSchema
>;
const companySchema = z
  .object({
    tpin,
    napsaNumber: text.default(''),
    nhimaNumber: text.default(''),
    address: z.string().trim().max(500).default(''),
    contactEmail: z.union([z.email(), z.literal('')]).default(''),
  })
  .strict();
/** Field groups treated as sensitive personal data (ADR 0017). */
const sensitiveFieldGroups: Readonly<Record<string, readonly string[]>> = {
  nrc: ['nrc'],
  tpin: ['tpin'],
  napsa: ['napsaNumber'],
  nhima: ['nhimaNumber'],
  bank: ['bankName', 'accountName', 'accountNumber', 'branchCode', 'bankCode'],
};

/** Which sensitive groups hold a value; names only, never the values. */
export function sensitiveGroups(details: Record<string, unknown>): string[] {
  return Object.entries(sensitiveFieldGroups)
    .filter(([, fields]) =>
      fields.some((field) => {
        const value = details[field];
        return typeof value === 'string' && value.trim() !== '';
      }),
    )
    .map(([group]) => group);
}

export function maskSensitive(
  details: Record<string, unknown>,
): Record<string, unknown> {
  const masked = { ...details };
  for (const fields of Object.values(sensitiveFieldGroups))
    for (const field of fields) if (field in masked) masked[field] = '';
  return masked;
}

export const payrollDetailsRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
}> = async (app, options) => {
  for (const employee of [true, false]) {
    const path = employee
      ? '/companies/:companyId/employees/:employeeId/payroll-details'
      : '/companies/:companyId/payroll-settings';
    const paramsSchema = employee
      ? z.object({ companyId: z.uuid(), employeeId: z.uuid() })
      : z.object({ companyId: z.uuid() });
    const table = employee
      ? 'app.employee_payroll_details'
      : 'app.company_payroll_settings';
    const schema = employee ? employeePayrollDetailsSchema : companySchema;
    for (const method of ['GET', 'PUT'] as const) {
      app.route({
        method,
        url: path,
        config: {
          permission: employee
            ? method === 'PUT'
              ? 'compensation.edit'
              : 'compensation.view'
            : method === 'PUT'
              ? 'company.edit'
              : 'company.view',
        },
        handler: async (request, reply) => {
          const params = paramsSchema.safeParse(request.params);
          if (!params.success)
            throw new ApiError(400, 'Invalid company or employee identifier');
          const companyId = params.data.companyId;
          const employeeId =
            'employeeId' in params.data
              ? String(params.data.employeeId)
              : undefined;
          const write = method === 'PUT';
          const body = write
            ? z
                .object({
                  expectedVersion: z.number().int().nonnegative(),
                  details: schema,
                })
                .strict()
                .safeParse(request.body)
            : undefined;
          if (body && !body.success)
            throw new ApiError(
              400,
              body.error.issues
                .map((i) => `${i.path.join('.')}: ${i.message}`)
                .join('; '),
            );
          const result = await withAuthorizedCompanyTransaction(
            options.database,
            {
              companyId,
              environment: options.environment,
              request,
              requireCsrf: write,
              permission: employee
                ? write
                  ? 'compensation.edit'
                  : 'compensation.view'
                : write
                  ? 'company.edit'
                  : 'company.view',
            },
            async (tx, principal) => {
              if (employeeId) {
                const exists = await tx.query(
                  'SELECT id FROM app.employees WHERE company_id = app.current_company_id() AND id = $1',
                  [employeeId],
                );
                if (!exists.rows.length)
                  throw new ApiError(404, 'Employee was not found');
              }
              const values = employeeId ? [companyId, employeeId] : [companyId];
              const where = employeeId
                ? 'company_id = $1 AND employee_id = $2'
                : 'company_id = $1';
              await tx.query(
                'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
                [`${companyId}:${employeeId ?? 'company'}:details`],
              );
              const stored = (
                await tx.query<{
                  details: Record<string, unknown>;
                  version: number;
                }>(
                  `SELECT details, version FROM ${table} WHERE ${where}`,
                  values,
                )
              ).rows[0];
              // ADR 0029: NRC, TPIN and account numbers are sealed at rest.
              const existing =
                stored && employeeId
                  ? {
                      ...stored,
                      details: openDetails(options.keyring, stored.details),
                    }
                  : stored;
              const seesSensitive = (
                principal.permissionIdentifiers as readonly string[]
              ).includes('employee.sensitive.view');
              if (employeeId && body?.success && !seesSensitive)
                throw new ApiError(
                  403,
                  'Changing these details needs access to NRC, tax and bank details.',
                );
              if (!body?.success) {
                const current = existing ?? {
                  details: schema.parse({}),
                  version: 0,
                };
                if (!employeeId) return current;
                const groups = sensitiveGroups(current.details);
                if (!seesSensitive)
                  return {
                    ...current,
                    details: maskSensitive(current.details),
                    sensitiveHidden: true,
                  };
                if (groups.length)
                  await appendSuccessfulAuditEvent(tx, principal, request.id, {
                    eventType: 'employee.sensitive-viewed',
                    targetType: 'employee',
                    targetId: employeeId,
                    metadata: { fields: groups.join(',') },
                  });
                return current;
              }
              if ((existing?.version ?? 0) !== body.data.expectedVersion)
                throw new ApiError(
                  409,
                  'These details changed. Reload before saving.',
                );
              if (
                'openingAsOf' in body.data.details &&
                body.data.details.openingAsOf
              )
                parseLocalDate(String(body.data.details.openingAsOf));
              const json = JSON.stringify(
                employeeId
                  ? sealDetails(
                      options.keyring,
                      body.data.details,
                      stored?.details,
                    )
                  : body.data.details,
              );
              if (existing)
                await tx.query(
                  `UPDATE ${table} SET details = $${values.length + 1}::jsonb, version = version + 1 WHERE ${where}`,
                  [...values, json],
                );
              else
                await tx.query(
                  `INSERT INTO ${table} (company_id, ${employeeId ? 'employee_id, ' : ''}details) VALUES (${values.map((_, i) => `$${i + 1}`).join(', ')}, $${values.length + 1}::jsonb)`,
                  [...values, json],
                );
              await appendSuccessfulAuditEvent(tx, principal, request.id, {
                eventType: 'payroll.details-updated',
                targetType: employee ? 'employee' : 'company',
                targetId: employeeId ?? companyId,
              });
              return {
                details: body.data.details,
                version: (existing?.version ?? 0) + 1,
              };
            },
          );
          return reply.header('cache-control', 'no-store').send(result);
        },
      });
    }
  }
};
