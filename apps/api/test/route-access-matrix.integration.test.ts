import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { companyRoutesOf } from '../src/routes/route-access.js';
import { reassignRole } from './helpers/roles.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

/**
 * ADR 0017: every company route is collected from the running app, so a new
 * route is covered without being listed here. Each one must refuse a caller
 * with no session, a member of another company, a write without CSRF, and an
 * Employee-only member (except self-service routes).
 */
describe.runIf(url && migrationUrl)('company route access matrix', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let pool: Pool;
  const marker = `matrix-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  const companyIds: string[] = [];
  const userIds: string[] = [];
  let companyA: string;
  let ownerA: Session;
  let ownerB: Session;
  let employeeA: Session;

  const sessionOf = (response: {
    cookies: { name: string; value: string }[];
    json: () => { csrfToken: string };
  }): Session => ({
    cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    csrf: response.json().csrfToken,
  });

  async function register(code: string): Promise<{
    session: Session;
    companyId: string;
  }> {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: await withWorkspaceInvitation({
        companyCode: code,
        companyName: `Matrix ${code}`,
        displayName: 'Matrix Owner',
        email: `${code}@example.com`,
        password,
      }),
    });
    expect(response.statusCode, response.body).toBe(201);
    const body = response.json<{
      companies: { id: string }[];
      user: { id: string };
    }>();
    companyIds.push(body.companies[0]!.id);
    userIds.push(body.user.id);
    return { session: sessionOf(response), companyId: body.companies[0]!.id };
  }

  beforeAll(async () => {
    const environment = loadEnvironment({
      DATABASE_URL: url,
      NODE_ENV: 'test',
    });
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
    });
    pool = new Pool({ connectionString: migrationUrl });

    const a = await register(`${marker}-a`);
    companyA = a.companyId;
    ownerA = a.session;
    ownerB = (await register(`${marker}-b`)).session;

    const invitation = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyA}/team/invitations`,
      headers: { cookie: ownerA.cookie, 'x-csrf-token': ownerA.csrf },
      payload: { email: `${marker}-employee@example.com`, role: 'accountant' },
    });
    expect(invitation.statusCode, invitation.body).toBe(201);
    const join = await app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      payload: {
        token: invitation.json<{ token: string }>().token,
        displayName: 'Matrix Employee',
        password,
      },
    });
    expect(join.statusCode, join.body).toBe(201);
    userIds.push(join.json<{ user: { id: string } }>().user.id);
    employeeA = sessionOf(join);
    await reassignRole(pool, companyA, 'accountant', 'employee');
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  function pathFor(route: string): string {
    return route
      .replace(':companyId', companyA)
      .replace(':kind', 'register')
      .replace(':authority', 'zra')
      .replace(/:[A-Za-z]+/g, () => randomUUID());
  }

  async function call(
    method: string,
    route: string,
    headers: Record<string, string>,
  ): Promise<number> {
    const response = await app.inject({
      method: method as 'GET',
      url: pathFor(route),
      headers,
      ...(method === 'GET' ? {} : { payload: {} }),
    });
    return response.statusCode;
  }

  it('covers every company route', () => {
    const routes = companyRoutesOf(app);
    expect(routes.length).toBeGreaterThan(60);
    for (const route of routes) expect(route.permission).toBeTruthy();
  });

  it('refuses callers without a session', async () => {
    const failures: string[] = [];
    for (const route of companyRoutesOf(app)) {
      const status = await call(route.method, route.url, {});
      if (status !== 401)
        failures.push(`${route.method} ${route.url} → ${status}`);
    }
    expect(failures).toEqual([]);
  });

  it('refuses members of another company', async () => {
    const failures: string[] = [];
    for (const route of companyRoutesOf(app)) {
      const status = await call(route.method, route.url, {
        cookie: ownerB.cookie,
        'x-csrf-token': ownerB.csrf,
      });
      if (status !== 403)
        failures.push(`${route.method} ${route.url} → ${status}`);
    }
    expect(failures).toEqual([]);
  });

  it('refuses writes without a CSRF token, even for the Owner', async () => {
    const failures: string[] = [];
    for (const route of companyRoutesOf(app)) {
      if (route.method === 'GET') continue;
      const status = await call(route.method, route.url, {
        cookie: ownerA.cookie,
      });
      if (status !== 403)
        failures.push(`${route.method} ${route.url} → ${status}`);
    }
    expect(failures).toEqual([]);
  });

  it('refuses an Employee-only member everywhere except self-service', async () => {
    const failures: string[] = [];
    for (const route of companyRoutesOf(app)) {
      if (route.permission.startsWith('self.')) continue;
      const status = await call(route.method, route.url, {
        cookie: employeeA.cookie,
        'x-csrf-token': employeeA.csrf,
      });
      if (status !== 403)
        failures.push(`${route.method} ${route.url} → ${status}`);
    }
    expect(failures).toEqual([]);
  });

  it('refuses unknown companies the same way as other companies', async () => {
    const status = await app.inject({
      method: 'GET',
      url: `/api/companies/${randomUUID()}/employees`,
      headers: { cookie: ownerA.cookie },
    });
    expect(status.statusCode).toBe(403);
  });
});
