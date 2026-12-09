import { createHash, randomUUID } from 'node:crypto';
import rateLimit from '@fastify/rate-limit';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import type { PayrollCalculationOutcome } from '../modules/payroll/calculation/types.js';
import type { AuthorizationPrincipal } from '../modules/identity-access/security/index.js';
import { csv } from '../modules/payroll/application/documents.js';
import { decode } from '../modules/payroll/application/preparation.js';
import {
  comparePreviousPayroll,
  comparisonFieldLabels,
  comparisonFields,
  detectComparisonHeaderRow,
  headersOf,
  ngweeText,
  readPreviousPayrollRows,
  suggestComparisonColumns,
  type ComparisonColumns,
  type ComparisonLine,
  type ComparisonResult,
  type ComparisonStatus,
  type RunPerson,
} from '../modules/payroll/application/previous-payroll-comparison.js';
import {
  xlsx,
  type SheetCell,
} from '../modules/payroll/application/spreadsheet.js';
import { importLimits } from '../modules/workforce/import/limits.js';
import {
  readUpload,
  uploadKind,
} from '../modules/workforce/import/read-upload.js';
import type { ParsedWorkbook } from '../modules/workforce/import/workbook.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import {
  fileError,
  sanitizeFileName,
  uploadContentTypes,
} from './employee-imports.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

/** How long the uploaded grid is kept for review (ADR 0023). */
export const comparisonRetentionDays = 30;

const runParams = z.object({ companyId: z.uuid(), runId: z.uuid() });
const comparisonParams = runParams.extend({ comparisonId: z.uuid() });
const statusValues = [
  'same',
  'different',
  'only-in-file',
  'only-in-zampayroll',
  'unreadable',
] as const satisfies readonly ComparisonStatus[];
const viewQuery = z
  .object({
    status: z.enum(['all', 'needs-attention', ...statusValues]).default('all'),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();
const columnsSchema = z
  .object(
    Object.fromEntries(
      comparisonFields.map((f) => [
        f,
        z.number().int().min(0).max(500).optional(),
      ]),
    ) as Record<(typeof comparisonFields)[number], z.ZodOptional<z.ZodNumber>>,
  )
  .strict();
const patchSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    sheet: z.number().int().min(0).max(100).optional(),
    headerRow: z.number().int().min(0).max(1_000_000).optional(),
    columns: columnsSchema.optional(),
  })
  .strict();

interface ComparisonState {
  sheet: number;
  headerRow: number;
  columns: ComparisonColumns;
}
interface ComparisonRow {
  id: string;
  payrollRunId: string;
  fileName: string;
  fileKind: string;
  workbook: ParsedWorkbook | null;
  state: ComparisonState;
  summary: Record<string, number>;
  revision: number;
  createdAt: Date;
  expiresAt: Date;
}

function initialState(workbook: ParsedWorkbook): ComparisonState {
  let best = { sheet: 0, row: 0, fields: -1 };
  workbook.sheets.forEach((sheet, index) => {
    if (sheet.hidden) return;
    const found = detectComparisonHeaderRow(sheet);
    if (found.fields > best.fields) best = { sheet: index, ...found };
  });
  const sheet = workbook.sheets[best.sheet];
  return {
    sheet: best.sheet,
    headerRow: best.row,
    columns: sheet ? suggestComparisonColumns(headersOf(sheet, best.row)) : {},
  };
}

async function loadRunPeople(
  tx: TenantTransaction,
  runId: string,
): Promise<{ status: string; cancelled: boolean; people: RunPerson[] }> {
  const run = (
    await tx.query<{ status: string; cancelled: boolean }>(
      `SELECT status, cancelled_at IS NOT NULL AS cancelled FROM app.payroll_runs
       WHERE company_id = app.current_company_id() AND id = $1`,
      [runId],
    )
  ).rows[0];
  if (!run) throw new ApiError(404, 'Payroll run was not found');
  const rows = (
    await tx.query<{
      employeeId: string;
      identity: { name?: string; employeeNumber?: string } | null;
      outcome: unknown;
    }>(
      `SELECT employee_id AS "employeeId", input_snapshot->'identity' AS identity,
              result_snapshot AS outcome
       FROM app.payroll_run_employees
       WHERE company_id = app.current_company_id() AND payroll_run_id = $1
       ORDER BY employee_id`,
      [runId],
    )
  ).rows;
  const people = rows.map((row): RunPerson => {
    const outcome = row.outcome
      ? decode<PayrollCalculationOutcome>(row.outcome)
      : undefined;
    const basic = outcome?.breakdown
      .filter((line) => line.kind === 'earning' && line.code === 'BASE_SALARY')
      .reduce((sum, line) => sum + line.amount.minorUnits, 0n);
    return {
      employeeId: row.employeeId,
      employeeNumber: row.identity?.employeeNumber ?? '',
      name: row.identity?.name ?? '',
      amounts: outcome
        ? {
            basicSalary: basic ?? 0n,
            grossPay: outcome.grossPay.minorUnits,
            paye: outcome.paye.minorUnits,
            napsa: outcome.napsa.minorUnits,
            nhima: outcome.nhima.minorUnits,
            netPay: outcome.netPay.minorUnits,
          }
        : {},
    };
  });
  return { status: run.status, cancelled: run.cancelled, people };
}

async function loadComparison(
  tx: TenantTransaction,
  runId: string,
  id: string,
  lock: boolean,
): Promise<ComparisonRow> {
  const row = (
    await tx.query<ComparisonRow>(
      `SELECT id, payroll_run_id AS "payrollRunId", file_name AS "fileName",
              file_kind AS "fileKind", workbook, state, summary, revision,
              created_at AS "createdAt", expires_at AS "expiresAt"
       FROM app.payroll_comparisons
       WHERE company_id = app.current_company_id() AND payroll_run_id = $1 AND id = $2
       ${lock ? 'FOR UPDATE' : ''}`,
      [runId, id],
    )
  ).rows[0];
  if (!row) throw new ApiError(404, 'This comparison was not found.');
  return row;
}

function compute(
  row: ComparisonRow,
  people: readonly RunPerson[],
): ComparisonResult | undefined {
  const sheet = row.workbook?.sheets[row.state.sheet];
  if (!sheet) return undefined;
  const rows = readPreviousPayrollRows(
    sheet,
    row.state.headerRow,
    row.state.columns,
  );
  return comparePreviousPayroll(rows, people, row.state.columns);
}

const amountJson = (value: bigint | undefined) =>
  value === undefined ? null : ngweeText(value);

function lineJson(line: ComparisonLine) {
  return {
    status: line.status,
    rowNumber: line.rowNumber ?? null,
    employeeId: line.employeeId ?? null,
    employeeNumber: line.employeeNumber ?? null,
    name: line.name ?? null,
    matchedBy: line.matchedBy ?? null,
    problems: line.problems,
    amounts: Object.fromEntries(
      Object.entries(line.amounts).map(([field, value]) => [
        field,
        {
          previous: amountJson(value?.previous),
          current: amountJson(value?.current),
          difference: amountJson(value?.difference),
        },
      ]),
    ),
  };
}

const needsAttention = (status: ComparisonStatus) => status !== 'same';

function view(
  row: ComparisonRow,
  result: ComparisonResult | undefined,
  query: z.infer<typeof viewQuery>,
) {
  const sheet = row.workbook?.sheets[row.state.sheet];
  const lines = (result?.lines ?? []).filter((line) =>
    query.status === 'all'
      ? true
      : query.status === 'needs-attention'
        ? needsAttention(line.status)
        : line.status === query.status,
  );
  return {
    id: row.id,
    runId: row.payrollRunId,
    fileName: row.fileName,
    fileKind: row.fileKind,
    revision: row.revision,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    expired: row.workbook === null,
    state: row.state,
    sheets: (row.workbook?.sheets ?? []).map((s, index) => ({
      index,
      name: s.name,
      hidden: s.hidden,
    })),
    headers: sheet ? headersOf(sheet, row.state.headerRow) : [],
    fields: comparisonFields.map((key) => ({
      key,
      label: comparisonFieldLabels[key],
    })),
    counts: result?.counts ?? row.summary,
    compared: result?.compared ?? [],
    totals: Object.fromEntries(
      Object.entries(result?.totals ?? {}).map(([field, total]) => [
        field,
        {
          previous: ngweeText(total!.previous),
          current: ngweeText(total!.current),
          difference: ngweeText(total!.current - total!.previous),
        },
      ]),
    ),
    page: {
      status: query.status,
      offset: query.offset,
      limit: query.limit,
      matching: lines.length,
    },
    lines: lines.slice(query.offset, query.offset + query.limit).map(lineJson),
  };
}

const statusLabels: Readonly<Record<ComparisonStatus, string>> = {
  same: 'Same',
  different: 'Different',
  'only-in-file': 'Only in your file',
  'only-in-zampayroll': 'Only in ZamPayroll',
  unreadable: 'Could not read',
};

function reportRows(
  row: ComparisonRow,
  result: ComparisonResult,
  runLabel: string,
): SheetCell[][] {
  const fields = result.compared;
  const amount = (value: bigint | undefined): SheetCell =>
    value === undefined ? null : { amount: ngweeText(value) };
  return [
    [{ bold: 'Previous payroll comparison' }],
    ['ZamPayroll run', runLabel],
    ['Your file', row.fileName],
    ...statusValues.map((status): SheetCell[] => [
      statusLabels[status],
      String(result.counts[status]),
    ]),
    [],
    [
      { bold: 'Totals' },
      ...fields.flatMap((field): SheetCell[] => [
        { bold: `${comparisonFieldLabels[field]}, your file` },
        { bold: `${comparisonFieldLabels[field]}, ZamPayroll` },
        { bold: `${comparisonFieldLabels[field]}, difference` },
      ]),
    ],
    [
      '',
      ...fields.flatMap((field): SheetCell[] => {
        const total = result.totals[field];
        return total
          ? [
              amount(total.previous),
              amount(total.current),
              amount(total.current - total.previous),
            ]
          : [null, null, null];
      }),
    ],
    [],
    [
      { bold: 'Result' },
      { bold: 'Row in your file' },
      { bold: 'Employee number' },
      { bold: 'Name' },
      ...fields.flatMap((field): SheetCell[] => [
        { bold: `${comparisonFieldLabels[field]}, your file` },
        { bold: `${comparisonFieldLabels[field]}, ZamPayroll` },
        { bold: `${comparisonFieldLabels[field]}, difference` },
      ]),
      { bold: 'Problems' },
    ],
    ...result.lines.map((line): SheetCell[] => [
      statusLabels[line.status],
      line.rowNumber === undefined ? '' : String(line.rowNumber),
      line.employeeNumber ?? '',
      line.name ?? '',
      ...fields.flatMap((field): SheetCell[] => {
        const value = line.amounts[field];
        return [
          amount(value?.previous),
          amount(value?.current),
          amount(value?.difference),
        ];
      }),
      line.problems.join(' '),
    ]),
  ];
}

function csvText(rows: SheetCell[][]): string {
  return csv(
    rows.map((cells) =>
      cells.map((cell) =>
        cell === null
          ? ''
          : typeof cell === 'string'
            ? cell
            : 'bold' in cell
              ? typeof cell.bold === 'string'
                ? cell.bold
                : cell.bold.amount
              : cell.amount,
      ),
    ),
  );
}

export const payrollComparisonRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  await app.register(rateLimit, { global: false });
  app.addContentTypeParser(
    uploadContentTypes,
    { parseAs: 'buffer', bodyLimit: importLimits.uploadBytes },
    (_request, body, done) => done(null, body),
  );
  const authorize = <Result>(
    request: FastifyRequest,
    companyId: string,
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
        permission: write ? 'payroll.create' : 'payroll.view',
        ...(write ? { requireCsrf: true } : {}),
      },
      operation,
    );

  const purge = async () => {
    try {
      await options.database.withSystemTransaction((tx) =>
        tx.query('SELECT app.purge_expired_payroll_comparisons()'),
      );
    } catch {
      app.log.warn(
        { event: 'payroll_comparison_purge_failed' },
        'Expired payroll comparisons could not be purged',
      );
    }
  };
  let timer: NodeJS.Timeout | undefined;
  app.addHook('onReady', async () => {
    void purge();
    timer = setInterval(() => void purge(), 60 * 60 * 1000);
    timer.unref();
  });
  app.addHook('onClose', async () => clearInterval(timer));

  app.post(
    '/companies/:companyId/payroll-runs/:runId/comparisons',
    {
      bodyLimit: importLimits.uploadBytes,
      config: {
        permission: 'payroll.create',
        rateLimit: { max: 10, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      if (!(request.body instanceof Buffer))
        throw new ApiError(
          415,
          'Upload your previous payroll as Excel (.xlsx), CSV, Word (.docx) or PDF.',
        );
      const bytes = new Uint8Array(request.body);
      const rawName = request.headers['x-import-file-name'];
      const kind = uploadKind(
        request.headers['content-type'],
        typeof rawName === 'string' ? rawName : '',
      );
      const fileName = sanitizeFileName(rawName, kind);
      // Authorize before reading untrusted bytes; parse outside a transaction.
      await authorize(request, companyId, true, async () => undefined);
      let workbook: ParsedWorkbook;
      try {
        workbook = await readUpload(bytes, kind);
      } catch (error) {
        fileError(error, kind);
      }
      void purge();
      const result = await authorize(
        request,
        companyId,
        true,
        async (tx, principal) => {
          const run = await loadRunPeople(tx, runId);
          if (run.cancelled)
            throw new ApiError(409, 'This payroll run was cancelled.');
          if (run.status === 'draft')
            throw new ApiError(
              409,
              'Calculate this payroll first, then compare it with your previous payroll.',
            );
          const id = randomUUID();
          const state = initialState(workbook);
          const row: ComparisonRow = {
            id,
            payrollRunId: runId,
            fileName,
            fileKind: kind,
            workbook,
            state,
            summary: {},
            revision: 1,
            createdAt: new Date(),
            expiresAt: new Date(),
          };
          const computed = compute(row, run.people);
          try {
            await tx.query('SAVEPOINT comparison_insert');
            await tx.query(
              `INSERT INTO app.payroll_comparisons
               (id, company_id, payroll_run_id, created_by_membership_id, file_name,
                file_sha256, file_kind, workbook, state, summary, expires_at)
               VALUES ($1, app.current_company_id(), $2, $3, $4, $5, $6, $7::jsonb,
                 $8::jsonb, $9::jsonb, statement_timestamp() + make_interval(days => $10))`,
              [
                id,
                runId,
                principal.membershipId,
                fileName,
                createHash('sha256').update(bytes).digest('hex'),
                kind,
                JSON.stringify(workbook),
                JSON.stringify(state),
                JSON.stringify(computed?.counts ?? {}),
                comparisonRetentionDays,
              ],
            );
            await tx.query('RELEASE SAVEPOINT comparison_insert');
          } catch (error) {
            if ((error as { code?: string }).code === '23514') {
              await tx.query('ROLLBACK TO SAVEPOINT comparison_insert');
              throw new ApiError(
                413,
                'This file holds too much data to compare. Delete unused sheets, rows and columns, save, and upload again.',
              );
            }
            throw error;
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.comparison-uploaded',
            targetType: 'payroll-run',
            targetId: runId,
          });
          const stored = await loadComparison(tx, runId, id, false);
          return view(stored, computed, viewQuery.parse({}));
        },
      );
      return reply.header('cache-control', 'no-store').status(201).send(result);
    },
  );

  app.get(
    '/companies/:companyId/payroll-runs/:runId/comparisons',
    { config: { permission: 'payroll.view' } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const items = await authorize(request, companyId, false, async (tx) => {
        await loadRunPeople(tx, runId);
        return (
          await tx.query(
            `SELECT id, file_name AS "fileName", created_at AS "createdAt",
                    expires_at AS "expiresAt", workbook IS NULL AS expired, summary AS counts
             FROM app.payroll_comparisons
             WHERE company_id = app.current_company_id() AND payroll_run_id = $1
             ORDER BY created_at DESC LIMIT 20`,
            [runId],
          )
        ).rows;
      });
      return reply.header('cache-control', 'no-store').send({ items });
    },
  );

  app.get(
    '/companies/:companyId/payroll-runs/:runId/comparisons/:comparisonId',
    { config: { permission: 'payroll.view' } },
    async (request, reply) => {
      const { companyId, runId, comparisonId } = parse(
        comparisonParams,
        request.params,
      );
      const query = parse(viewQuery, request.query);
      const result = await authorize(request, companyId, false, async (tx) => {
        const row = await loadComparison(tx, runId, comparisonId, false);
        const run = await loadRunPeople(tx, runId);
        return view(row, compute(row, run.people), query);
      });
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.patch(
    '/companies/:companyId/payroll-runs/:runId/comparisons/:comparisonId',
    { config: { permission: 'payroll.create' } },
    async (request, reply) => {
      const { companyId, runId, comparisonId } = parse(
        comparisonParams,
        request.params,
      );
      const body = parse(patchSchema, request.body);
      const result = await authorize(
        request,
        companyId,
        true,
        async (tx, principal) => {
          const row = await loadComparison(tx, runId, comparisonId, true);
          if (row.revision !== body.expectedRevision)
            throw new ApiError(
              409,
              'This comparison changed. Reload it and try again.',
            );
          if (!row.workbook)
            throw new ApiError(
              410,
              'The uploaded file was cleared after 30 days. Upload it again to compare.',
            );
          const sheetIndex = body.sheet ?? row.state.sheet;
          const sheet = row.workbook.sheets[sheetIndex];
          if (!sheet) throw new ApiError(400, 'That sheet does not exist.');
          const headerRow =
            body.headerRow ??
            (body.sheet !== undefined && body.sheet !== row.state.sheet
              ? detectComparisonHeaderRow(sheet).row
              : row.state.headerRow);
          if (headerRow >= sheet.rows.length)
            throw new ApiError(
              400,
              'That heading row is past the end of the sheet.',
            );
          const columns: ComparisonColumns = body.columns
            ? Object.fromEntries(
                Object.entries(body.columns).filter(([, v]) => v !== undefined),
              )
            : headerRow !== row.state.headerRow ||
                sheetIndex !== row.state.sheet
              ? suggestComparisonColumns(headersOf(sheet, headerRow))
              : row.state.columns;
          const used = Object.values(columns);
          if (new Set(used).size !== used.length)
            throw new ApiError(400, 'Choose a different column for each item.');
          const updated: ComparisonRow = {
            ...row,
            state: { sheet: sheetIndex, headerRow, columns },
            revision: row.revision + 1,
          };
          const run = await loadRunPeople(tx, runId);
          const computed = compute(updated, run.people);
          await tx.query(
            `UPDATE app.payroll_comparisons
             SET state = $3::jsonb, summary = $4::jsonb, revision = revision + 1,
                 updated_at = statement_timestamp()
             WHERE company_id = app.current_company_id() AND payroll_run_id = $1 AND id = $2`,
            [
              runId,
              comparisonId,
              JSON.stringify(updated.state),
              JSON.stringify(computed?.counts ?? {}),
            ],
          );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.comparison-updated',
            targetType: 'payroll-run',
            targetId: runId,
          });
          return view(updated, computed, viewQuery.parse({}));
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.get(
    '/companies/:companyId/payroll-runs/:runId/comparisons/:comparisonId/report',
    { config: { permission: 'payroll.view' } },
    async (request, reply) => {
      const { companyId, runId, comparisonId } = parse(
        comparisonParams,
        request.params,
      );
      const { format } = parse(
        z.object({ format: z.enum(['csv', 'xlsx']).default('xlsx') }).strict(),
        request.query,
      );
      const rows = await authorize(
        request,
        companyId,
        false,
        async (tx, principal) => {
          const row = await loadComparison(tx, runId, comparisonId, false);
          const run = await loadRunPeople(tx, runId);
          const result = compute(row, run.people);
          if (!result)
            throw new ApiError(
              410,
              'The uploaded file was cleared after 30 days. Upload it again to compare.',
            );
          const label = (
            await tx.query<{ code: string }>(
              `SELECT p.code FROM app.payroll_runs r
               JOIN app.payroll_periods p ON p.company_id = r.company_id AND p.id = r.payroll_period_id
               WHERE r.company_id = app.current_company_id() AND r.id = $1`,
              [runId],
            )
          ).rows[0]!.code;
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.comparison-downloaded',
            targetType: 'payroll-run',
            targetId: runId,
          });
          return reportRows(row, result, label);
        },
      );
      reply
        .header('cache-control', 'no-store')
        .header(
          'content-disposition',
          `attachment; filename="previous-payroll-comparison.${format}"`,
        );
      return format === 'csv'
        ? reply.type('text/csv; charset=utf-8').send(csvText(rows))
        : reply
            .type(
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            )
            .send(xlsx('Comparison', rows));
    },
  );
};
