import { createHash, randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import {
  checkDocument,
  documentLimits,
  documentProblemMessages,
  safeFileName,
} from '../modules/documents/domain/file-check.js';
import type { Permission } from '../modules/identity-access/domain/rbac.js';
import type { AuthorizationPrincipal } from '../modules/identity-access/security/index.js';
import { notifyMembers } from '../modules/notifications/notifications.js';
import { ApiError } from './api-error.js';
import { appendSuccessfulAuditEvent } from './audit.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

/**
 * Private employee documents (ADR 0027). HR uploads PDF, PNG or JPEG files
 * to an employee's record and may share them with the employee, who can
 * download and, when asked, acknowledge them. Downloads are audited and
 * always attachments.
 */
const employeeParams = z.object({ companyId: z.uuid(), employeeId: z.uuid() });
const documentParams = employeeParams.extend({ documentId: z.uuid() });
const ownParams = z.object({ companyId: z.uuid(), documentId: z.uuid() });
const categories = [
  'contract',
  'letter',
  'certificate',
  'policy',
  'identity',
  'other',
] as const;
const uploadHeaders = z.object({
  'x-document-title': z
    .string()
    .transform((v) => {
      try {
        return decodeURIComponent(v).trim();
      } catch {
        return '';
      }
    })
    .pipe(z.string().min(1).max(120)),
  'x-document-category': z.enum(categories).default('other'),
  'x-document-share': z.enum(['true', 'false']).default('false'),
  'x-document-acknowledge': z.enum(['true', 'false']).default('false'),
});
const documentTypes = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/octet-stream',
];

interface DocumentRow {
  id: string;
  employeeId: string;
  title: string;
  category: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  sharedWithEmployee: boolean;
  acknowledgementRequired: boolean;
  acknowledgedAt: Date | null;
  uploadedAt: Date;
  removedAt: Date | null;
  version: string;
}
const selectDocuments = `SELECT id, employee_id AS "employeeId", title, category, file_name AS "fileName",
    content_type AS "contentType", byte_size AS "byteSize", shared_with_employee AS "sharedWithEmployee",
    acknowledgement_required AS "acknowledgementRequired", acknowledged_at AS "acknowledgedAt",
    uploaded_at AS "uploadedAt", removed_at AS "removedAt", version::text AS version
  FROM app.employee_documents WHERE company_id = app.current_company_id()`;
const documentJson = (d: DocumentRow) => ({ ...d, version: Number(d.version) });

function sendFile(
  reply: FastifyReply,
  file: { fileName: string; contentType: string; content: Buffer },
) {
  const ascii = file.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return reply
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "sandbox; default-src 'none'")
    .header(
      'content-disposition',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    )
    .type(file.contentType)
    .send(file.content);
}

/**
 * Separation of duties (review fix, ADR 0027): HR routes never act on the
 * caller's own record; employees use their own documents in My Work.
 */
async function refuseOwnRecord(tx: TenantTransaction, employeeId: string) {
  const own = (
    await tx.query<{ id: string | null }>(
      'SELECT app.current_employee_id() AS id',
    )
  ).rows[0]?.id;
  if (own === employeeId)
    throw new ApiError(
      403,
      'You cannot manage documents on your own record. Ask someone else in HR.',
    );
}

export const employeeDocumentRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  app.addContentTypeParser(
    documentTypes,
    { parseAs: 'buffer', bodyLimit: documentLimits.bytes },
    (_request, body, done) => done(null, body),
  );
  const authorize = <Result>(
    request: FastifyRequest,
    companyId: string,
    permission: Permission,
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
        permission,
        ...(write ? { requireCsrf: true } : {}),
      },
      operation,
    );

  app.get(
    '/companies/:companyId/employees/:employeeId/documents',
    { config: { permission: 'documents.view' } },
    async (request, reply) => {
      const { companyId, employeeId } = parse(employeeParams, request.params);
      const items = await authorize(
        request,
        companyId,
        'documents.view',
        false,
        async (tx) => {
          await refuseOwnRecord(tx, employeeId);
          return (
            await tx.query<DocumentRow>(
              `${selectDocuments} AND employee_id = $1 ORDER BY uploaded_at DESC LIMIT 200`,
              [employeeId],
            )
          ).rows.map(documentJson);
        },
      );
      return reply.header('cache-control', 'no-store').send({ items });
    },
  );

  app.post(
    '/companies/:companyId/employees/:employeeId/documents',
    {
      bodyLimit: documentLimits.bytes,
      config: { permission: 'documents.upload' },
    },
    async (request, reply) => {
      const { companyId, employeeId } = parse(employeeParams, request.params);
      const headers = parse(uploadHeaders, request.headers);
      if (!(request.body instanceof Buffer))
        throw new ApiError(415, documentProblemMessages['unsupported-type']);
      const bytes = new Uint8Array(request.body);
      const checked = checkDocument(bytes);
      if (!checked.ok)
        throw new ApiError(
          checked.problem === 'too-large' ? 413 : 422,
          documentProblemMessages[checked.problem],
        );
      const share = headers['x-document-share'] === 'true';
      const acknowledge = share && headers['x-document-acknowledge'] === 'true';
      const rawName = request.headers['x-file-name'];
      const fileName = safeFileName(
        typeof rawName === 'string' ? rawName : '',
        checked.contentType,
      );
      const result = await authorize(
        request,
        companyId,
        'documents.upload',
        true,
        async (tx, principal) => {
          await refuseOwnRecord(tx, employeeId);
          const employee = (
            await tx.query(
              'SELECT 1 FROM app.employees WHERE company_id = app.current_company_id() AND id = $1',
              [employeeId],
            )
          ).rowCount;
          if (!employee) throw new ApiError(404, 'Employee was not found');
          const id = randomUUID();
          await tx.query(
            `INSERT INTO app.employee_documents
               (id, company_id, employee_id, title, category, file_name, content_type, byte_size,
                sha256, content, shared_with_employee, acknowledgement_required, uploaded_by_membership_id)
             VALUES ($1, app.current_company_id(), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              id,
              employeeId,
              headers['x-document-title'],
              headers['x-document-category'],
              fileName,
              checked.contentType,
              bytes.length,
              createHash('sha256').update(bytes).digest('hex'),
              Buffer.from(bytes),
              share,
              acknowledge,
              principal.membershipId,
            ],
          );
          if (share) {
            const recipients = (
              await tx.query<{ id: string }>(
                `SELECT id FROM app.company_memberships
                 WHERE company_id = app.current_company_id() AND employee_id = $1 AND status = 'active'`,
                [employeeId],
              )
            ).rows.map((r) => r.id);
            await notifyMembers(tx, 'document.shared', recipients, {
              documentId: id,
            });
          }
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'employee.document-uploaded',
            targetType: 'employee',
            targetId: employeeId,
            metadata: { category: headers['x-document-category'] },
          });
          return { id, version: 1 };
        },
      );
      return reply.header('cache-control', 'no-store').status(201).send(result);
    },
  );

  app.get(
    '/companies/:companyId/employees/:employeeId/documents/:documentId/file',
    { config: { permission: 'documents.view' } },
    async (request, reply) => {
      const { companyId, employeeId, documentId } = parse(
        documentParams,
        request.params,
      );
      const file = await authorize(
        request,
        companyId,
        'documents.view',
        false,
        async (tx, principal) => {
          await refuseOwnRecord(tx, employeeId);
          const row = (
            await tx.query<{
              fileName: string;
              contentType: string;
              content: Buffer | null;
            }>(
              `SELECT file_name AS "fileName", content_type AS "contentType", content
               FROM app.employee_documents
               WHERE company_id = app.current_company_id() AND employee_id = $1 AND id = $2`,
              [employeeId, documentId],
            )
          ).rows[0];
          if (!row?.content) throw new ApiError(404, 'Document not found');
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'employee.document-downloaded',
            targetType: 'employee-document',
            targetId: documentId,
          });
          return { ...row, content: row.content };
        },
      );
      return sendFile(reply, file);
    },
  );

  app.post(
    '/companies/:companyId/employees/:employeeId/documents/:documentId/remove',
    { config: { permission: 'documents.upload' } },
    async (request, reply) => {
      const { companyId, employeeId, documentId } = parse(
        documentParams,
        request.params,
      );
      const { expectedVersion } = parse(
        z.object({ expectedVersion: z.number().int().positive() }).strict(),
        request.body,
      );
      await authorize(
        request,
        companyId,
        'documents.upload',
        true,
        async (tx, principal) => {
          await refuseOwnRecord(tx, employeeId);
          const updated = (
            await tx.query(
              `UPDATE app.employee_documents
               SET content = NULL, removed_at = statement_timestamp(),
                   removed_by_membership_id = $4, version = version + 1
               WHERE company_id = app.current_company_id() AND employee_id = $1 AND id = $2
                 AND version = $3 AND removed_at IS NULL`,
              [employeeId, documentId, expectedVersion, principal.membershipId],
            )
          ).rowCount;
          if (!updated)
            throw new ApiError(
              409,
              'This document changed or was already removed. Reload and try again.',
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'employee.document-removed',
            targetType: 'employee-document',
            targetId: documentId,
          });
        },
      );
      return reply.header('cache-control', 'no-store').status(204).send();
    },
  );

  // ---- The employee's own shared documents --------------------------------
  app.get(
    '/companies/:companyId/me/documents',
    { config: { permission: 'self.documents.view' } },
    async (request, reply) => {
      const { companyId } = parse(
        z.object({ companyId: z.uuid() }),
        request.params,
      );
      const items = await authorize(
        request,
        companyId,
        'self.documents.view',
        false,
        async (tx) =>
          (
            await tx.query<DocumentRow>(
              `${selectDocuments} AND employee_id = app.current_employee_id()
                 AND shared_with_employee AND removed_at IS NULL
               ORDER BY uploaded_at DESC LIMIT 200`,
            )
          ).rows.map(documentJson),
      );
      return reply.header('cache-control', 'no-store').send({ items });
    },
  );

  app.get(
    '/companies/:companyId/me/documents/:documentId/file',
    { config: { permission: 'self.documents.view' } },
    async (request, reply) => {
      const { companyId, documentId } = parse(ownParams, request.params);
      const file = await authorize(
        request,
        companyId,
        'self.documents.view',
        false,
        async (tx, principal) => {
          const row = (
            await tx.query<{
              fileName: string;
              contentType: string;
              content: Buffer | null;
            }>(
              `SELECT file_name AS "fileName", content_type AS "contentType", content
               FROM app.employee_documents
               WHERE company_id = app.current_company_id() AND id = $1
                 AND employee_id = app.current_employee_id()
                 AND shared_with_employee AND removed_at IS NULL`,
              [documentId],
            )
          ).rows[0];
          if (!row?.content) throw new ApiError(404, 'Document not found');
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'employee.document-downloaded',
            targetType: 'employee-document',
            targetId: documentId,
          });
          return { ...row, content: row.content };
        },
      );
      return sendFile(reply, file);
    },
  );

  app.post(
    '/companies/:companyId/me/documents/:documentId/acknowledge',
    { config: { permission: 'self.documents.view' } },
    async (request, reply) => {
      const { companyId, documentId } = parse(ownParams, request.params);
      const { expectedVersion } = parse(
        z.object({ expectedVersion: z.number().int().positive() }).strict(),
        request.body,
      );
      await authorize(
        request,
        companyId,
        'self.documents.view',
        true,
        async (tx, principal) => {
          const updated = (
            await tx.query(
              `UPDATE app.employee_documents
               SET acknowledged_at = statement_timestamp(), acknowledged_by_membership_id = $3,
                   version = version + 1
               WHERE company_id = app.current_company_id() AND id = $1 AND version = $2
                 AND employee_id = app.current_employee_id() AND shared_with_employee
                 AND acknowledgement_required AND acknowledged_at IS NULL AND removed_at IS NULL`,
              [documentId, expectedVersion, principal.membershipId],
            )
          ).rowCount;
          if (!updated)
            throw new ApiError(
              409,
              'This document does not need your acknowledgement, or it changed. Reload and try again.',
            );
          await appendSuccessfulAuditEvent(tx, principal, request.id, {
            eventType: 'employee.document-acknowledged',
            targetType: 'employee-document',
            targetId: documentId,
          });
        },
      );
      return reply.header('cache-control', 'no-store').status(204).send();
    },
  );
};
