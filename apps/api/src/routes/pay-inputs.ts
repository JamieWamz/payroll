import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type { Database } from '../infrastructure/database.js';
import { DomainError } from '../shared/domain/domain-error.js';
import {
  parseCurrencyCode,
  parseDecimalMoney,
  serializeMoney,
  type Money,
} from '../shared/domain/money.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

/**
 * One-off pay inputs (ADR 0024): bonus, overtime, commission, arrears or a
 * one-off deduction for one employee in one payroll period. Added to that
 * period's run unprorated; the run must be recalculated to include changes.
 */
const periodParams = z.object({ companyId: z.uuid(), periodId: z.uuid() });
const inputParams = periodParams.extend({ inputId: z.uuid() });
const statutoryCodes = [
  'PAYE',
  'NAPSA-EMPLOYEE',
  'NAPSA-EMPLOYER',
  'NHIMA-EMPLOYEE',
  'NHIMA-EMPLOYER',
  'BASE_SALARY',
];
const createSchema = z
  .object({
    employeeId: z.uuid(),
    code: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(
        z
          .string()
          .min(1)
          .max(64)
          .regex(/^[A-Z0-9]+([._-][A-Z0-9]+)*$/u)
          .refine((v) => !statutoryCodes.includes(v), {
            message: 'statutory codes are calculated, not entered',
          }),
      ),
    kind: z.enum(['earning', 'deduction']),
    amount: z.string().trim().max(20),
    description: z.string().trim().max(200).default(''),
  })
  .strict();

interface InputRow {
  id: string;
  employeeId: string;
  employeeNumber: string;
  name: string;
  code: string;
  kind: 'earning' | 'deduction';
  amount: string;
  description: string;
  createdAt: Date;
  version: string;
}

const zmw = parseCurrencyCode('ZMW');
const amountOf = (minor: string) =>
  serializeMoney({
    minorUnits: BigInt(minor),
    currency: zmw,
    scale: 2,
  } as Money);

function finalizedError(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === '55000')
    throw new ApiError(
      409,
      'Payroll for this period is finalized, so its one-off amounts can no longer change. Add the amount to a later payroll.',
    );
  if (code === '23505')
    throw new ApiError(
      409,
      'This person already has a one-off amount with that code in this payroll. Remove it first or use another code.',
    );
  throw error;
}

export const payInputRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  app.get(
    '/companies/:companyId/payroll-periods/:periodId/pay-inputs',
    { config: { permission: 'payroll.view' } },
    async (request, reply) => {
      const { companyId, periodId } = parse(periodParams, request.params);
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
            await tx.query<InputRow>(
              `SELECT i.id, i.employee_id AS "employeeId", e.employee_number AS "employeeNumber",
                      e.given_name || ' ' || e.family_name AS name, i.code, i.kind,
                      i.amount_minor_units::text AS amount, i.description,
                      i.created_at AS "createdAt", i.version::text AS version
               FROM app.payroll_pay_inputs i
               JOIN app.employees e ON e.company_id = i.company_id AND e.id = i.employee_id
               WHERE i.company_id = app.current_company_id() AND i.payroll_period_id = $1
                 AND i.removed_at IS NULL
               ORDER BY e.family_name, e.given_name, e.employee_number, i.kind, i.code
               LIMIT 5000`,
              [periodId],
            )
          ).rows,
      );
      return reply.header('cache-control', 'no-store').send({
        items: items.map((i) => ({
          ...i,
          amount: amountOf(i.amount),
          version: Number(i.version),
        })),
      });
    },
  );

  app.post(
    '/companies/:companyId/payroll-periods/:periodId/pay-inputs',
    { config: { permission: 'compensation.edit' } },
    async (request, reply) => {
      const { companyId, periodId } = parse(periodParams, request.params);
      const body = parse(createSchema, request.body);
      let minor: bigint;
      try {
        minor = parseDecimalMoney(body.amount, zmw, 2).minorUnits;
      } catch (error) {
        if (error instanceof DomainError)
          throw new ApiError(
            400,
            'Enter the amount in kwacha with at most two decimals, like 1500.00.',
          );
        throw error;
      }
      if (minor <= 0n)
        throw new ApiError(400, 'The amount must be more than zero.');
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
          const period = (
            await tx.query(
              'SELECT 1 FROM app.payroll_periods WHERE company_id = app.current_company_id() AND id = $1',
              [periodId],
            )
          ).rowCount;
          if (!period) throw new ApiError(404, 'Payroll period was not found');
          const employee = (
            await tx.query<{ status: string }>(
              'SELECT status FROM app.employees WHERE company_id = app.current_company_id() AND id = $1',
              [body.employeeId],
            )
          ).rows[0];
          if (!employee) throw new ApiError(404, 'Employee was not found');
          // Separation of duties (review fix): nobody adds one-off pay to
          // their own record.
          const own = (
            await tx.query<{ id: string | null }>(
              'SELECT app.current_employee_id() AS id',
            )
          ).rows[0]?.id;
          if (own === body.employeeId)
            throw new ApiError(
              403,
              'You cannot add one-off amounts to your own pay. Ask another Payroll Manager or the Owner.',
            );
          const id = randomUUID();
          try {
            await tx.query('SAVEPOINT pay_input');
            await tx.query(
              `INSERT INTO app.payroll_pay_inputs
               (id, company_id, payroll_period_id, employee_id, code, kind, amount_minor_units,
                description, created_by_membership_id)
               VALUES ($1, app.current_company_id(), $2, $3, $4, $5, $6, $7, $8)`,
              [
                id,
                periodId,
                body.employeeId,
                body.code,
                body.kind,
                minor.toString(),
                body.description,
                principal.membershipId,
              ],
            );
            await tx.query('RELEASE SAVEPOINT pay_input');
          } catch (error) {
            await tx.query('ROLLBACK TO SAVEPOINT pay_input');
            finalizedError(error);
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.pay-input-added',
            targetType: 'payroll-period',
            targetId: periodId,
            metadata: { code: body.code, kind: body.kind },
          });
          return { id, version: 1 };
        },
      );
      return reply.header('cache-control', 'no-store').status(201).send(result);
    },
  );

  app.post(
    '/companies/:companyId/payroll-periods/:periodId/pay-inputs/:inputId/remove',
    { config: { permission: 'compensation.edit' } },
    async (request, reply) => {
      const { companyId, periodId, inputId } = parse(
        inputParams,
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
          permission: 'compensation.edit',
          requireCsrf: true,
        },
        async (tx, principal) => {
          let updated: number | null;
          try {
            await tx.query('SAVEPOINT pay_input');
            updated = (
              await tx.query(
                `UPDATE app.payroll_pay_inputs
                 SET removed_at = statement_timestamp(), removed_by_membership_id = $4,
                     version = version + 1
                 WHERE company_id = app.current_company_id() AND payroll_period_id = $1
                   AND id = $2 AND version = $3 AND removed_at IS NULL`,
                [periodId, inputId, expectedVersion, principal.membershipId],
              )
            ).rowCount;
            await tx.query('RELEASE SAVEPOINT pay_input');
          } catch (error) {
            await tx.query('ROLLBACK TO SAVEPOINT pay_input');
            finalizedError(error);
          }
          if (!updated)
            throw new ApiError(
              409,
              'This amount changed or was already removed. Reload and try again.',
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.pay-input-removed',
            targetType: 'payroll-period',
            targetId: periodId,
          });
        },
      );
      return reply.header('cache-control', 'no-store').status(204).send();
    },
  );
};
