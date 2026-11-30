import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createLoggerOptions } from '../src/config/logger.js';
import type { Database } from '../src/infrastructure/database.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';

/**
 * Characterizes the API's request logging and response headers with the
 * production logger options, without a database: health checks, a company
 * route refused before any query, an unknown route and a malformed body.
 */
const apps: Awaited<ReturnType<typeof buildApp>>[] = [];

const database: Database = {
  async checkHealth() {},
  async close() {},
  async withSystemTransaction() {
    throw new Error('Unexpected database use in observability test');
  },
  async withTenantTransaction() {
    throw new Error('Unexpected database use in observability test');
  },
};

const companyId = '7b0f8f3e-2a51-4d7c-9a8e-3f1d2c4b5a69';

async function appWithCapturedLogs(
  overrides: Record<string, string> = {},
): Promise<{
  app: Awaited<ReturnType<typeof buildApp>>;
  lines: () => Record<string, unknown>[];
  raw: () => string;
}> {
  const environment = loadEnvironment({
    DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
    NODE_ENV: 'development',
    ...overrides,
  });
  const options = createLoggerOptions(environment);
  if (options === false) throw new Error('Expected logging enabled');
  const chunks: string[] = [];
  const app = await buildApp({
    database,
    environment,
    emailSender: createMemoryEmailSender(),
    logger: {
      ...options,
      level: 'trace',
      stream: new Writable({
        write(chunk, _encoding, done) {
          chunks.push(String(chunk));
          done();
        },
      }),
    },
  });
  apps.push(app);
  return {
    app,
    raw: () => chunks.join(''),
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

const completed = (lines: Record<string, unknown>[]) =>
  lines.filter((line) => line['msg'] === 'Request completed');

afterEach(async () => {
  await Promise.all(apps.splice(0).map(async (app) => app.close()));
});

describe('request logging', () => {
  it('logs the method, route pattern, status, duration and request id only', async () => {
    const { app, lines, raw } = await appWithCapturedLogs();

    const response = await app.inject({
      method: 'GET',
      url: '/api/health/live?email=fixture.person@example.com',
      headers: { cookie: 'zampayroll_session=hidden-session-cookie' },
    });

    expect(response.statusCode).toBe(200);
    const [line, ...rest] = completed(lines());
    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      level: 30,
      method: 'GET',
      route: '/api/health/live',
      statusCode: 200,
    });
    expect(typeof line!['durationMs']).toBe('number');
    expect(typeof line!['reqId']).toBe('string');
    expect(raw()).not.toContain('example.com');
    expect(raw()).not.toContain('hidden-session-cookie');
    expect(raw()).not.toContain('?');
  });

  it('logs company routes by pattern, never the company id or query', async () => {
    const { app, lines, raw } = await appWithCapturedLogs();

    const response = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/employees?search=987654%2F32%2F1`,
    });

    expect(response.statusCode).toBe(401);
    expect(completed(lines())).toEqual([
      expect.objectContaining({
        method: 'GET',
        route: '/api/companies/:companyId/employees',
        statusCode: 401,
      }),
    ]);
    expect(raw()).not.toContain(companyId);
    expect(raw()).not.toContain('987654');
  });

  it('logs unknown routes as unmatched without the raw URL', async () => {
    const { app, lines, raw } = await appWithCapturedLogs();

    const response = await app.inject({
      method: 'GET',
      url: '/api/not-a-route/fixture.person@example.com?token=hidden-token',
    });

    expect(response.statusCode).toBe(404);
    expect(completed(lines())).toEqual([
      expect.objectContaining({ route: 'unmatched', statusCode: 404 }),
    ]);
    expect(raw()).not.toContain('example.com');
    expect(raw()).not.toContain('hidden-token');
  });

  it('logs a rejected body by failure category, never the body', async () => {
    const { app, lines, raw } = await appWithCapturedLogs();

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{"email":"fixture.person@example.com","password":"hidden-pass',
    });

    expect(response.statusCode).toBe(400);
    const failures = lines().filter((line) => line['msg'] === 'Request failed');
    expect(failures).toEqual([
      expect.objectContaining({
        level: 40,
        statusCode: 400,
        failure: expect.objectContaining({ type: expect.any(String) }),
      }),
    ]);
    expect(raw()).not.toContain('example.com');
    expect(raw()).not.toContain('hidden-pass');
  });

  it('does not log requests under NODE_ENV=test', async () => {
    const { app, lines } = await appWithCapturedLogs({ NODE_ENV: 'test' });

    await app.inject({ method: 'GET', url: '/api/health/live' });

    expect(completed(lines())).toEqual([]);
  });
});

describe('response headers', () => {
  it('sends the baseline headers on JSON responses', async () => {
    const { app } = await appWithCapturedLogs();

    const response = await app.inject({
      method: 'GET',
      url: '/api/health/live',
    });

    expect(response.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'no-store',
    });
  });

  it('sends the baseline headers on errors from the auth guard', async () => {
    const { app } = await appWithCapturedLogs();

    const response = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/employees`,
    });

    expect(response.statusCode).toBe(401);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });
});
