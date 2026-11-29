import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type { Database } from '../infrastructure/database.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

const companyParams = z.object({ companyId: z.uuid() });

interface OwnEmployee {
  id: string;
  employeeNumber: string;
  givenName: string;
  middleName: string | null;
  familyName: string;
  status: string;
}

/**
 * The caller's own access in a company and, when their login is linked to an
 * employee, that employee's summary. The employee row is read through the
 * self-access RLS policy, so it can only ever be the caller's own.
 */
export const meRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  app.get(
    '/companies/:companyId/me',
    { config: { permission: 'self.profile.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'self.profile.view',
        },
        async (tx, principal) => {
          const roles = await tx.query<{ code: string }>(
            `SELECT role.code
             FROM app.membership_roles AS assignment
             JOIN app.roles AS role
               ON role.company_id = assignment.company_id
               AND role.id = assignment.role_id
               AND role.status = 'active'
             WHERE assignment.company_id = app.current_company_id()
               AND assignment.membership_id = $1
             ORDER BY role.code`,
            [principal.membershipId],
          );
          const employee = await tx.query<OwnEmployee>(
            `SELECT id, employee_number AS "employeeNumber",
                    given_name AS "givenName", middle_name AS "middleName",
                    family_name AS "familyName", status
             FROM app.employees
             WHERE company_id = app.current_company_id()
               AND id = app.current_employee_id()`,
          );
          return {
            membershipId: principal.membershipId,
            roles: roles.rows.map((row) => row.code),
            permissions: principal.permissionIdentifiers,
            employee: employee.rows[0] ?? null,
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
};
