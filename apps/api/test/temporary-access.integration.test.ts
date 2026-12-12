import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const password = 'Correct horse battery staple 2026!';

interface Session {
  cookie: string;
  csrf: string;
}

const day = (offset: number) => {
  const date = new Date(Date.now() + offset * 86_400_000);
  return date.toISOString().slice(0, 10);
};

// ADR 0032. Fictional people.
describe.runIf(url && migrationUrl)(
  'temporary access for implementation partners',
  () => {
    let app: Awaited<ReturnType<typeof buildApp>>;
    let migrator: Pool;
    let companyId: string;
    let owner: Session;
    let partner: Session;
    let partnerMembership: string;
    const marker = `temp-${randomUUID().slice(0, 8)}`;
    let address = 0;
    const nextAddress = () => `198.51.100.${(address++ % 250) + 1}`;
    const sessionOf = (response: {
      cookies: { name: string; value: string }[];
      json: () => { csrfToken: string };
    }): Session => ({
      cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      csrf: response.json().csrfToken,
    });
    const call = (
      session: Session,
      method: 'GET' | 'PATCH' | 'POST',
      path: string,
      payload?: object,
    ) =>
      app.inject({
        method,
        url: `/api/companies/${companyId}${path}`,
        headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
        remoteAddress: nextAddress(),
        ...(payload ? { payload } : {}),
      });
    const version = async () =>
      (await call(owner, 'GET', '/team'))
        .json<{ members: { id: string; version: number }[] }>()
        .members.find((m) => m.id === partnerMembership)!.version;
    const limit = async (accessEndsOn: string | null) =>
      call(owner, 'PATCH', `/team/members/${partnerMembership}`, {
        expectedVersion: await version(),
        accessEndsOn,
      });

    beforeAll(async () => {
      const environment = loadEnvironment({
        DATABASE_URL: url,
        NODE_ENV: 'test',
      });
      app = await buildApp({
        environment,
        database: createPostgresDatabase(environment),
      });
      migrator = new Pool({ connectionString: migrationUrl, max: 1 });
      const registered = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: nextAddress(),
        payload: await withWorkspaceInvitation({
          companyCode: marker,
          companyName: 'Temporary Access Fixture School',
          displayName: 'Fixture Owner',
          email: `${marker}@example.com`,
          password,
        }),
      });
      expect(registered.statusCode, registered.body).toBe(201);
      companyId = registered.json<{ companies: { id: string }[] }>()
        .companies[0]!.id;
      owner = sessionOf(registered);
      const invite = await call(owner, 'POST', '/team/invitations', {
        email: `${marker}-partner@example.com`,
        role: 'accountant',
      });
      expect(invite.statusCode, invite.body).toBe(201);
      const joined = await app.inject({
        method: 'POST',
        url: '/api/auth/join-company',
        remoteAddress: nextAddress(),
        payload: {
          token: invite.json<{ token: string }>().token,
          displayName: 'Fixture Partner',
          password,
        },
      });
      expect(joined.statusCode, joined.body).toBe(201);
      partner = sessionOf(joined);
      partnerMembership = (
        await migrator.query<{ id: string }>(
          `SELECT m.id FROM app.company_memberships m JOIN app.user_accounts a ON a.id = m.user_account_id
         WHERE m.company_id = $1 AND a.email = $2`,
          [companyId, `${marker}-partner@example.com`],
        )
      ).rows[0]!.id;
    }, 120_000);

    afterAll(async () => {
      await migrator?.end();
      await app?.close();
    });

    it('limits access to at most 30 days ahead', async () => {
      expect((await limit(day(45))).statusCode).toBe(400);
      expect((await limit(day(31))).statusCode).toBe(400);
      expect((await limit(day(-1))).statusCode).toBe(400);
      expect((await limit('2026-02-30')).statusCode).toBe(400);
      const limited = await limit(day(14));
      expect(limited.statusCode, limited.body).toBe(204);
      const member = (await call(owner, 'GET', '/team'))
        .json<{ members: { id: string; accessExpiresAt: string | null }[] }>()
        .members.find((m) => m.id === partnerMembership)!;
      expect(member.accessExpiresAt).not.toBeNull();
      expect((await call(partner, 'GET', '/payroll-runs')).statusCode).toBe(
        200,
      );
    });

    it('ends access by itself when the date passes, and can be restored', async () => {
      await migrator.query(
        `UPDATE app.company_memberships SET created_at = created_at - interval '1 day',
         access_expires_at = statement_timestamp() - interval '1 minute'
       WHERE id = $1`,
        [partnerMembership],
      );
      expect((await call(partner, 'GET', '/payroll-runs')).statusCode).toBe(
        403,
      );
      expect((await limit(null)).statusCode).toBe(204);
      expect((await call(partner, 'GET', '/payroll-runs')).statusCode).toBe(
        200,
      );
      const events = await migrator.query<{ type: string }>(
        `SELECT DISTINCT event_type AS type FROM app.audit_events
       WHERE company_id = $1 AND event_type LIKE 'team.member-access-%' ORDER BY 1`,
        [companyId],
      );
      expect(events.rows.map((r) => r.type)).toEqual([
        'team.member-access-limited',
        'team.member-access-unlimited',
      ]);
    });

    it('stops a time-limited administrator from inviting or changing limits', async () => {
      const invite = await call(owner, 'POST', '/team/invitations', {
        email: `${marker}-admin@example.com`,
        role: 'administrator',
      });
      expect(invite.statusCode, invite.body).toBe(201);
      const joined = await app.inject({
        method: 'POST',
        url: '/api/auth/join-company',
        remoteAddress: nextAddress(),
        payload: {
          token: invite.json<{ token: string }>().token,
          displayName: 'Fixture Implementer',
          password,
        },
      });
      expect(joined.statusCode, joined.body).toBe(201);
      const implementer = sessionOf(joined);
      const adminMembership = (
        await migrator.query<{ id: string }>(
          `SELECT m.id FROM app.company_memberships m JOIN app.user_accounts a ON a.id = m.user_account_id
         WHERE m.company_id = $1 AND a.email = $2`,
          [companyId, `${marker}-admin@example.com`],
        )
      ).rows[0]!.id;
      const team = (await call(owner, 'GET', '/team')).json<{
        members: { id: string; version: number }[];
      }>();
      const adminVersion = team.members.find(
        (m) => m.id === adminMembership,
      )!.version;
      expect(
        (
          await call(owner, 'PATCH', `/team/members/${adminMembership}`, {
            expectedVersion: adminVersion,
            accessEndsOn: day(30),
          })
        ).statusCode,
      ).toBe(204);
      const invited = await call(implementer, 'POST', '/team/invitations', {
        email: `${marker}-another@example.com`,
        role: 'accountant',
      });
      expect(invited.statusCode).toBe(403);
      expect(
        (
          await call(
            implementer,
            'PATCH',
            `/team/members/${partnerMembership}`,
            {
              expectedVersion: await version(),
              accessEndsOn: null,
            },
          )
        ).statusCode,
      ).toBe(403);
    });

    it('is not something the partner can change for themselves', async () => {
      const response = await call(
        partner,
        'PATCH',
        `/team/members/${partnerMembership}`,
        {
          expectedVersion: await version(),
          accessEndsOn: null,
        },
      );
      expect(response.statusCode).toBe(403);
    });
  },
);
