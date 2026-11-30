import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type { Database } from '../infrastructure/database.js';
import {
  defaultProrationMethod,
  parseProrationMethod,
  prorationMethods,
} from '../modules/payroll/domain/proration.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

const params = z.object({ companyId: z.uuid() }).strict();
const body = z
  .object({
    expectedVersion: z.number().int().nonnegative(),
    prorationMethod: z.enum(prorationMethods),
  })
  .strict();

interface PolicyRow {
  method: string;
  version: number;
  updatedAt: Date;
}

/**
 * Company payroll policy (ADR 0018): how pay is prorated when someone starts,
 * leaves or changes pay during a month. Reading needs company.view; changing
 * it needs compensation.edit, because it changes what employees are paid.
 * No stored row means the default, calendar-days, at version 0.
 */
export const payrollPolicyRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  const view = (row: PolicyRow | undefined) => ({
    prorationMethod: row
      ? parseProrationMethod(row.method)
      : defaultProrationMethod,
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt ?? null,
  });
  const select =
    'SELECT proration_method AS method, version, updated_at AS "updatedAt" FROM app.company_payroll_policies WHERE company_id = app.current_company_id()';

  app.get(
    '/companies/:companyId/payroll-policy',
    { config: { permission: 'company.view' } },
    async (request, reply) => {
      const parsed = params.safeParse(request.params);
      if (!parsed.success)
        throw new ApiError(400, 'Invalid company identifier');
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId: parsed.data.companyId,
          environment: options.environment,
          request,
          permission: 'company.view',
        },
        async (tx) => view((await tx.query<PolicyRow>(select)).rows[0]),
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.put(
    '/companies/:companyId/payroll-policy',
    { config: { permission: 'compensation.edit' } },
    async (request, reply) => {
      const parsed = params.safeParse(request.params);
      if (!parsed.success)
        throw new ApiError(400, 'Invalid company identifier');
      const input = body.safeParse(request.body);
      if (!input.success)
        throw new ApiError(
          400,
          input.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; '),
        );
      const { companyId } = parsed.data;
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'compensation.edit',
          requireCsrf: true,
        },
        async (tx, principal) => {
          // Serialize with payroll calculation, approval and finalization.
          await tx.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            [`${companyId}:payroll`],
          );
          const existing = (await tx.query<PolicyRow>(`${select} FOR UPDATE`))
            .rows[0];
          if ((existing?.version ?? 0) !== input.data.expectedVersion)
            throw new ApiError(
              409,
              'The payroll policy changed. Reload before saving.',
            );
          const saved = existing
            ? await tx.query<PolicyRow>(
                `UPDATE app.company_payroll_policies SET proration_method = $1, version = version + 1, updated_by_membership_id = $2, updated_at = statement_timestamp() WHERE company_id = app.current_company_id() RETURNING proration_method AS method, version, updated_at AS "updatedAt"`,
                [input.data.prorationMethod, principal.membershipId],
              )
            : await tx.query<PolicyRow>(
                `INSERT INTO app.company_payroll_policies (company_id, proration_method, updated_by_membership_id) VALUES ($1, $2, $3) RETURNING proration_method AS method, version, updated_at AS "updatedAt"`,
                [companyId, input.data.prorationMethod, principal.membershipId],
              );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.policy-updated',
            targetType: 'company',
            targetId: companyId,
            metadata: { proration_method: input.data.prorationMethod },
          });
          return view(saved.rows[0]);
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
};
