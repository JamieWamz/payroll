import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

import { sessionCookieName } from './authentication-cookies.js';
import { createKeyedRateLimiter } from './keyed-rate-limit.js';

/**
 * Routes that render files, read an uploaded one or run a payroll
 * calculation: PDFs, CSV and XLSX files, document downloads, data exports,
 * reports, bank files and calculation. Matched on the route pattern, so new
 * routes of the same shape are covered.
 */
const expensiveRoute =
  /\/(?:pdf|file|data-export|report|export-preview|calculate|payment-schedule|payments|statement-template|template|layout-sheet|bank-payment-file|bank-payment-preview)$|\/documents\/:kind$|\/template-export\/:templateId$|\/bank-payments\/(?:analyse|validate)$/;

export function isExpensiveRoute(routeUrl: string | undefined): boolean {
  return routeUrl !== undefined && expensiveRoute.test(routeUrl);
}

/** Per session: enough for real work, not for scripted bulk generation. */
export const expensiveRequestLimit = { max: 30, windowMs: 60_000 } as const;

/**
 * Holds each signed-in session (or, without one, each client address) to
 * expensiveRequestLimit across all expensive routes, on top of Nginx's
 * per-address limit (audit finding S2). In memory, per API process.
 */
export function registerExpensiveRequestLimit(
  app: FastifyInstance,
  perMinute: number = expensiveRequestLimit.max,
): void {
  const limiter = createKeyedRateLimiter({
    max: perMinute,
    windowMs: expensiveRequestLimit.windowMs,
  });
  app.addHook('onRequest', async (request, reply) => {
    if (!isExpensiveRoute(request.routeOptions.url)) return;
    const session = request.cookies?.[sessionCookieName];
    const key = session
      ? `session:${createHash('sha256').update(session).digest('hex')}`
      : `address:${request.ip}`;
    if (limiter.allow(key)) return;
    return reply
      .code(429)
      .header('retry-after', String(expensiveRequestLimit.windowMs / 1000))
      .send({
        message:
          'Too many downloads or calculations in a minute. Wait a minute and try again.',
      });
  });
}
