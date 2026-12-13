import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import {
  loadConfiguration,
  preparePaymentFile,
  usableStatuses,
} from '../modules/banking/application/bank-payment-files.js';
import {
  analyseTemplate,
  TemplateRejected,
} from '../modules/banking/payment-files/analyse.js';
import {
  companyValuesSchema,
  definitionSchema,
  libraryTextIssues,
  type BankFormatDefinition,
  type CompanyValues,
} from '../modules/banking/payment-files/definition.js';
import { validateStructure } from '../modules/banking/payment-files/payment-file.js';
import { bankNames } from '../modules/operations/contracts.js';
import type { DataKeyring } from '../shared/security/data-encryption.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { finalizedEntries } from './payroll-documents.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

/**
 * Bank payment templates (ADR 0036). Every route needs payments.export:
 * these layouts exist to produce files with bank account numbers (P12).
 */
const permission = 'payments.export' as const;
const companyParams = z.object({ companyId: z.uuid() }).strict();
const configurationParams = companyParams.extend({ configurationId: z.uuid() });
const runParams = companyParams.extend({ runId: z.uuid() });
const libraryBank = 'Any bank';
const plainText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .regex(/^[^\p{Cc}=+@-][^\p{Cc}]*$/u, 'Use plain text.');

function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new ApiError(
      400,
      issue?.message && issue.code === 'custom'
        ? issue.message
        : `Check the bank template details${issue?.path.length ? ` (${issue.path.join('.')})` : ''}.`,
    );
  }
  return result.data;
}

function companySlots(definition: BankFormatDefinition): string[] {
  return definition.columns.flatMap((column) =>
    column.source.kind === 'company' ? [column.source.key] : [],
  );
}

/** Company values must fill exactly the layout's company slots. */
function checkCompanyValues(
  definition: BankFormatDefinition,
  values: CompanyValues,
) {
  const slots = new Set(companySlots(definition));
  const extra = Object.keys(values).filter((key) => !slots.has(key));
  if (extra.length)
    throw new ApiError(400, 'Company values do not match this layout.');
}

function structureErrors(
  definition: BankFormatDefinition,
  values: CompanyValues,
) {
  const issues = validateStructure(definition, values);
  const errors = issues.filter((issue) => issue.severity === 'error');
  if (errors.length)
    throw new ApiError(400, errors.map((issue) => issue.message).join(' '));
  return issues;
}

async function usableFormat(tx: TenantTransaction, formatId: string) {
  const row = (
    await tx.query<{
      id: string;
      bankName: string;
      status: string;
      definition: unknown;
    }>(
      `SELECT id, bank_name AS "bankName", status, definition
         FROM app.bank_formats WHERE id = $1 AND status = ANY($2::text[])`,
      [formatId, usableStatuses],
    )
  ).rows[0];
  if (!row) throw new ApiError(404, 'That bank format is not available.');
  return { ...row, definition: definitionSchema.parse(row.definition) };
}

const saveSchema = z
  .object({
    name: plainText(1, 80),
    bankName: z.enum(bankNames),
    source: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('library'), formatId: z.uuid() }).strict(),
      z
        .object({
          kind: z.literal('custom'),
          definition: definitionSchema,
          // Offer the structure (never company values) to the library.
          submitToLibrary: z
            .object({ productName: plainText(2, 100) })
            .strict()
            .optional(),
        })
        .strict(),
    ]),
    companyValues: companyValuesSchema.default({}),
    supersedesId: z.uuid().optional(),
  })
  .strict();

const fileQuery = z.object({ configurationId: z.uuid() }).strict();

export const bankPaymentRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
  keyring: DataKeyring;
}> = async (app, options) => {
  const authorize = (
    request: Parameters<typeof withAuthorizedCompanyTransaction>[1]['request'],
    companyId: string,
    write: boolean,
  ) => ({
    companyId,
    environment: options.environment,
    permission,
    request,
    ...(write ? { requireCsrf: true } : {}),
  });

  app.get(
    '/companies/:companyId/bank-payments',
    { config: { permission } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const result = await withAuthorizedCompanyTransaction(
        options.database,
        authorize(request, companyId, false),
        async (tx) => {
          const formats = await tx.query(
            `SELECT id, format_key AS "formatKey", version, bank_name AS "bankName",
                    product_name AS "productName", origin, status, definition,
                    bank_tested_at AS "bankTestedAt"
               FROM app.bank_formats
              WHERE status = ANY($1::text[])
              ORDER BY bank_name = $2, bank_name, product_name, version DESC`,
            [usableStatuses, libraryBank],
          );
          const configurations = await tx.query(
            `SELECT c.id, c.lineage_id AS "lineageId", c.version, c.name,
                    c.bank_name AS "bankName", c.format_id AS "formatId",
                    c.submission_id AS "submissionId", c.status, c.definition,
                    c.company_values AS "companyValues",
                    c.bank_test_reference AS "bankTestReference",
                    c.bank_tested_at AS "bankTestedAt", c.deprecated_at AS "deprecatedAt",
                    c.created_at AS "createdAt",
                    (SELECT count(*)::int FROM app.bank_payment_exports e
                      WHERE e.company_id = c.company_id AND e.configuration_id = c.id) AS exports
               FROM app.bank_payment_configurations c
              WHERE c.company_id = app.current_company_id()
              ORDER BY c.status = 'deprecated', c.created_at DESC LIMIT 200`,
          );
          const submissions = await tx.query(
            `SELECT id, bank_name AS "bankName", product_name AS "productName",
                    review_status AS "reviewStatus", review_note AS "reviewNote",
                    approved_format_id AS "approvedFormatId", created_at AS "createdAt"
               FROM app.bank_format_submissions
              WHERE company_id = app.current_company_id()
              ORDER BY created_at DESC LIMIT 100`,
          );
          return {
            banks: [...bankNames],
            libraryBank,
            formats: formats.rows,
            configurations: configurations.rows,
            submissions: submissions.rows,
          };
        },
      );
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  // The upload is analysed in memory and discarded: never written to disk,
  // never stored. Only the extracted structure is returned.
  app.post(
    '/companies/:companyId/bank-payments/analyse',
    { config: { permission }, bodyLimit: 400_000 },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const body = parse(
        z
          .object({
            fileName: z
              .string()
              .max(200)
              .regex(/\.csv$/i, 'Upload a .csv file.'),
            contentBase64: z.base64().max(360_000),
          })
          .strict(),
        request.body,
      );
      const analysis = await withAuthorizedCompanyTransaction(
        options.database,
        authorize(request, companyId, true),
        async () => {
          try {
            return analyseTemplate(Buffer.from(body.contentBase64, 'base64'));
          } catch (error) {
            if (error instanceof TemplateRejected)
              throw new ApiError(400, error.message);
            throw new ApiError(400, 'This file could not be read as a CSV.');
          }
        },
      );
      return reply.header('cache-control', 'no-store').send(analysis);
    },
  );

  app.post(
    '/companies/:companyId/bank-payments/validate',
    { config: { permission } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const body = parse(
        z
          .object({
            definition: definitionSchema,
            companyValues: companyValuesSchema.default({}),
          })
          .strict(),
        request.body,
      );
      const issues = await withAuthorizedCompanyTransaction(
        options.database,
        authorize(request, companyId, true),
        async () => {
          checkCompanyValues(body.definition, body.companyValues);
          return validateStructure(body.definition, body.companyValues);
        },
      );
      return reply.header('cache-control', 'no-store').send({
        valid: !issues.some((issue) => issue.severity === 'error'),
        issues,
      });
    },
  );

  app.post(
    '/companies/:companyId/bank-payments/configurations',
    { config: { permission } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const body = parse(saveSchema, request.body);
      const saved = await withAuthorizedCompanyTransaction(
        options.database,
        authorize(request, companyId, true),
        async (tx, principal) => {
          let definition: BankFormatDefinition;
          let formatId: string | null = null;
          if (body.source.kind === 'library') {
            const format = await usableFormat(tx, body.source.formatId);
            if (
              format.bankName !== libraryBank &&
              format.bankName !== body.bankName
            )
              throw new ApiError(400, `That format is for ${format.bankName}.`);
            definition = format.definition;
            formatId = format.id;
          } else definition = body.source.definition;
          checkCompanyValues(definition, body.companyValues);
          const issues = structureErrors(definition, body.companyValues);
          let lineageId: string = randomUUID();
          let version = 1;
          if (body.supersedesId) {
            const previous = await loadConfiguration(tx, body.supersedesId);
            if (previous.status === 'deprecated')
              throw new ApiError(409, 'That template was already replaced.');
            lineageId = previous.lineageId;
            version = previous.version + 1;
            await tx.query(
              `UPDATE app.bank_payment_configurations
                  SET status = 'deprecated', deprecated_at = statement_timestamp()
                WHERE company_id = app.current_company_id() AND id = $1`,
              [previous.id],
            );
          }
          let submissionId: string | null = null;
          if (body.source.kind === 'custom' && body.source.submitToLibrary) {
            // Nothing company-specific may travel with a shared layout.
            const leaks = libraryTextIssues(
              definition,
              body.source.submitToLibrary.productName,
            );
            if (leaks.length) throw new ApiError(400, leaks.join(' '));
            submissionId = randomUUID();
            // Structure only: company values stay in the configuration.
            await tx.query(
              `INSERT INTO app.bank_format_submissions
                 (id, company_id, submitted_by_membership_id, bank_name, product_name, definition)
               VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
              [
                submissionId,
                companyId,
                principal.membershipId,
                body.bankName,
                body.source.submitToLibrary.productName,
                JSON.stringify(definition),
              ],
            );
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType: 'bank-payment.format-submitted',
              targetType: 'bank-format-submission',
              targetId: submissionId,
            });
          }
          const id = randomUUID();
          await tx.query(
            `INSERT INTO app.bank_payment_configurations
               (id, company_id, lineage_id, version, name, bank_name, format_id, submission_id,
                definition, company_values, status, created_by_membership_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,'structurally_validated',$11)`,
            [
              id,
              companyId,
              lineageId,
              version,
              body.name,
              body.bankName,
              formatId,
              submissionId,
              JSON.stringify(definition),
              JSON.stringify(body.companyValues),
              principal.membershipId,
            ],
          );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'bank-payment.template-saved',
            targetType: 'bank-payment-template',
            targetId: id,
            metadata: {
              version,
              source: body.source.kind,
              submitted: submissionId !== null,
            },
          });
          return {
            id,
            lineageId,
            version,
            status: 'structurally_validated',
            submissionId,
            warnings: issues.map((issue) => issue.message),
          };
        },
      );
      return reply.status(201).header('cache-control', 'no-store').send(saved);
    },
  );

  const changeStatus = (
    path: string,
    bodySchema: z.ZodType<{ reference?: string }>,
    apply: (
      tx: TenantTransaction,
      id: string,
      membershipId: string,
      body: { reference?: string },
    ) => Promise<void>,
    eventType:
      'bank-payment.template-bank-tested' | 'bank-payment.template-retired',
  ) =>
    app.post(
      `/companies/:companyId/bank-payments/configurations/:configurationId/${path}`,
      { config: { permission } },
      async (request, reply) => {
        const { companyId, configurationId } = parse(
          configurationParams,
          request.params,
        );
        const body = parse(bodySchema, request.body ?? {});
        await withAuthorizedCompanyTransaction(
          options.database,
          authorize(request, companyId, true),
          async (tx, principal) => {
            const current = await loadConfiguration(tx, configurationId);
            if (current.status === 'deprecated')
              throw new ApiError(409, 'This template is already retired.');
            try {
              await apply(tx, configurationId, principal.membershipId, body);
            } catch (error) {
              if ((error as { code?: string }).code === '23514')
                throw new ApiError(
                  409,
                  'Download a payment file with this template, upload it to your bank, then record the bank’s acceptance.',
                );
              throw error;
            }
            await appendSuccessfulAuditEvent(tx, principal, request.id, {
              eventType,
              targetType: 'bank-payment-template',
              targetId: configurationId,
            });
          },
        );
        return reply.status(204).header('cache-control', 'no-store').send();
      },
    );

  changeStatus(
    'bank-tested',
    z.object({ reference: plainText(3, 120) }).strict(),
    async (tx, id, membershipId, body) => {
      const updated = await tx.query(
        `UPDATE app.bank_payment_configurations
            SET status = 'bank_tested', bank_test_reference = $2,
                bank_tested_by_membership_id = $3, bank_tested_at = statement_timestamp()
          WHERE company_id = app.current_company_id() AND id = $1 AND status = 'structurally_validated'`,
        [id, body.reference, membershipId],
      );
      if (updated.rowCount !== 1)
        throw new ApiError(
          409,
          'This template already has a bank test recorded.',
        );
    },
    'bank-payment.template-bank-tested',
  );
  changeStatus(
    'retire',
    z.object({}).strict(),
    async (tx, id) => {
      await tx.query(
        `UPDATE app.bank_payment_configurations
            SET status = 'deprecated', deprecated_at = statement_timestamp()
          WHERE company_id = app.current_company_id() AND id = $1`,
        [id],
      );
    },
    'bank-payment.template-retired',
  );

  app.get(
    '/companies/:companyId/payroll-runs/:runId/bank-payment-preview',
    { config: { permission } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const { configurationId } = parse(fileQuery, request.query);
      const summary = await withAuthorizedCompanyTransaction(
        options.database,
        authorize(request, companyId, false),
        async (tx) => {
          const configuration = await loadConfiguration(tx, configurationId);
          const data = await finalizedEntries(tx, runId, options.keyring, {
            bankDetails: true,
          });
          return (
            await preparePaymentFile(
              tx,
              { id: runId, code: data.code, entries: data.entries },
              configuration,
            )
          ).summary;
        },
      );
      return reply.header('cache-control', 'no-store').send(summary);
    },
  );

  app.post(
    '/companies/:companyId/payroll-runs/:runId/bank-payment-file',
    { config: { permission } },
    async (request, reply) => {
      const { companyId, runId } = parse(runParams, request.params);
      const body = parse(
        fileQuery.extend({ acknowledged: z.boolean().default(false) }).strict(),
        request.body,
      );
      const file = await withAuthorizedCompanyTransaction(
        options.database,
        authorize(request, companyId, true),
        async (tx, principal) => {
          const configuration = await loadConfiguration(
            tx,
            body.configurationId,
          );
          const data = await finalizedEntries(tx, runId, options.keyring, {
            bankDetails: true,
          });
          const prepared = await preparePaymentFile(
            tx,
            { id: runId, code: data.code, entries: data.entries },
            configuration,
          );
          const { summary } = prepared;
          if (!prepared.file || !prepared.sha256)
            throw new ApiError(
              409,
              [...summary.errors, ...summary.reconciliation.problems].join(
                ' ',
              ) || 'This payment file did not reconcile with approved net pay.',
            );
          if (summary.requiresAcknowledgement && !body.acknowledged)
            throw new ApiError(
              409,
              'Review the excluded employees and warnings, then confirm before downloading.',
            );
          await tx.query(
            `INSERT INTO app.bank_payment_exports
               (id, company_id, payroll_run_id, configuration_id, configuration_version, format_id,
                payment_count, excluded_count, total_minor, excluded_minor, currency, file_sha256,
                created_by_membership_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ZMW',$11,$12)`,
            [
              randomUUID(),
              companyId,
              runId,
              configuration.id,
              configuration.version,
              configuration.formatId,
              summary.paymentCount,
              summary.excludedCount,
              prepared.includedMinor.toString(),
              prepared.excludedMinor.toString(),
              prepared.sha256,
              principal.membershipId,
            ],
          );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'payroll.document-downloaded',
            targetType: 'payroll-run',
            targetId: runId,
            metadata: {
              kind: 'bank-payment-file',
              format: 'csv',
              employees: summary.paymentCount,
              excluded: summary.excludedCount,
              template_version: configuration.version,
            },
          });
          return { csv: prepared.file, summary };
        },
      );
      return reply
        .header('cache-control', 'no-store')
        .header(
          'content-disposition',
          `attachment; filename="bank-payments-${runId}.csv"`,
        )
        .header('x-payment-count', String(file.summary.paymentCount))
        .header('x-payment-total', file.summary.total)
        .header('x-payment-currency', 'ZMW')
        .type('text/csv; charset=utf-8')
        .send(file.csv);
    },
  );
};
