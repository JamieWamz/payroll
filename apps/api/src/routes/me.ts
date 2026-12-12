import type { DataKeyring } from '../shared/security/data-encryption.js';
import {
  openDetails,
  openSnapshotIdentity,
} from '../shared/security/sensitive-fields.js';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import {
  toEmployeePayslip,
  summarizePayYears,
  toEmployeePayslipSummary,
  type EmployeePayslip,
} from '../modules/payroll/application/employee-payslip.js';
import {
  decode,
  type PreparedInput,
} from '../modules/payroll/application/preparation.js';
import type { PayrollCalculationOutcome } from '../modules/payroll/calculation/types.js';
import { payrollPdf } from '../modules/payroll/application/documents.js';
import { payYearPdf } from '../modules/payroll/application/employee-year-summary.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

const companyParams = z.object({ companyId: z.uuid() });
const payslipParams = companyParams.extend({ payslipId: z.uuid() });
const payYearParams = companyParams.extend({
  year: z.string().regex(/^[0-9]{4}$/),
});
const noQuery = z.object({}).strict();

/** The same answer for every payslip the caller can't have. */
export const payslipNotFound = 'Payslip not found.';

/**
 * The caller's own finalized payslips, newest first. The employee comes from
 * the session (app.current_employee_id()), never from the request. RLS
 * already limits an employee to their own finalized lines; the explicit
 * filters matter for Owners and Administrators, who also hold self.* and can
 * read every line through company.view. Without a linked employee,
 * current_employee_id() is NULL and nothing matches.
 */
export async function loadOwnPayslipEntries(
  tx: TenantTransaction,
  keyring: DataKeyring,
  payslipId?: string,
): Promise<
  {
    id: string;
    code: string;
    input: PreparedInput;
    outcome: PayrollCalculationOutcome;
  }[]
> {
  const rows = await tx.query<{
    id: string;
    code: string;
    input: unknown;
    outcome: unknown;
  }>(
    `SELECT line.id, period.code, line.input_snapshot AS input, line.result_snapshot AS outcome
     FROM app.payroll_run_employees AS line
     JOIN app.payroll_runs AS run
       ON run.company_id = line.company_id AND run.id = line.payroll_run_id
     JOIN app.payroll_periods AS period
       ON period.company_id = run.company_id AND period.id = run.payroll_period_id
     WHERE line.company_id = app.current_company_id()
       AND line.employee_id = app.current_employee_id()
       AND run.status = 'finalized'
       AND run.reversed_at IS NULL
       AND ($1::uuid IS NULL OR line.id = $1::uuid)
     ORDER BY period.payment_date DESC, line.id`,
    [payslipId ?? null],
  );
  return rows.rows.map((row) => ({
    id: row.id,
    code: row.code,
    input: openSnapshotIdentity(keyring, decode<PreparedInput>(row.input)),
    outcome: decode<PayrollCalculationOutcome>(row.outcome),
  }));
}

export async function loadOwnPayslips(
  tx: TenantTransaction,
  keyring: DataKeyring,
  payslipId?: string,
): Promise<EmployeePayslip[]> {
  return (await loadOwnPayslipEntries(tx, keyring, payslipId)).map((entry) =>
    toEmployeePayslip(entry.id, entry.input, entry.outcome),
  );
}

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
  keyring: DataKeyring;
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
          // The latest employment: what the employee's job is (or was).
          const job = await tx.query<{
            positionTitle: string;
            startsOn: string;
            endsOn: string | null;
          }>(
            `SELECT position_title AS "positionTitle", starts_on::text AS "startsOn",
                    ends_on::text AS "endsOn"
             FROM app.employments
             WHERE company_id = app.current_company_id()
               AND employee_id = app.current_employee_id()
             ORDER BY starts_on DESC
             LIMIT 1`,
          );
          return {
            membershipId: principal.membershipId,
            roles: roles.rows.map((row) => row.code),
            permissions: principal.permissionIdentifiers,
            employee: employee.rows[0] ?? null,
            job: employee.rows[0] ? (job.rows[0] ?? null) : null,
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  // Data Protection Act 2021 right of access (ADR 0031): everything the
  // company holds about the caller as an employee, in one JSON file. Only
  // their own rows, filtered here and by RLS; identifiers are opened.
  app.get(
    '/companies/:companyId/me/data-export',
    { config: { permission: 'self.profile.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      parse(noQuery, request.query);
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'self.profile.view',
        },
        async (tx, principal) => {
          const own = async <T extends object>(sql: string) =>
            (await tx.query<T>(sql)).rows;
          const employee = (
            await own<Record<string, unknown>>(
              `SELECT employee_number AS "employeeNumber", given_name AS "givenName",
                      middle_name AS "middleName", family_name AS "familyName", status,
                      created_at AS "createdAt"
               FROM app.employees
               WHERE company_id = app.current_company_id() AND id = app.current_employee_id()`,
            )
          )[0];
          if (!employee)
            throw new ApiError(
              404,
              'Your login is not linked to an employee record. Ask HR to link it.',
            );
          const details = (
            await own<{ details: unknown }>(
              `SELECT details FROM app.employee_payroll_details
               WHERE company_id = app.current_company_id() AND employee_id = app.current_employee_id()`,
            )
          )[0];
          const permissions =
            principal.permissionIdentifiers as readonly string[];
          const payslips = permissions.includes('self.payslips.view')
            ? (await loadOwnPayslips(tx, options.keyring)).map(
                toEmployeePayslipSummary,
              )
            : [];
          const exported = {
            exportedAt: new Date().toISOString(),
            note: 'Your personal data held by your employer in ZamPayroll. Finalized payslips are kept as issued; ask HR to correct anything that is wrong.',
            employee,
            employments: await own(
              `SELECT position_title AS "positionTitle", starts_on::text AS "startsOn",
                      ends_on::text AS "endsOn"
               FROM app.employments
               WHERE company_id = app.current_company_id() AND employee_id = app.current_employee_id()
               ORDER BY starts_on`,
            ),
            payrollDetails: details
              ? openDetails(options.keyring, details.details)
              : null,
            contactDetails:
              (
                await own(
                  `SELECT phone, personal_email AS "personalEmail", address,
                          town, province, kin1_name AS "kin1Name", kin1_relationship AS "kin1Relationship",
                          kin1_phone AS "kin1Phone", kin2_name AS "kin2Name",
                          kin2_relationship AS "kin2Relationship", kin2_phone AS "kin2Phone"
                   FROM app.employee_contact_details
                   WHERE company_id = app.current_company_id() AND employee_id = app.current_employee_id()`,
                )
              )[0] ?? null,
            leaveRequests: await own(
              `SELECT r.starts_on::text AS "startsOn", r.ends_on::text AS "endsOn",
                      r.half_days AS "halfDays", r.reason, r.status, r.decision_note AS "decisionNote",
                      t.name AS "leaveType"
               FROM app.leave_requests r
               JOIN app.leave_types t ON t.company_id = r.company_id AND t.id = r.leave_type_id
               WHERE r.company_id = app.current_company_id() AND r.employee_id = app.current_employee_id()
               ORDER BY r.starts_on`,
            ),
            sharedDocuments: await own(
              `SELECT title, category, file_name AS "fileName", uploaded_at AS "uploadedAt",
                      acknowledged_at AS "acknowledgedAt"
               FROM app.employee_documents
               WHERE company_id = app.current_company_id() AND employee_id = app.current_employee_id()
                 AND shared_with_employee AND removed_at IS NULL
               ORDER BY uploaded_at`,
            ),
            payslips,
          };
          const employeeId = (
            await own<{ id: string }>('SELECT app.current_employee_id() AS id')
          )[0]!.id;
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'employee.data-exported',
            targetType: 'employee',
            targetId: employeeId,
          });
          return exported;
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .header('content-disposition', 'attachment; filename="my-data.json"')
        .send(result);
    },
  );

  app.get(
    '/companies/:companyId/me/payslips',
    { config: { permission: 'self.payslips.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      parse(noQuery, request.query);
      const payslips = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'self.payslips.view',
        },
        async (tx) => {
          const entries = await loadOwnPayslipEntries(tx, options.keyring);
          return {
            items: entries.map((entry) =>
              toEmployeePayslipSummary(
                toEmployeePayslip(entry.id, entry.input, entry.outcome),
              ),
            ),
            years: summarizePayYears(entries),
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(payslips);
    },
  );

  app.get(
    '/companies/:companyId/me/payslips/:payslipId',
    { config: { permission: 'self.payslips.view' } },
    async (request, reply) => {
      const { companyId, payslipId } = parse(payslipParams, request.params);
      parse(noQuery, request.query);
      const payslip = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'self.payslips.view',
        },
        async (tx) =>
          (await loadOwnPayslips(tx, options.keyring, payslipId))[0],
      );
      if (!payslip) throw new ApiError(404, payslipNotFound);
      return reply.header('cache-control', 'no-store').send(payslip);
    },
  );

  app.get(
    '/companies/:companyId/me/payslips/:payslipId/pdf',
    { config: { permission: 'self.payslips.view' } },
    async (request, reply) => {
      const { companyId, payslipId } = parse(payslipParams, request.params);
      parse(noQuery, request.query);
      const entry = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'self.payslips.view',
        },
        async (tx, principal) => {
          const found = (
            await loadOwnPayslipEntries(tx, options.keyring, payslipId)
          )[0];
          if (!found) throw new ApiError(404, payslipNotFound);
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.document-downloaded',
            targetType: 'payslip',
            targetId: found.id,
            metadata: { kind: 'own-payslip', format: 'pdf', employees: 1 },
          });
          return found;
        },
      );
      const file = await payrollPdf(
        'payslips',
        [{ input: entry.input, outcome: entry.outcome }],
        entry.code,
        { audience: 'employee' },
      );
      return reply
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .header(
          'content-disposition',
          `attachment; filename="payslip-${entry.input.period.startsOn.slice(0, 7)}.pdf"`,
        )
        .type('application/pdf')
        .send(file);
    },
  );

  // A tax year's pay as one PDF, for a bank, landlord or embassy. Built from
  // the same finalized snapshots as the payslips; employer amounts left out.
  app.get(
    '/companies/:companyId/me/pay-years/:year/pdf',
    { config: { permission: 'self.payslips.view' } },
    async (request, reply) => {
      const { companyId, year } = parse(payYearParams, request.params);
      parse(noQuery, request.query);
      const entries = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'self.payslips.view',
        },
        async (tx, principal) => {
          const own = (await loadOwnPayslipEntries(tx, options.keyring)).filter(
            (entry) => entry.input.period.startsOn.slice(0, 4) === year,
          );
          if (!own.length) throw new ApiError(404, payslipNotFound);
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.document-downloaded',
            targetType: 'payslip',
            targetId: own[0]!.id,
            metadata: {
              kind: 'own-pay-year',
              format: 'pdf',
              payslips: own.length,
            },
          });
          return own;
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .header(
          'content-disposition',
          `attachment; filename="pay-summary-${year}.pdf"`,
        )
        .type('application/pdf')
        .send(await payYearPdf(year, entries));
    },
  );
};
