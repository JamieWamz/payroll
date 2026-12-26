import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import {
  withoutBankDetails,
  type DocumentEntry,
} from '../modules/payroll/application/documents.js';
import {
  layoutSchema,
  layoutSheetCsv,
  layoutSheetXlsx,
  unfilledColumns,
  type LayoutColumn,
} from '../modules/payroll/application/payroll-layout.js';
import {
  decode,
  type PreparedInput,
} from '../modules/payroll/application/preparation.js';
import type { PayrollCalculationOutcome } from '../modules/payroll/calculation/types.js';
import type { DataKeyring } from '../shared/security/data-encryption.js';
import { openSnapshotIdentity } from '../shared/security/sensitive-fields.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { sendDownload } from './payroll-documents.js';
import { loadRun, parse, runParams } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

/*
 * The customer's own payroll layout (ADR 0038): which layout is kept, a way
 * to stop using it, and each payroll as a sheet in its columns.
 */

interface LayoutRecord {
  sourceFileName: string;
  savedAt: Date;
  version: string;
  inUse: boolean;
  columns: unknown;
}

async function loadLayout(
  tx: TenantTransaction,
): Promise<
  (Omit<LayoutRecord, 'columns'> & { columns: LayoutColumn[] }) | undefined
> {
  const row = (
    await tx.query<LayoutRecord>(
      `SELECT source_file_name AS "sourceFileName", saved_at AS "savedAt",
         version::text AS version, in_use AS "inUse", columns
       FROM app.company_payroll_layouts WHERE company_id = app.current_company_id()`,
    )
  ).rows[0];
  if (!row) return undefined;
  const columns = layoutSchema.safeParse(row.columns);
  if (!columns.success)
    throw new ApiError(500, 'The saved payroll layout could not be read.');
  return { ...row, columns: columns.data };
}

const companyParams = z.object({ companyId: z.uuid() });

export const payrollLayoutRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
}> = async (app, options) => {
  app.get(
    '/companies/:companyId/payroll-layout',
    { config: { permission: 'reports.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const layout = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'reports.view',
        },
        (tx) => loadLayout(tx),
      );
      return reply.header('cache-control', 'no-store').send({
        layout: layout
          ? {
              sourceFileName: layout.sourceFileName,
              savedAt: layout.savedAt,
              version: Number(layout.version),
              inUse: layout.inUse,
              columns: layout.columns.length,
              unfilled: unfilledColumns(layout.columns),
            }
          : null,
      });
    },
  );

  app.post(
    '/companies/:companyId/payroll-layout/stop',
    { config: { permission: 'company.edit' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const body = parse(
        z.object({ expectedVersion: z.number().int().positive() }).strict(),
        request.body,
      );
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'company.edit',
          requireCsrf: true,
        },
        async (tx, principal) => {
          const updated = await tx.query<{ version: string }>(
            `UPDATE app.company_payroll_layouts
             SET in_use = false, version = version + 1,
               saved_by_membership_id = app.current_membership_id(), saved_at = statement_timestamp()
             WHERE company_id = app.current_company_id() AND version = $1 AND in_use
             RETURNING version::text AS version`,
            [body.expectedVersion],
          );
          if (!updated.rows[0])
            throw new ApiError(
              409,
              'The payroll layout was changed in another window. Reload and try again.',
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.layout-stopped',
            targetType: 'company',
            targetId: companyId,
          });
          return { inUse: false, version: Number(updated.rows[0].version) };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  // A static path, so it wins over documents/:kind.
  app.get(
    '/companies/:companyId/payroll-runs/:runId/documents/layout-sheet',
    { config: { permission: 'reports.view' } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const { format } = parse(
        z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx') }).strict(),
        request.query,
      );
      const file = await withAuthorizedCompanyTransaction(
        options.database,
        {
          companyId,
          environment: options.environment,
          request,
          permission: 'reports.view',
        },
        async (tx, principal) => {
          const layout = await loadLayout(tx);
          if (!layout?.inUse)
            throw new ApiError(
              404,
              'No payroll layout is in use. Keep one when you import a payroll sheet.',
            );
          const loaded = await loadRun(tx, runId);
          if (loaded.record.cancelledAt)
            throw new ApiError(409, 'This payroll was cancelled.');
          if (loaded.run.status === 'draft')
            throw new ApiError(
              409,
              'Calculate this payroll before downloading it.',
            );
          // ADR 0019: bank details only for people who make payment files.
          const bankDetails = (
            principal.permissionIdentifiers as readonly string[]
          ).includes('payments.export');
          const entries: DocumentEntry[] = loaded.employees
            .map((e) => ({
              input: openSnapshotIdentity(
                options.keyring,
                decode<PreparedInput>(e.input),
              ),
              outcome: decode<PayrollCalculationOutcome>(e.outcome),
            }))
            .map((entry) => (bankDetails ? entry : withoutBankDetails(entry)))
            .sort((a, b) =>
              a.input.identity.employeeNumber.localeCompare(
                b.input.identity.employeeNumber,
                'en',
                { numeric: true },
              ),
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.document-downloaded',
            targetType: 'payroll-run',
            targetId: runId,
            metadata: {
              kind: 'layout-sheet',
              format,
              employees: entries.length,
              bank_details: bankDetails,
            },
          });
          const sheetOptions = { bankDetailsHidden: !bankDetails };
          return format === 'xlsx'
            ? layoutSheetXlsx(layout.columns, entries, sheetOptions)
            : layoutSheetCsv(layout.columns, entries, sheetOptions);
        },
      );
      return sendDownload(reply, `payroll-sheet-${runId}`, format, file);
    },
  );
};
