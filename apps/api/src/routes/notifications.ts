import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { Environment } from '../config/environment.js';
import type { Database } from '../infrastructure/database.js';
import { ApiError } from './api-error.js';
import { parse } from './payroll-runs.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

const companyParams = z.object({ companyId: z.uuid() });

/** The caller's own in-app notifications; RLS limits rows to the recipient. */
export const notificationRoutes: FastifyPluginAsync<{
  database: Database;
  environment: Environment;
}> = async (app, options) => {
  const authorize = <Result>(
    request: Parameters<typeof withAuthorizedCompanyTransaction>[1]['request'],
    companyId: string,
    write: boolean,
    operation: Parameters<typeof withAuthorizedCompanyTransaction<Result>>[2],
  ) =>
    withAuthorizedCompanyTransaction(
      options.database,
      {
        companyId,
        environment: options.environment,
        request,
        permission: 'self.notifications.view',
        ...(write ? { requireCsrf: true } : {}),
      },
      operation,
    );

  app.get(
    '/companies/:companyId/notifications',
    { config: { permission: 'self.notifications.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      const result = await authorize(request, companyId, false, async (tx) => {
        const items = await tx.query(
          `SELECT id, kind, params, created_at AS "createdAt", read_at AS "readAt"
           FROM app.notifications
           WHERE company_id = app.current_company_id()
           ORDER BY created_at DESC, id
           LIMIT 50`,
        );
        const unread = await tx.query<{ count: number }>(
          `SELECT count(*)::integer AS count FROM app.notifications
           WHERE company_id = app.current_company_id() AND read_at IS NULL`,
        );
        return { items: items.rows, unread: unread.rows[0]?.count ?? 0 };
      });
      return reply.header('cache-control', 'no-store').send(result);
    },
  );

  app.post(
    '/companies/:companyId/notifications/:id/read',
    { config: { permission: 'self.notifications.view' } },
    async (request, reply) => {
      const { companyId, id } = parse(
        companyParams.extend({ id: z.uuid() }),
        request.params,
      );
      await authorize(request, companyId, true, async (tx) => {
        const updated = await tx.query(
          `UPDATE app.notifications SET read_at = statement_timestamp()
           WHERE company_id = app.current_company_id() AND id = $1 AND read_at IS NULL
           RETURNING id`,
          [id],
        );
        if (!updated.rows.length) {
          const exists = await tx.query(
            'SELECT 1 FROM app.notifications WHERE company_id = app.current_company_id() AND id = $1',
            [id],
          );
          if (!exists.rows.length)
            throw new ApiError(404, 'Notification not found.');
        }
      });
      return reply.status(204).send();
    },
  );

  app.post(
    '/companies/:companyId/notifications/read-all',
    { config: { permission: 'self.notifications.view' } },
    async (request, reply) => {
      const { companyId } = parse(companyParams, request.params);
      await authorize(request, companyId, true, (tx) =>
        tx.query(
          `UPDATE app.notifications SET read_at = statement_timestamp()
           WHERE company_id = app.current_company_id() AND read_at IS NULL`,
        ),
      );
      return reply.status(204).send();
    },
  );
};
