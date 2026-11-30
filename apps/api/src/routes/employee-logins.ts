import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type { Database } from '../infrastructure/database.js';
import { ApiError } from './api-error.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

const employeeParams = z.object({
  companyId: z.uuid(),
  employeeId: z.uuid(),
});

export type EmployeeLoginStatus = 'none' | 'invited' | 'active' | 'disabled';

/**
 * An employee's self-service login, as HR sees it from the employee profile:
 * whether one exists, and a way to disable it when the person leaves. Staff
 * logins (any role beyond Employee) are managed from Team instead.
 */
export const employeeLoginRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  app.get(
    '/companies/:companyId/employees/:employeeId/login',
    { config: { permission: 'employee.invite' } },
    async (request, reply) => {
      const { companyId, employeeId } = parse(employeeParams, request.params);
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'employee.invite',
        },
        async (tx) => {
          const employee = await tx.query(
            'SELECT 1 FROM app.employees WHERE company_id = app.current_company_id() AND id = $1',
            [employeeId],
          );
          if (!employee.rows.length)
            throw new ApiError(404, 'Employee not found.');
          const login = (
            await tx.query<{ status: string; staff: boolean }>(
              `SELECT membership.status, EXISTS (
                 SELECT 1 FROM app.membership_roles AS assignment
                 JOIN app.roles AS role
                   ON role.company_id = assignment.company_id AND role.id = assignment.role_id
                 WHERE assignment.company_id = membership.company_id
                   AND assignment.membership_id = membership.id
                   AND role.code <> 'employee'
               ) AS staff
               FROM app.company_memberships AS membership
               WHERE membership.company_id = app.current_company_id()
                 AND membership.employee_id = $1`,
              [employeeId],
            )
          ).rows[0];
          const invitation = (
            await tx.query<{ expiresAt: string }>(
              `SELECT expires_at AS "expiresAt" FROM app.company_invitations
               WHERE company_id = app.current_company_id() AND employee_id = $1
                 AND status = 'pending' AND expires_at > statement_timestamp()
               ORDER BY created_at DESC LIMIT 1`,
              [employeeId],
            )
          ).rows[0];
          const status: EmployeeLoginStatus = login
            ? login.status === 'active'
              ? 'active'
              : 'disabled'
            : invitation
              ? 'invited'
              : 'none';
          return {
            status,
            staff: login?.staff ?? false,
            invitationExpiresAt: invitation?.expiresAt ?? null,
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.post(
    '/companies/:companyId/employees/:employeeId/login/disable',
    { config: { permission: 'employee.invite' } },
    async (request, reply) => {
      const { companyId, employeeId } = parse(employeeParams, request.params);
      parse(z.object({}).strict(), request.body ?? {});
      const outcome = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'employee.invite',
          requireCsrf: true,
        },
        async (tx) => {
          let result: string;
          try {
            result = (
              await tx.query<{ outcome: string }>(
                'SELECT app.disable_employee_login($1, $2, $3) AS outcome',
                [employeeId, randomUUID(), request.id],
              )
            ).rows[0]!.outcome;
          } catch (error) {
            if ((error as { code?: unknown }).code === 'P0002')
              throw new ApiError(404, 'Employee not found.');
            throw error;
          }
          // Thrown inside the transaction, so nothing it did is kept.
          if (result === 'staff_login')
            throw new ApiError(
              409,
              'This login also has staff access. An Owner or Administrator can change it from Team.',
            );
          return result;
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .send({ status: outcome === 'no_login' ? 'none' : 'disabled' });
    },
  );
};
