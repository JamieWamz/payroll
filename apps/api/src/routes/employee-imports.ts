import type { DataKeyring } from '../shared/security/data-encryption.js';
import {
  blindIndexes,
  openDetails,
  sealDetails,
} from '../shared/security/sensitive-fields.js';
import { createHash, randomUUID } from 'node:crypto';

import rateLimit from '@fastify/rate-limit';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import { parsePositiveZambianAmount } from '../modules/compensation/domain/zambian-money.js';
import {
  requirePermission,
  type AuthorizationPrincipal,
} from '../modules/identity-access/security/index.js';
import { csv } from '../modules/payroll/application/documents.js';
import { normalizeHeader } from '../modules/workforce/import/column-matching.js';
import {
  importFieldKeys,
  importFields,
  isImportField,
  updatableFields,
  type ImportField,
} from '../modules/workforce/import/fields.js';
import {
  ImportFileError,
  importFileErrorMessage,
  importLimits,
} from '../modules/workforce/import/limits.js';
import {
  assignGeneratedNumbers,
  buildCommitPlan,
  buildPreview,
  cleanSheet,
  defaultState,
  editableRowFields,
  lookupKeys,
  previewDigest,
  reportLines,
  suggestColumns,
  summarizeSheets,
  type ExistingComponent,
  type ExistingEmployee,
  type ImportState,
  type Preview,
  type ReportLine,
  type RowDecision,
} from '../modules/workforce/import/prepare.js';
import {
  payItemCodeLength,
  payItemFieldPattern,
  payItemNameLength,
  payItemProblems,
  type PayItemColumn,
} from '../modules/workforce/import/pay-items.js';
import { createCompensationComponent } from '../modules/compensation/domain/compensation-component.js';
import {
  hasPayrollAmounts,
  layoutFromImport,
} from '../modules/payroll/application/payroll-layout.js';
import {
  readUpload,
  uploadKind,
} from '../modules/workforce/import/read-upload.js';
import type {
  ImportFileKind,
  ParsedWorkbook,
} from '../modules/workforce/import/workbook.js';
import { parseEntityId } from '../shared/domain/entity-id.js';
import {
  createDateInterval,
  parseLocalDate,
} from '../shared/domain/local-date.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { insertEmployee, insertEmployment } from './company-workforce.js';
import {
  insertComponent,
  insertSalary,
  requireEmployment,
} from './compensation.js';
import {
  employeePayrollDetailsSchema,
  type EmployeePayrollDetails,
} from './payroll-details.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

interface Options {
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
}

interface DraftRecord {
  id: string;
  status: string;
  revision: number;
  fileName: string;
  fileSha256: string;
  fileKind: ImportFileKind;
  workbook: ParsedWorkbook | null;
  state: ImportState;
  expiresAt: Date;
  expired: boolean;
}

export const uploadContentTypes = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/pdf',
  'text/csv',
  'application/vnd.ms-excel',
  'application/octet-stream',
];

const companyParams = z.object({ companyId: z.uuid() });
const draftParams = z.object({ companyId: z.uuid(), draftId: z.uuid() });
const batchParams = z.object({ companyId: z.uuid(), batchId: z.uuid() });

const patchSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    sheet: z
      .number()
      .int()
      .min(0)
      .max(importLimits.sheets - 1)
      .optional(),
    headerRow: z
      .number()
      .int()
      .min(0)
      .max(importLimits.headerSearchRows - 1)
      .optional(),
    mapping: z
      .array(z.enum(importFieldKeys).nullable())
      .max(importLimits.columns)
      .optional(),
    // One entry per column: the monthly pay item it fills, or null (ADR 0038).
    payItems: z
      .array(
        z
          .object({
            kind: z.enum(['allowance', 'deduction']),
            code: z.string().trim().min(1).max(payItemCodeLength),
            name: z.string().trim().min(1).max(payItemNameLength),
          })
          .strict()
          .nullable(),
      )
      .max(importLimits.columns)
      .optional(),
    dateOrder: z.enum(['dmy', 'mdy']).optional(),
    nameOrder: z.enum(['auto', 'surname-first', 'surname-last']).optional(),
    employeeNumberSource: z.enum(['column', 'nrc', 'generate']).optional(),
    firstPayrollMonth: z
      .string()
      .regex(/^20\d{2}-(?:0[1-9]|1[0-2])$/)
      .optional(),
    opening: z
      .object({
        enabled: z.boolean(),
        blanksAsZero: z
          .object({
            openingTaxableIncome: z.boolean(),
            openingPaye: z.boolean(),
          })
          .strict(),
      })
      .strict()
      .optional(),
    fixes: z
      .array(
        z
          .object({
            row: z
              .number()
              .int()
              .positive()
              .max(importLimits.storedRowsPerSheet),
            field: z.union([
              z.enum(editableRowFields as [string, ...string[]]),
              // A pay item amount, by column.
              z.string().regex(/^payItem:\d{1,3}$/),
            ]),
            value: z.string().max(importLimits.fixCharacters).nullable(),
          })
          .strict(),
      )
      .max(importLimits.fixes)
      .optional(),
    skips: z
      .array(z.number().int().positive().max(importLimits.storedRowsPerSheet))
      .max(importLimits.storedRowsPerSheet)
      .optional(),
    decisions: z
      .array(
        z
          .object({
            row: z
              .number()
              .int()
              .positive()
              .max(importLimits.storedRowsPerSheet),
            action: z.enum(['skip', 'update']),
            fields: z
              .array(
                z.union([
                  z.enum(updatableFields),
                  z.string().regex(payItemFieldPattern).max(64),
                ]),
              )
              .max(updatableFields.length + importLimits.payItemColumns),
          })
          .strict(),
      )
      .max(importLimits.decisions)
      .optional(),
  })
  .strict();

const commitSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    previewDigest: z.string().regex(/^[a-f0-9]{64}$/),
    confirmed: z.literal(true),
    // ADR 0038: keep this sheet's columns for payroll downloads.
    saveLayout: z.boolean().optional(),
  })
  .strict();

/** Today in the business's calendar (Zambia), as YYYY-MM-DD. */
export function zambiaToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lusaka' }).format(
    now,
  );
}

export function sanitizeFileName(
  header: unknown,
  kind: ImportFileKind | undefined,
): string {
  let name = typeof header === 'string' ? header : '';
  try {
    name = decodeURIComponent(name);
  } catch {
    name = '';
  }
  name = name
    .replace(/[\p{Cc}\\/:*?"<>|]/gu, '')
    .trim()
    .slice(0, importLimits.fileNameCharacters);
  return name || `employees.${kind ?? 'xlsx'}`;
}

function requireCompensation(
  principal: Readonly<AuthorizationPrincipal>,
  write: boolean,
) {
  try {
    requirePermission(
      principal,
      write ? 'compensation.edit' : 'compensation.view',
    );
  } catch {
    throw new ApiError(
      403,
      'Compensation access is required to import salaries.',
    );
  }
}

function authorize<Result>(
  options: Options,
  request: FastifyRequest,
  companyId: string,
  write: boolean,
  operation: (
    tx: TenantTransaction,
    principal: Readonly<AuthorizationPrincipal>,
  ) => Promise<Result>,
) {
  return withAuthorizedCompanyTransaction(
    options.database,
    {
      companyId,
      environment: options.environment,
      request,
      permission: write ? 'employee.edit' : 'employee.view',
      ...(write ? { requireCsrf: true } : {}),
    },
    async (tx, principal) => {
      requireCompensation(principal, write);
      return operation(tx, principal);
    },
  );
}

export function fileError(error: unknown, kind?: ImportFileKind): never {
  if (error instanceof ImportFileError) {
    const status =
      error.code === 'FILE_TOO_LARGE' ? 413 : error.code === 'BUSY' ? 503 : 422;
    throw new ApiError(status, importFileErrorMessage(error.code, kind));
  }
  throw error;
}

async function loadMemory(tx: TenantTransaction) {
  const rows = (
    await tx.query<{ header: string; field: string }>(
      `SELECT normalized_header AS header, field FROM app.employee_import_column_memory
       WHERE company_id = app.current_company_id() ORDER BY updated_at DESC LIMIT $1`,
      [importLimits.columnMemoryEntries],
    )
  ).rows;
  return new Map(
    rows.flatMap((r): [string, ImportField][] =>
      isImportField(r.field) ? [[r.header, r.field]] : [],
    ),
  );
}

/** Headings the company imported as monthly pay items before (ADR 0038). */
async function loadPayItemMemory(tx: TenantTransaction) {
  const rows = (
    await tx.query<{
      header: string;
      kind: PayItemColumn['kind'];
      code: string;
      name: string;
    }>(
      `SELECT normalized_header AS header, pay_item_kind AS kind, pay_item_code AS code, pay_item_name AS name
       FROM app.employee_import_column_memory
       WHERE company_id = app.current_company_id() AND field = 'payItem'
       ORDER BY updated_at DESC LIMIT $1`,
      [importLimits.columnMemoryEntries],
    )
  ).rows;
  return new Map(
    rows.map((r): [string, PayItemColumn] => [
      r.header,
      { kind: r.kind, code: r.code, name: r.name },
    ]),
  );
}

const minorToDecimal = (minor: string) => {
  const digits = minor.padStart(3, '0');
  return `${digits.slice(0, -2).replace(/^0+(?=\d)/, '')}.${digits.slice(-2)}`;
};

async function loadExisting(
  tx: TenantTransaction,
  keys: { employeeNumbers: string[]; nrcs: string[]; tpins: string[] },
  keyring: DataKeyring,
): Promise<ExistingEmployee[]> {
  if (!keys.employeeNumbers.length && !keys.nrcs.length && !keys.tpins.length)
    return [];
  const rows = (
    await tx.query<{
      id: string;
      employeeNumber: string;
      givenName: string;
      familyName: string;
      status: string;
      version: string;
      employmentId: string | null;
      employmentStartsOn: string | null;
      employmentEndsOn: string | null;
      employmentVersion: string | null;
      salaryId: string | null;
      salaryMinor: string | null;
      salaryStartsOn: string | null;
      salaryEndsOn: string | null;
      salaryVersion: string | null;
      details: unknown;
      detailsVersion: number | null;
      lastFinalized: string | null;
    }>(
      `SELECT e.id, e.employee_number AS "employeeNumber", e.given_name AS "givenName",
         e.family_name AS "familyName", e.status, e.version::text AS version,
         emp.id AS "employmentId", emp.starts_on::text AS "employmentStartsOn",
         emp.ends_on::text AS "employmentEndsOn", emp.version::text AS "employmentVersion",
         sal.id AS "salaryId", sal.amount_minor_units::text AS "salaryMinor",
         sal.starts_on::text AS "salaryStartsOn", sal.ends_on::text AS "salaryEndsOn",
         sal.version::text AS "salaryVersion", d.details, d.version AS "detailsVersion",
         (SELECT max(p.ends_on)::text
            FROM app.payroll_run_employees re
            JOIN app.payroll_runs r ON r.company_id = re.company_id AND r.id = re.payroll_run_id
            JOIN app.payroll_periods p ON p.company_id = r.company_id AND p.id = r.payroll_period_id
           WHERE re.company_id = e.company_id AND re.employee_id = e.id AND r.status = 'finalized' AND r.reversed_at IS NULL) AS "lastFinalized"
       FROM app.employees e
       LEFT JOIN app.employee_payroll_details d ON d.company_id = e.company_id AND d.employee_id = e.id
       LEFT JOIN LATERAL (
         SELECT m.id, m.starts_on, m.ends_on, m.version FROM app.employments m
         WHERE m.company_id = e.company_id AND m.employee_id = e.id
         ORDER BY m.starts_on DESC LIMIT 1) emp ON true
       LEFT JOIN LATERAL (
         SELECT s.id, s.amount_minor_units, s.starts_on, s.ends_on, s.version FROM app.salaries s
         WHERE s.company_id = e.company_id AND s.employment_id = emp.id
         ORDER BY s.starts_on DESC LIMIT 1) sal ON true
       WHERE e.company_id = app.current_company_id()
         AND (e.employee_number = ANY($1::text[])
           OR d.details->>'nrc' = ANY($2::text[])
           OR d.details->>'tpin' = ANY($3::text[])
           OR d.details->>'nrcIndex' = ANY($4::text[])
           OR d.details->>'tpinIndex' = ANY($5::text[]))
       LIMIT 1000`,
      // ADR 0029: sealed NRC and TPIN are found by their blind index (under
      // every configured key); plain values written earlier still match.
      [
        keys.employeeNumbers,
        keys.nrcs,
        keys.tpins,
        keys.nrcs.flatMap((v) => blindIndexes(keyring.indexKeys, 'nrc', v)),
        keys.tpins.flatMap((v) => blindIndexes(keyring.indexKeys, 'tpin', v)),
      ],
    )
  ).rows;
  // Pay items of each person's current employment, for pay item updates.
  const components = new Map<string, ExistingComponent[]>();
  const employmentIds = rows.flatMap((r) =>
    r.employmentId ? [r.employmentId] : [],
  );
  if (employmentIds.length)
    for (const c of (
      await tx.query<ExistingComponent & { employmentId: string }>(
        `SELECT id, employment_id AS "employmentId", kind, code, name,
           amount_minor_units::text AS amount, starts_on::text AS "startsOn",
           ends_on::text AS "endsOn", version::text AS version
         FROM app.compensation_components
         WHERE company_id = app.current_company_id() AND employment_id = ANY($1::uuid[])
         ORDER BY starts_on`,
        [employmentIds],
      )
    ).rows) {
      const { employmentId, ...component } = c;
      const list = components.get(employmentId) ?? [];
      list.push({ ...component, amount: minorToDecimal(component.amount) });
      components.set(employmentId, list);
    }
  return rows.map((r) => {
    const details = employeePayrollDetailsSchema.safeParse(
      openDetails(keyring, r.details ?? {}),
    );
    return {
      id: r.id,
      employeeNumber: r.employeeNumber,
      givenName: r.givenName,
      familyName: r.familyName,
      status: r.status,
      version: r.version,
      ...(r.employmentId
        ? {
            employment: {
              id: r.employmentId,
              startsOn: r.employmentStartsOn!,
              endsOn: r.employmentEndsOn,
              version: r.employmentVersion!,
            },
          }
        : {}),
      ...(r.salaryId
        ? {
            salary: {
              id: r.salaryId,
              amount: minorToDecimal(r.salaryMinor!),
              startsOn: r.salaryStartsOn!,
              endsOn: r.salaryEndsOn,
              version: r.salaryVersion!,
            },
          }
        : {}),
      ...(details.success && r.details ? { details: details.data } : {}),
      ...(r.detailsVersion ? { detailsVersion: r.detailsVersion } : {}),
      ...(r.employmentId && components.has(r.employmentId)
        ? { components: components.get(r.employmentId)! }
        : {}),
      ...(r.lastFinalized ? { lastFinalizedPeriodEnd: r.lastFinalized } : {}),
    };
  });
}

async function computePreview(
  tx: TenantTransaction,
  companyId: string,
  draft: DraftRecord,
  keyring: DataKeyring,
) {
  const memory = await loadMemory(tx);
  const cleaned = cleanSheet({
    workbook: draft.workbook!,
    state: draft.state,
    memory,
    today: zambiaToday(),
  });
  if (draft.state.employeeNumberSource === 'generate') {
    const used = (
      await tx.query<{ n: string }>(
        `SELECT employee_number AS n FROM app.employees WHERE company_id = app.current_company_id() AND employee_number LIKE 'EMP-%'`,
      )
    ).rows.map((r) => r.n);
    assignGeneratedNumbers(cleaned, new Set(used));
  }
  const existing = await loadExisting(tx, lookupKeys(cleaned), keyring);
  const preview = buildPreview(cleaned, existing, draft.state);
  const digest = previewDigest({
    companyId,
    fileSha256: draft.fileSha256,
    state: draft.state,
    existing,
    preview,
  });
  return { preview, digest, existing };
}

async function loadDraft(
  tx: TenantTransaction,
  draftId: string,
  lock: boolean,
): Promise<DraftRecord> {
  const draft = (
    await tx.query<DraftRecord>(
      `SELECT id, status, revision, file_name AS "fileName", file_sha256 AS "fileSha256",
         file_kind AS "fileKind", workbook, state, expires_at AS "expiresAt",
         expires_at < statement_timestamp() AS expired
       FROM app.employee_import_drafts
       WHERE company_id = app.current_company_id() AND id = $1${lock ? ' FOR UPDATE' : ''}`,
      [draftId],
    )
  ).rows[0];
  if (!draft) throw new ApiError(404, 'This import was not found.');
  if (draft.status === 'committed')
    throw new ApiError(409, 'This import has already been completed.');
  if (draft.status !== 'open' || draft.expired || !draft.workbook)
    throw new ApiError(410, 'This import has expired. Upload the file again.');
  return draft;
}

function draftResponse(draft: DraftRecord, preview: Preview, digest: string) {
  const sheet = draft.workbook!.sheets[draft.state.sheet]!;
  return {
    // The top of the chosen sheet, so the user can confirm the heading row.
    sheetPreview: sheet.rows
      .slice(0, importLimits.headerSearchRows)
      .map((row) =>
        row
          .slice(0, 8)
          .map((c) => (!c ? '' : c.k === 'f' ? '(formula)' : c.v.slice(0, 60))),
      ),
    draftId: draft.id,
    revision: draft.revision,
    fileName: draft.fileName,
    kind: draft.fileKind,
    expiresAt: draft.expiresAt,
    sheets: summarizeSheets(draft.workbook!),
    state: draft.state,
    fields: importFields,
    limits: { employeesPerImport: importLimits.employeesPerImport },
    preview,
    previewDigest: digest,
  };
}

function applyPatch(
  draft: DraftRecord,
  body: z.infer<typeof patchSchema>,
  memory: ReadonlyMap<string, ImportField>,
  payItemMemory: ReadonlyMap<string, PayItemColumn>,
): ImportState {
  const workbook = draft.workbook!;
  let state: ImportState = draft.state;
  if (body.sheet !== undefined && body.sheet !== state.sheet) {
    if (body.sheet >= workbook.sheets.length)
      throw new ApiError(400, 'That sheet does not exist in this file.');
    const fresh = defaultState(
      workbook,
      memory,
      body.sheet,
      undefined,
      payItemMemory,
    );
    state = {
      ...fresh,
      ...(state.firstPayrollMonth
        ? { firstPayrollMonth: state.firstPayrollMonth }
        : {}),
      opening: state.opening,
    };
  }
  if (body.headerRow !== undefined && body.headerRow !== state.headerRow) {
    if (body.headerRow >= workbook.sheets[state.sheet]!.rows.length)
      throw new ApiError(400, 'That row is not in this sheet.');
    const fresh = defaultState(
      workbook,
      memory,
      state.sheet,
      body.headerRow,
      payItemMemory,
    );
    state = {
      ...state,
      headerRow: body.headerRow,
      mapping: fresh.mapping,
      payItems: fresh.payItems ?? [],
      fixes: {},
      skips: [],
      decisions: {},
    };
  }
  if (body.mapping) {
    const chosen = body.mapping.filter((f): f is ImportField => f !== null);
    if (new Set(chosen).size !== chosen.length)
      throw new ApiError(400, 'Each field can be chosen for one column only.');
    const mapping = body.mapping;
    state = {
      ...state,
      mapping,
      // A column given a field stops being a pay item.
      ...(body.payItems
        ? {}
        : {
            payItems: (state.payItems ?? []).map((item, column) =>
              mapping[column] ? null : item,
            ),
          }),
    };
  }
  if (body.payItems) {
    const items = body.payItems.map((item) =>
      item
        ? { kind: item.kind, code: item.code.toUpperCase(), name: item.name }
        : null,
    );
    if (items.filter(Boolean).length > importLimits.payItemColumns)
      throw new ApiError(
        400,
        `Choose at most ${importLimits.payItemColumns} pay item columns in one import.`,
      );
    state = { ...state, payItems: items };
  }
  if (body.payItems || body.mapping) {
    const items = state.payItems ?? [];
    if (items.some((item, column) => item && state.mapping[column]))
      throw new ApiError(
        400,
        'A column can fill a field or a pay item, not both.',
      );
    const { headers } = suggestColumns(
      workbook.sheets[state.sheet]!,
      state.headerRow,
      memory,
    );
    const problems = payItemProblems(items, headers);
    if (problems.length) throw new ApiError(400, problems.join(' '));
  }
  const fixes: Record<string, string> = { ...state.fixes };
  for (const fix of body.fixes ?? []) {
    const key = `${fix.row}:${fix.field}`;
    if (fix.value === null) delete fixes[key];
    else fixes[key] = fix.value;
  }
  if (Object.keys(fixes).length > importLimits.fixes)
    throw new ApiError(400, 'Too many edits in one import.');
  const decisions: Record<string, RowDecision> = { ...state.decisions };
  for (const decision of body.decisions ?? [])
    decisions[String(decision.row)] = {
      action: decision.action,
      fields: [...new Set(decision.fields)] as RowDecision['fields'],
    };
  return {
    ...state,
    ...(body.dateOrder ? { dateOrder: body.dateOrder } : {}),
    ...(body.nameOrder ? { nameOrder: body.nameOrder } : {}),
    ...(body.employeeNumberSource
      ? { employeeNumberSource: body.employeeNumberSource }
      : {}),
    ...(body.firstPayrollMonth
      ? { firstPayrollMonth: body.firstPayrollMonth }
      : {}),
    ...(body.opening ? { opening: body.opening } : {}),
    ...(body.skips ? { skips: [...new Set(body.skips)] } : {}),
    fixes,
    decisions,
  };
}

const dayBefore = (iso: string) => {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
};

const blockedMessages: Readonly<Record<string, string>> = {
  'in-payroll': 'Undo is no longer available because payroll already includes',
  changed:
    "Undo isn't available because these employees were changed after the import:",
  linked:
    "Undo isn't available because these employees now have a login, an invitation or details of their own. Archive them instead:",
};

export const employeeImportWizardRoutes: FastifyPluginAsync<Options> = async (
  app,
  options,
) => {
  await app.register(rateLimit, { global: false });
  app.addContentTypeParser(
    uploadContentTypes,
    { parseAs: 'buffer', bodyLimit: importLimits.uploadBytes },
    (_request, body, done) => done(null, body),
  );

  const purge = async () => {
    try {
      await options.database.withSystemTransaction((tx) =>
        tx.query('SELECT app.purge_expired_import_drafts()'),
      );
    } catch {
      app.log.warn(
        { event: 'employee_import_purge_failed' },
        'Expired import drafts could not be purged',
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
    '/companies/:companyId/employee-imports',
    {
      bodyLimit: importLimits.uploadBytes,
      config: {
        permission: 'employee.edit',
        rateLimit: { max: 10, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      if (!(request.body instanceof Buffer))
        throw new ApiError(
          415,
          'Upload an Excel workbook (.xlsx), a CSV file, a Word document (.docx) or a PDF.',
        );
      const bytes = new Uint8Array(request.body);
      const rawName = request.headers['x-import-file-name'];
      const kind = uploadKind(
        request.headers['content-type'],
        typeof rawName === 'string' ? rawName : '',
      );
      const fileName = sanitizeFileName(rawName, kind);
      // Authorize before reading untrusted bytes; parse outside a transaction.
      await authorize(options, request, companyId, true, async () => undefined);
      let workbook: ParsedWorkbook;
      try {
        workbook = await readUpload(bytes, kind);
      } catch (error) {
        fileError(error, kind);
      }
      void purge();
      const result = await authorize(
        options,
        request,
        companyId,
        true,
        async (tx, principal) => {
          const memory = await loadMemory(tx);
          const state = defaultState(
            workbook,
            memory,
            undefined,
            undefined,
            await loadPayItemMemory(tx),
          );
          const id = randomUUID();
          const sha = createHash('sha256').update(bytes).digest('hex');
          try {
            await tx.query('SAVEPOINT draft_insert');
            await tx.query(
              `INSERT INTO app.employee_import_drafts
               (id, company_id, created_by_membership_id, file_name, file_sha256, file_kind, workbook, state, expires_at)
             VALUES ($1, app.current_company_id(), $2, $3, $4, $5, $6::jsonb, $7::jsonb,
               statement_timestamp() + make_interval(mins => $8))`,
              [
                id,
                principal.membershipId,
                fileName,
                sha,
                kind,
                JSON.stringify(workbook),
                JSON.stringify(state),
                importLimits.draftTtlMinutes,
              ],
            );
            await tx.query('RELEASE SAVEPOINT draft_insert');
          } catch (error) {
            if ((error as { code?: string }).code === '23514') {
              await tx.query('ROLLBACK TO SAVEPOINT draft_insert');
              throw new ApiError(
                413,
                'This sheet holds too much data to review. Delete unused rows and columns, save, and upload again.',
              );
            }
            throw error;
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'workforce.employee-import-uploaded',
            targetType: 'employee-import',
            targetId: id,
          });
          const draft = await loadDraft(tx, id, false);
          const { preview, digest } = await computePreview(
            tx,
            companyId,
            draft,
            options.keyring,
          );
          return draftResponse(draft, preview, digest);
        },
      );
      return reply.header('cache-control', 'no-store').status(201).send(result);
    },
  );

  app.get(
    '/companies/:companyId/employee-imports/:draftId',
    { config: { permission: 'employee.view' } },
    async (request, reply) => {
      const { companyId, draftId } = parse(draftParams, request.params);
      const result = await authorize(
        options,
        request,
        companyId,
        false,
        async (tx) => {
          const draft = await loadDraft(tx, draftId, false);
          const { preview, digest } = await computePreview(
            tx,
            companyId,
            draft,
            options.keyring,
          );
          return draftResponse(draft, preview, digest);
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.patch(
    '/companies/:companyId/employee-imports/:draftId',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId, draftId } = parse(draftParams, request.params);
      const body = parse(patchSchema, request.body);
      const result = await authorize(
        options,
        request,
        companyId,
        true,
        async (tx) => {
          const draft = await loadDraft(tx, draftId, true);
          if (draft.revision !== body.expectedRevision)
            throw new ApiError(
              409,
              'This import was changed in another window. Reload it before continuing.',
            );
          const memory = await loadMemory(tx);
          const state = applyPatch(
            draft,
            body,
            memory,
            await loadPayItemMemory(tx),
          );
          const updated = (
            await tx.query<{ revision: number; expiresAt: Date }>(
              `UPDATE app.employee_import_drafts
           SET state = $2::jsonb, revision = revision + 1, updated_at = statement_timestamp(),
               expires_at = statement_timestamp() + make_interval(mins => $3)
           WHERE company_id = app.current_company_id() AND id = $1
           RETURNING revision, expires_at AS "expiresAt"`,
              [draftId, JSON.stringify(state), importLimits.draftTtlMinutes],
            )
          ).rows[0]!;
          const next = {
            ...draft,
            state,
            revision: updated.revision,
            expiresAt: updated.expiresAt,
          };
          const { preview, digest } = await computePreview(
            tx,
            companyId,
            next,
            options.keyring,
          );
          return draftResponse(next, preview, digest);
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.post(
    '/companies/:companyId/employee-imports/:draftId/cancel',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId, draftId } = parse(draftParams, request.params);
      await authorize(
        options,
        request,
        companyId,
        true,
        async (tx, principal) => {
          const cancelled = await tx.query(
            `UPDATE app.employee_import_drafts SET status = 'cancelled', workbook = NULL, updated_at = statement_timestamp()
         WHERE company_id = app.current_company_id() AND id = $1 AND status = 'open'`,
            [draftId],
          );
          if (cancelled.rowCount)
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: 'workforce.employee-import-cancelled',
              targetType: 'employee-import',
              targetId: draftId,
            });
        },
      );
      return reply.header('cache-control', 'no-store').status(204).send();
    },
  );

  app.post(
    '/companies/:companyId/employee-imports/:draftId/commit',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId, draftId } = parse(draftParams, request.params);
      const body = parse(commitSchema, request.body);
      const result = await authorize(
        options,
        request,
        companyId,
        true,
        async (tx, principal) => {
          const draft = await loadDraft(tx, draftId, true);
          if (draft.revision !== body.expectedRevision)
            throw new ApiError(
              409,
              'This import was changed in another window. Check the preview again.',
            );
          // Serialize with other company changes, as payroll finalization does.
          await tx.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            [`${companyId}:employee-import`],
          );
          const { preview, digest, existing } = await computePreview(
            tx,
            companyId,
            draft,
            options.keyring,
          );
          if (digest !== body.previewDigest)
            throw new ApiError(
              409,
              'Something changed since you reviewed. Check the preview again.',
            );
          if (preview.blockers.length || preview.counts.needsFixing)
            throw new ApiError(
              409,
              'Fix the highlighted problems before importing. Nothing was imported.',
            );

          const plan = buildCommitPlan(
            companyId,
            preview,
            existing,
            draft.state,
          );
          const batchId = randomUUID();
          const items: {
            employeeId: string;
            row: number;
            action: 'created' | 'updated';
            employeeNumber: string;
            before: unknown;
          }[] = [];

          // Pay items each person got from this import (ADR 0038), so undo
          // can tell them from items added later.
          const newComponents = new Map<string, string[]>();
          for (const create of plan.creates) {
            await insertEmployee(tx, create.employee);
            await insertEmployment(tx, create.employment);
            await insertSalary(tx, create.salary);
            for (const component of create.components)
              await insertComponent(tx, component);
            newComponents.set(
              create.employee.id,
              create.components.map((c) => c.id),
            );
            await tx.query(
              'INSERT INTO app.employee_payroll_details (company_id, employee_id, details) VALUES (app.current_company_id(), $1, $2::jsonb)',
              [
                create.employee.id,
                JSON.stringify(sealDetails(options.keyring, create.details)),
              ],
            );
            items.push({
              employeeId: create.employee.id,
              row: create.row,
              action: 'created',
              employeeNumber: create.employee.employeeNumber,
              before: null,
            });
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: 'workforce.employee-imported',
              targetType: 'employee',
              targetId: create.employee.id,
            });
          }

          const written = new Map<string, Record<string, string>>();
          for (const update of plan.updates) {
            const target = update.existing;
            const before: Record<string, unknown> = {};
            const record: Record<string, string> = {};
            if (update.names) {
              const changed = await tx.query(
                `UPDATE app.employees SET given_name = $3, family_name = $4, version = version + 1, updated_at = statement_timestamp()
             WHERE company_id = app.current_company_id() AND id = $1 AND version = $2::bigint`,
                [
                  target.id,
                  target.version,
                  update.names.givenName,
                  update.names.familyName,
                ],
              );
              if (!changed.rowCount)
                throw new ApiError(
                  409,
                  'Something changed since you reviewed. Check the preview again.',
                );
              before.employee = {
                givenName: target.givenName,
                familyName: target.familyName,
              };
            }
            if (update.salary && target.salary && target.employment) {
              const ended = await tx.query(
                `UPDATE app.salaries SET ends_on = $3::date, version = version + 1, updated_at = statement_timestamp()
             WHERE company_id = app.current_company_id() AND id = $1 AND version = $2::bigint AND ends_on IS NULL`,
                [
                  target.salary.id,
                  target.salary.version,
                  dayBefore(update.salary.startsOn),
                ],
              );
              if (!ended.rowCount)
                throw new ApiError(
                  409,
                  'Something changed since you reviewed. Check the preview again.',
                );
              const salaryId = randomUUID();
              await insertSalary(tx, {
                id: parseEntityId(salaryId, 'Salary'),
                companyId: parseEntityId(companyId, 'Company'),
                employmentId: parseEntityId(target.employment.id, 'Employment'),
                basis: 'monthly',
                amount: parsePositiveZambianAmount(update.salary.amount),
                effectivePeriod: createDateInterval(
                  parseLocalDate(update.salary.startsOn),
                ),
              });
              before.salary = { id: target.salary.id, endsOn: '' };
              record.newSalaryId = salaryId;
            }
            if (update.payItems?.length && target.employment) {
              const employment = await requireEmployment(
                tx,
                target.employment.id,
              );
              const ended: { id: string; endsOn: string }[] = [];
              const added: string[] = [];
              for (const item of update.payItems) {
                if (item.replaces) {
                  const done = await tx.query(
                    `UPDATE app.compensation_components SET ends_on = $3::date, version = version + 1, updated_at = statement_timestamp()
                     WHERE company_id = app.current_company_id() AND id = $1 AND version = $2::bigint AND ends_on IS NULL`,
                    [
                      item.replaces.id,
                      item.replaces.version,
                      dayBefore(item.startsOn),
                    ],
                  );
                  if (!done.rowCount)
                    throw new ApiError(
                      409,
                      'Something changed since you reviewed. Check the preview again.',
                    );
                  ended.push({ id: item.replaces.id, endsOn: '' });
                }
                const component = createCompensationComponent(employment, {
                  id: randomUUID(),
                  amount: item.amount,
                  code: item.code,
                  kind: item.kind,
                  name: item.name,
                  startsOn: item.startsOn,
                });
                await insertComponent(tx, component);
                added.push(component.id);
              }
              if (ended.length) before.components = ended;
              newComponents.set(target.id, added);
            }
            if (update.details) {
              await tx.query(
                'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
                [`${companyId}:${target.id}:details`],
              );
              const current = (
                await tx.query<{
                  details: EmployeePayrollDetails;
                  version: number;
                }>(
                  'SELECT details, version FROM app.employee_payroll_details WHERE company_id = app.current_company_id() AND employee_id = $1',
                  [target.id],
                )
              ).rows[0];
              if ((current?.version ?? 0) !== (target.detailsVersion ?? 0))
                throw new ApiError(
                  409,
                  'Something changed since you reviewed. Check the preview again.',
                );
              if (current)
                await tx.query(
                  'UPDATE app.employee_payroll_details SET details = $2::jsonb, version = version + 1 WHERE company_id = app.current_company_id() AND employee_id = $1',
                  [
                    target.id,
                    JSON.stringify(
                      sealDetails(
                        options.keyring,
                        update.details,
                        current.details as unknown as Record<string, unknown>,
                      ),
                    ),
                  ],
                );
              else
                await tx.query(
                  'INSERT INTO app.employee_payroll_details (company_id, employee_id, details) VALUES (app.current_company_id(), $1, $2::jsonb)',
                  [
                    target.id,
                    JSON.stringify(
                      sealDetails(options.keyring, update.details),
                    ),
                  ],
                );
              before.details = current?.details ?? null;
            }
            written.set(target.id, record);
            items.push({
              employeeId: target.id,
              row: update.row,
              action: 'updated',
              employeeNumber: target.employeeNumber,
              before,
            });
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: 'workforce.employee-import-updated',
              targetType: 'employee',
              targetId: target.id,
            });
          }

          // Record the versions this batch wrote, so an undo can prove nothing changed since.
          const versions = (
            await tx.query<{
              id: string;
              employeeVersion: string;
              employmentId: string | null;
              employmentVersion: string | null;
              salaryId: string | null;
              salaryVersion: string | null;
              detailsVersion: number | null;
            }>(
              `SELECT e.id, e.version::text AS "employeeVersion",
             emp.id AS "employmentId", emp.version::text AS "employmentVersion",
             sal.id AS "salaryId", sal.version::text AS "salaryVersion", d.version AS "detailsVersion"
           FROM app.employees e
           LEFT JOIN LATERAL (SELECT id, version FROM app.employments m WHERE m.company_id = e.company_id AND m.employee_id = e.id ORDER BY starts_on DESC LIMIT 1) emp ON true
           LEFT JOIN LATERAL (SELECT id, version FROM app.salaries s WHERE s.company_id = e.company_id AND s.employment_id = emp.id ORDER BY starts_on DESC LIMIT 1) sal ON true
           LEFT JOIN app.employee_payroll_details d ON d.company_id = e.company_id AND d.employee_id = e.id
           WHERE e.company_id = app.current_company_id() AND e.id = ANY($1::uuid[])`,
              [items.map((i) => i.employeeId)],
            )
          ).rows;
          const endedVersions = new Map(
            (
              await tx.query<{ id: string; version: string }>(
                'SELECT id, version::text AS version FROM app.salaries WHERE company_id = app.current_company_id() AND id = ANY($1::uuid[])',
                [
                  plan.updates.flatMap((u) =>
                    u.salary && u.existing.salary ? [u.existing.salary.id] : [],
                  ),
                ],
              )
            ).rows.map((r) => [r.id, r.version]),
          );
          const endedOf = (before: unknown) =>
            (before as { components?: { id: string }[] } | null)?.components ??
            [];
          const endedComponentVersions = new Map(
            (
              await tx.query<{ id: string; version: string }>(
                'SELECT id, version::text AS version FROM app.compensation_components WHERE company_id = app.current_company_id() AND id = ANY($1::uuid[])',
                [items.flatMap((i) => endedOf(i.before).map((c) => c.id))],
              )
            ).rows.map((r) => [r.id, r.version]),
          );

          const lines: ReportLine[] = reportLines(preview);
          await tx.query(
            `INSERT INTO app.employee_import_batches
           (id, company_id, draft_id, committed_by_membership_id, file_name, file_sha256,
            created_count, updated_count, skipped_count, report)
         VALUES ($1, app.current_company_id(), $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
            [
              batchId,
              draftId,
              principal.membershipId,
              draft.fileName,
              draft.fileSha256,
              plan.creates.length,
              plan.updates.length,
              plan.skipped.length,
              JSON.stringify({
                lines,
                firstPayrollMonth: draft.state.firstPayrollMonth,
                openingAsOf: preview.openingAsOf ?? null,
              }),
            ],
          );
          for (const item of items) {
            const v = versions.find((r) => r.id === item.employeeId)!;
            const extra = written.get(item.employeeId) ?? {};
            const record: Record<string, unknown> = {
              employeeVersion: v.employeeVersion,
              detailsVersion: String(v.detailsVersion ?? 0),
              ...(item.action === 'created'
                ? {
                    employmentId: v.employmentId!,
                    employmentVersion: v.employmentVersion!,
                    salaryId: v.salaryId!,
                    salaryVersion: v.salaryVersion!,
                  }
                : {}),
            };
            if (extra.newSalaryId) {
              record.newSalaryId = extra.newSalaryId;
              record.newSalaryVersion = '1';
              const endedId = (item.before as { salary?: { id: string } })
                .salary!.id;
              record.endedSalaryVersion = endedVersions.get(endedId)!;
            }
            // Pay items (ADR 0038): undo removes the ones this import added
            // and reopens the ones it ended, if nobody changed them since.
            const added = newComponents.get(item.employeeId) ?? [];
            if (added.length)
              record.components = added.map((id) => ({ id, version: '1' }));
            const ended = endedOf(item.before);
            if (ended.length)
              record.endedComponents = ended.map((c) => ({
                id: c.id,
                version: endedComponentVersions.get(c.id)!,
              }));
            await tx.query(
              `INSERT INTO app.employee_import_batch_items
             (company_id, batch_id, employee_id, row_number, action, employee_number, written, before)
           VALUES (app.current_company_id(), $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
              [
                batchId,
                item.employeeId,
                item.row,
                item.action,
                item.employeeNumber,
                JSON.stringify(record),
                item.before === null ? null : JSON.stringify(item.before),
              ],
            );
          }

          // Remember header → field choices for this company's next import.
          const headers = preview.columns.flatMap((c) =>
            c.field && c.header
              ? [[normalizeHeader(c.header), c.field] as const]
              : [],
          );
          for (const [header, field] of headers.slice(0, importLimits.columns))
            await tx.query(
              `INSERT INTO app.employee_import_column_memory (company_id, normalized_header, field, updated_by_membership_id)
           SELECT app.current_company_id(), $1::text, $2::text, $3::uuid
           WHERE EXISTS (SELECT 1 FROM app.employee_import_column_memory WHERE company_id = app.current_company_id() AND normalized_header = $1::text)
              OR (SELECT count(*) FROM app.employee_import_column_memory WHERE company_id = app.current_company_id()) < $4::int
           ON CONFLICT (company_id, normalized_header)
           DO UPDATE SET field = EXCLUDED.field, pay_item_kind = NULL, pay_item_code = NULL, pay_item_name = NULL,
             updated_by_membership_id = EXCLUDED.updated_by_membership_id, updated_at = statement_timestamp()`,
              [
                header.slice(0, 200),
                field,
                principal.membershipId,
                importLimits.columnMemoryEntries,
              ],
            );
          // …and heading → pay item choices (ADR 0038).
          const payItemHeaders = preview.columns.flatMap((c) =>
            c.payItem && c.header
              ? [[normalizeHeader(c.header), c.payItem] as const]
              : [],
          );
          for (const [header, item] of payItemHeaders.slice(
            0,
            importLimits.payItemColumns,
          ))
            await tx.query(
              `INSERT INTO app.employee_import_column_memory
                 (company_id, normalized_header, field, pay_item_kind, pay_item_code, pay_item_name, updated_by_membership_id)
           SELECT app.current_company_id(), $1::text, 'payItem', $2::text, $3::text, $4::text, $5::uuid
           WHERE EXISTS (SELECT 1 FROM app.employee_import_column_memory WHERE company_id = app.current_company_id() AND normalized_header = $1::text)
              OR (SELECT count(*) FROM app.employee_import_column_memory WHERE company_id = app.current_company_id()) < $6::int
           ON CONFLICT (company_id, normalized_header)
           DO UPDATE SET field = 'payItem', pay_item_kind = EXCLUDED.pay_item_kind, pay_item_code = EXCLUDED.pay_item_code,
             pay_item_name = EXCLUDED.pay_item_name, updated_by_membership_id = EXCLUDED.updated_by_membership_id,
             updated_at = statement_timestamp()`,
              [
                header.slice(0, 200),
                item.kind,
                item.code,
                item.name,
                principal.membershipId,
                importLimits.columnMemoryEntries,
              ],
            );

          // The sheet's layout, for payroll downloads (ADR 0038). Kept only
          // when asked, and only if each payroll has something to fill.
          const layout = layoutFromImport(preview.columns);
          const layoutSaved =
            body.saveLayout === true && hasPayrollAmounts(layout);
          if (layoutSaved) {
            await tx.query(
              `INSERT INTO app.company_payroll_layouts
                 (company_id, source_file_name, columns, saved_by_membership_id)
               VALUES (app.current_company_id(), $1, $2::jsonb, $3)
               ON CONFLICT (company_id) DO UPDATE SET
                 version = app.company_payroll_layouts.version + 1,
                 source_file_name = EXCLUDED.source_file_name,
                 columns = EXCLUDED.columns, in_use = true,
                 saved_by_membership_id = EXCLUDED.saved_by_membership_id,
                 saved_at = statement_timestamp()`,
              [draft.fileName, JSON.stringify(layout), principal.membershipId],
            );
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: 'payroll.layout-saved',
              targetType: 'company',
              targetId: companyId,
              metadata: { columns: layout.length },
            });
          }

          await tx.query(
            `UPDATE app.employee_import_drafts SET status = 'committed', workbook = NULL, updated_at = statement_timestamp()
         WHERE company_id = app.current_company_id() AND id = $1`,
            [draftId],
          );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'workforce.employee-import-committed',
            targetType: 'employee-import',
            targetId: batchId,
          });
          return {
            batchId,
            version: 1,
            created: plan.creates.length,
            updated: plan.updates.length,
            skipped: plan.skipped.length,
            layoutSaved,
            report: lines,
          };
        },
      );
      return reply.header('cache-control', 'no-store').status(201).send(result);
    },
  );

  app.get(
    '/companies/:companyId/employee-import-batches',
    { config: { permission: 'employee.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const result = await authorize(
        options,
        request,
        companyId,
        false,
        async (tx) =>
          (
            await tx.query(
              `SELECT b.id, b.status, b.file_name AS "fileName", b.committed_at AS "committedAt",
             b.reverted_at AS "revertedAt", b.created_count AS created, b.updated_count AS updated,
             b.skipped_count AS skipped, b.version::int AS version,
             (b.status = 'committed' AND NOT EXISTS (
               SELECT 1 FROM app.employee_import_batch_items i
               JOIN app.payroll_run_employees re ON re.company_id = i.company_id AND re.employee_id = i.employee_id
               JOIN app.payroll_runs r ON r.company_id = re.company_id AND r.id = re.payroll_run_id
               WHERE i.company_id = b.company_id AND i.batch_id = b.id
                 AND (i.action = 'created' OR r.created_at >= b.committed_at))
             AND NOT EXISTS (
               SELECT 1 FROM app.employee_import_batch_items i
               WHERE i.company_id = b.company_id AND i.batch_id = b.id AND i.action = 'created'
                 AND (EXISTS (SELECT 1 FROM app.company_memberships m
                              WHERE m.company_id = i.company_id AND m.employee_id = i.employee_id)
                   OR EXISTS (SELECT 1 FROM app.company_invitations v
                              WHERE v.company_id = i.company_id AND v.employee_id = i.employee_id)
                   OR EXISTS (SELECT 1 FROM app.employee_contact_details c
                              WHERE c.company_id = i.company_id AND c.employee_id = i.employee_id)
                   OR EXISTS (SELECT 1 FROM app.employee_profile_requests q
                              WHERE q.company_id = i.company_id AND q.employee_id = i.employee_id)))) AS "undoAvailable"
           FROM app.employee_import_batches b
           WHERE b.company_id = app.current_company_id()
           ORDER BY b.committed_at DESC LIMIT 20`,
            )
          ).rows,
      );
      return reply
        .header('cache-control', 'no-store')
        .send({ batches: result });
    },
  );

  app.get(
    '/companies/:companyId/employee-import-batches/:batchId/report',
    { config: { permission: 'employee.view' } },
    async (request, reply) => {
      const { companyId, batchId } = parse(batchParams, request.params);
      const report = await authorize(
        options,
        request,
        companyId,
        false,
        async (tx) => {
          const batch = (
            await tx.query<{
              report: { lines: ReportLine[] };
              fileName: string;
              committedAt: Date;
              status: string;
            }>(
              `SELECT report, file_name AS "fileName", committed_at AS "committedAt", status
           FROM app.employee_import_batches WHERE company_id = app.current_company_id() AND id = $1`,
              [batchId],
            )
          ).rows[0];
          if (!batch) throw new ApiError(404, 'This import was not found.');
          return batch;
        },
      );
      const counts = (action: string) =>
        String(report.report.lines.filter((l) => l.action === action).length);
      const body = csv([
        ['Employee import report'],
        ['File', report.fileName],
        ['Imported at', report.committedAt.toISOString()],
        ['Status', report.status === 'reverted' ? 'Undone' : 'Imported'],
        [
          'Created',
          counts('created'),
          'Updated',
          counts('updated'),
          'Skipped',
          counts('skipped'),
        ],
        [],
        [
          'Row',
          'Employee number',
          'Name',
          'Action',
          'Details',
          'Automatic changes',
        ],
        ...report.report.lines.map((l) => [
          String(l.row),
          l.employeeNumber,
          l.name,
          l.action,
          l.detail,
          l.automaticChanges,
        ]),
      ]);
      return reply
        .header('cache-control', 'no-store')
        .header(
          'content-disposition',
          'attachment; filename="employee-import-report.csv"',
        )
        .type('text/csv; charset=utf-8')
        .send(body);
    },
  );

  app.post(
    '/companies/:companyId/employee-import-batches/:batchId/undo',
    { config: { permission: 'employee.edit' } },
    async (request, reply) => {
      const { companyId, batchId } = parse(batchParams, request.params);
      const body = parse(
        z.object({ expectedVersion: z.number().int().positive() }).strict(),
        request.body,
      );
      const result = await authorize(
        options,
        request,
        companyId,
        true,
        async (tx, principal) => {
          // The undo is one statement over up to 300 employees (measured up to
          // 3.5 s), so this transaction alone gets a longer statement timeout.
          // set_config(..., true) is SET LOCAL: it ends with the transaction
          // and never reaches the pooled connection's next user.
          await tx.query(
            "SELECT pg_catalog.set_config('statement_timeout', $1, true)",
            [`${importLimits.undoStatementTimeoutMs}ms`],
          );
          const outcome = (
            await tx.query<{
              result: {
                ok: boolean;
                reason?: string;
                employees?: string[];
                version?: number;
              };
            }>('SELECT app.revert_employee_import($1, $2, $3) AS result', [
              batchId,
              body.expectedVersion,
              principal.membershipId,
            ])
          ).rows[0]!.result;
          if (!outcome.ok) {
            if (outcome.reason === 'not-found')
              throw new ApiError(404, 'This import was not found.');
            if (outcome.reason === 'already-reverted')
              throw new ApiError(409, 'This import has already been undone.');
            if (outcome.reason === 'stale')
              throw new ApiError(
                409,
                'This import changed. Reload before undoing it.',
              );
            const list = (outcome.employees ?? []).slice(0, 10).join(', ');
            if (outcome.reason === 'linked' && list === '')
              throw new ApiError(
                409,
                "Undo isn't available because records added since the import refer to these employees. Archive them instead.",
              );
            throw new ApiError(
              409,
              `${blockedMessages[outcome.reason ?? 'changed'] ?? blockedMessages.changed} ${list}.`,
            );
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'workforce.employee-import-reverted',
            targetType: 'employee-import',
            targetId: batchId,
          });
          return { status: 'reverted', version: outcome.version };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );
};
