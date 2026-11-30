import helmet from '@fastify/helmet';
import type { FastifyInstance } from 'fastify';

import type { Environment } from './environment.js';

/**
 * The API's response-header baseline (see SECURITY.md, "API response
 * headers"). The API serves JSON and file downloads only, never pages, so
 * its content policy allows nothing to load or frame it. The web Nginx sets
 * the page policy for the React app and leaves /api responses to these.
 */
export const apiContentSecurityPolicy =
  "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'";

/** One year, without includeSubDomains or preload: the operator decides those. */
export const strictTransportSecurity = 'max-age=31536000';

export async function registerSecurityHeaders(
  app: FastifyInstance,
  environment: Environment,
): Promise<void> {
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    frameguard: { action: 'deny' },
    // Sent below, and only where a browser can rely on it.
    hsts: false,
    referrerPolicy: { policy: 'no-referrer' },
  });

  const sendsHsts = ['staging', 'production'].includes(
    environment.DEPLOYMENT_ENV,
  );

  app.addHook('onSend', async (request, reply, payload) => {
    // Every API answer is per-user or operational; a route that wants caching
    // must say so itself.
    if (!reply.hasHeader('cache-control'))
      void reply.header('cache-control', 'no-store');
    // request.protocol reflects X-Forwarded-Proto only with TRUST_PROXY, so a
    // plain-HTTP hop (local Compose, CI) never advertises HSTS.
    if (sendsHsts && request.protocol === 'https')
      void reply.header('strict-transport-security', strictTransportSecurity);
    return payload;
  });
}
