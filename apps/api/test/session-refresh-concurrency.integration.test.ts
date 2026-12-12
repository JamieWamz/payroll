import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const password = 'Correct horse battery staple 2026!';

/*
 * A request refreshes its session row. Another request from the same person
 * that holds that row (a long transaction) must not make this one wait until
 * the statement timeout. Fictional data only.
 */
describe.runIf(url && migrationUrl)(
  'session refresh under concurrent requests',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let migrator: Pool;
    let companyId: string;
    let userId: string;
    let cookie: string;
    let csrf: string;
    const marker = `sess-${randomUUID().slice(0, 8)}`;
    let address = 0;
    const nextAddress = () => `198.51.100.${(address++ % 250) + 1}`;
    const get = (path: string) =>
      app.inject({
        method: 'GET',
        url: path,
        headers: { cookie, 'x-csrf-token': csrf },
        remoteAddress: nextAddress(),
      });
    const lastSeen = async () =>
      (
        await migrator.query<{ last_seen_at: Date }>(
          'SELECT last_seen_at FROM app.sessions WHERE user_account_id = $1 AND revoked_at IS NULL',
          [userId],
        )
      ).rows[0]!.last_seen_at.getTime();
    /** Holds the person's session row as a long request would. */
    const holdSessionRow = async (): Promise<PoolClient> => {
      const holder = await migrator.connect();
      await holder.query('BEGIN');
      await holder.query(
        'SELECT id FROM app.sessions WHERE user_account_id = $1 AND revoked_at IS NULL FOR UPDATE',
        [userId],
      );
      return holder;
    };

    beforeAll(async () => {
      const environment = loadEnvironment({
        DATABASE_URL: url,
        NODE_ENV: 'test',
        DATABASE_STATEMENT_TIMEOUT_MS: '2000',
      });
      app = await buildApp({
        environment,
        database: createPostgresDatabase(environment),
      });
      migrator = new Pool({ connectionString: migrationUrl, max: 2 });
      const registered = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: nextAddress(),
        payload: await withWorkspaceInvitation({
          companyCode: marker,
          companyName: 'Session Fixture School',
          displayName: 'Fixture Owner',
          email: `${marker}@example.com`,
          password,
        }),
      });
      expect(registered.statusCode, registered.body).toBe(201);
      const body = registered.json<{
        companies: { id: string }[];
        user: { id: string };
        csrfToken: string;
      }>();
      companyId = body.companies[0]!.id;
      userId = body.user.id;
      csrf = body.csrfToken;
      cookie = registered.cookies
        .map((c: { name: string; value: string }) => `${c.name}=${c.value}`)
        .join('; ');
    }, 120_000);

    afterAll(async () => {
      await migrator?.end();
      await app?.close();
    });

    it('still refreshes the session when nothing else holds it', async () => {
      const before = await lastSeen();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const response = await get(`/api/companies/${companyId}/setup`);
      expect(response.statusCode, response.body).toBe(200);
      expect(await lastSeen()).toBeGreaterThan(before);
    });

    it('answers company and session requests while another request holds the session row', async () => {
      const holder = await holdSessionRow();
      try {
        const started = Date.now();
        const [company, session] = await Promise.all([
          get(`/api/companies/${companyId}/setup`),
          get('/api/auth/session'),
        ]);
        expect(company.statusCode, company.body).toBe(200);
        expect(session.statusCode, session.body).toBe(200);
        // The statement timeout is 2 s here; waiting on the lock would fail.
        expect(Date.now() - started).toBeLessThan(1_500);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });

    it('refuses a revoked session even while its row is held', async () => {
      const signOut = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { cookie, 'x-csrf-token': csrf },
        remoteAddress: nextAddress(),
      });
      expect([200, 204]).toContain(signOut.statusCode);
      const holder = await migrator.connect();
      await holder.query('BEGIN');
      await holder.query(
        'SELECT id FROM app.sessions WHERE user_account_id = $1 FOR UPDATE',
        [userId],
      );
      try {
        expect(
          (await get(`/api/companies/${companyId}/setup`)).statusCode,
        ).toBe(401);
        expect((await get('/api/auth/session')).statusCode).toBe(401);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });
  },
);
