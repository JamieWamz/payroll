import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import { loadEnvironment } from '../src/config/environment.js';
import type { Database } from '../src/infrastructure/database.js';
import {
  companyRoutesOf,
  registerRouteAccessGuard,
} from '../src/routes/route-access.js';

const environment = loadEnvironment({
  DATABASE_URL: 'postgres://127.0.0.1:1/unused',
  NODE_ENV: 'test',
});
const database = {} as Database;

describe('route access guard', () => {
  it('refuses to register a company route without a permission', async () => {
    const app = Fastify();
    registerRouteAccessGuard(app, { database, environment });
    await app.register(
      async (child) => {
        expect(() =>
          child.get('/companies/:companyId/unguarded', async () => 'open'),
        ).toThrow(/must declare config.permission/);
        child.get(
          '/companies/:companyId/guarded',
          { config: { permission: 'payroll.view' } },
          async () => 'guarded',
        );
      },
      { prefix: '/api' },
    );
    await app.ready();
    expect(companyRoutesOf(app)).toEqual([
      {
        method: 'GET',
        url: '/api/companies/:companyId/guarded',
        permission: 'payroll.view',
      },
    ]);
    await app.close();
  });

  it('leaves routes outside companies alone', async () => {
    const app = Fastify();
    registerRouteAccessGuard(app, { database, environment });
    app.get('/api/health/live', async () => 'ok');
    await app.ready();
    expect((await app.inject({ url: '/api/health/live' })).body).toBe('ok');
    await app.close();
  });
});
