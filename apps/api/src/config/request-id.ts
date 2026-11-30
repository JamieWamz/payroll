import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import type { Environment } from './environment.js';

/** Nginx's $request_id: 32 lowercase hex characters. */
const proxyRequestId = /^[0-9a-f]{32}$/;

/**
 * Request ids appear in logs and audit events. Behind the trusted proxy the
 * bundled Nginx overwrites X-Request-Id with its own $request_id, so the API
 * reuses it to join proxy and API logs. Anything else (no proxy, or a value
 * not in Nginx's format) gets a random UUID, so a client can never choose or
 * inject the id that is written to logs and the audit trail.
 */
export function createRequestIdGenerator(
  environment: Environment,
): (request: IncomingMessage) => string {
  return (request) => {
    const header = request.headers['x-request-id'];
    if (
      environment.TRUST_PROXY &&
      typeof header === 'string' &&
      proxyRequestId.test(header)
    )
      return header;
    return randomUUID();
  };
}
