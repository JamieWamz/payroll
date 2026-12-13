import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { createMemoryEmailSender } from '../src/modules/notifications/email-sender.js';
import {
  emailOutboxStatus,
  processEmailOutbox,
} from '../src/modules/notifications/outbox.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';
import { unusedDatabaseUrl } from './helpers/unused-database.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

interface Session {
  cookie: string;
  csrf: string;
}

describe.runIf(url && migrationUrl)('notifications and email outbox', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  const environment = loadEnvironment({
    DATABASE_URL: url ?? unusedDatabaseUrl,
    NODE_ENV: 'test',
    WEB_ORIGIN: 'https://payroll.example.com',
  });
  const database = createPostgresDatabase(environment);
  const keyring = createDataKeyring(
    `test:${randomBytes(32).toString('base64')}`,
  );
  const sender = createMemoryEmailSender();
  const marker = `notify-${randomUUID().slice(0, 8)}`;
  const password = 'Correct horse battery staple 2026!';
  let companyId: string;
  let owner: Session;
  let colleague: Session;
  let colleagueMembership: string;

  const sessionOf = (response: {
    cookies: { name: string; value: string }[];
    json: () => { csrfToken: string };
  }): Session => ({
    cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    csrf: response.json().csrfToken,
  });
  const headersOf = (session: Session) => ({
    cookie: session.cookie,
    'x-csrf-token': session.csrf,
  });
  const drain = () =>
    processEmailOutbox({ database, sender, keyring, environment }, 50);
  const ours = (address: string) =>
    sender.sent.filter((message) => message.to === address);

  async function invite(email: string) {
    const response = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/team/invitations`,
      headers: headersOf(owner),
      payload: { email, role: 'accountant' },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ id: string; token: string }>();
  }

  // Other test files leave unsent email in the shared test database (the API
  // never drains it under NODE_ENV=test). Push it out of the way, so each
  // drain here claims only this file's messages.
  beforeEach(async () => {
    await migrator.query(
      `UPDATE app.email_outbox SET next_attempt_at = statement_timestamp() + interval '1 day'
       WHERE status IN ('pending', 'sending')`,
    );
  });

  beforeAll(async () => {
    app = await buildApp({
      environment,
      database,
      keyring,
      emailSender: sender,
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Notify <Fixture> School',
        displayName: 'Fixture Owner',
        email: `${marker}-owner@example.com`,
        password,
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    companyId = registration.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
    owner = sessionOf(registration);

    const invitation = await invite(`${marker}-colleague@example.com`);
    const join = await app.inject({
      method: 'POST',
      url: '/api/auth/join-company',
      payload: {
        token: invitation.token,
        displayName: 'Fixture Colleague',
        password,
      },
    });
    expect(join.statusCode, join.body).toBe(201);
    colleague = sessionOf(join);
    colleagueMembership = join.json<{
      companies: { membershipId: string }[];
    }>().companies[0]!.membershipId;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
  });

  it('queues the invitation with its token encrypted, and sends it once', async () => {
    const address = `${marker}-invitee@example.com`;
    const invitation = await invite(address);
    const queued = await migrator.query<{
      params: Record<string, string>;
      secret_ciphertext: string;
      status: string;
    }>(
      'SELECT params, secret_ciphertext, status FROM app.email_outbox WHERE to_address = $1',
      [address],
    );
    expect(queued.rows).toHaveLength(1);
    expect(queued.rows[0]!.status).toBe('pending');
    expect(queued.rows[0]!.params).toEqual({
      companyName: 'Notify <Fixture> School',
      roleName: 'Accountant',
    });
    expect(JSON.stringify(queued.rows[0])).not.toContain(invitation.token);

    await drain();
    const [email] = ours(address);
    expect(email?.subject).toBe(
      'You’re invited to Notify <Fixture> School on ZamPayroll',
    );
    expect(email?.text).toContain(
      `https://payroll.example.com/#invite=${invitation.token}`,
    );
    expect(email?.html).toContain('Notify &lt;Fixture&gt; School');

    const sent = await migrator.query(
      'SELECT status, secret_ciphertext, sent_at FROM app.email_outbox WHERE to_address = $1',
      [address],
    );
    expect(sent.rows[0]).toMatchObject({
      status: 'sent',
      secret_ciphertext: null,
    });
    await drain();
    expect(ours(address)).toHaveLength(1);
  });

  it('retries with backoff and gives up after five attempts', async () => {
    const address = `${marker}-retry@example.com`;
    await invite(address);
    sender.failNext = 1;
    await drain();
    const first = await migrator.query<{
      status: string;
      attempts: number;
      last_error_code: string;
      due: boolean;
    }>(
      `SELECT status, attempts, last_error_code, next_attempt_at > statement_timestamp() AS due
       FROM app.email_outbox WHERE to_address = $1`,
      [address],
    );
    expect(first.rows[0]).toEqual({
      status: 'pending',
      attempts: 1,
      last_error_code: 'ESIMULATED',
      due: true,
    });

    await migrator.query(
      `UPDATE app.email_outbox SET attempts = 4, next_attempt_at = statement_timestamp()
       WHERE to_address = $1`,
      [address],
    );
    sender.failNext = 1;
    const ids = await migrator.query<{ id: string }>(
      'SELECT id FROM app.email_outbox WHERE to_address = $1',
      [address],
    );
    await drain();
    const final = await migrator.query(
      'SELECT status, attempts, secret_ciphertext FROM app.email_outbox WHERE to_address = $1',
      [address],
    );
    expect(final.rows[0]).toEqual({
      status: 'failed',
      attempts: 5,
      secret_ciphertext: null,
    });
    const audit = await migrator.query(
      "SELECT metadata FROM app.audit_events WHERE event_type = 'notification.email-failed' AND target_id = $1",
      [ids.rows[0]!.id],
    );
    expect(audit.rows).toEqual([
      { metadata: { template: 'invitation', error: 'ESIMULATED' } },
    ]);
    expect(ours(address)).toEqual([]);
    sender.failNext = 0;
  });

  it('sends each email once when two workers drain at the same time, and reports the outbox state', async () => {
    const owners = new Pool({ connectionString: migrationUrl, max: 1 });
    const addresses = Array.from(
      { length: 6 },
      (_, index) => `${marker}-dup-${index}@example.com`,
    );
    try {
      for (const address of addresses)
        await owners.query(
          `INSERT INTO app.email_outbox (id, to_address, template, params)
           VALUES ($1, $2, 'password-changed', '{"companyName":"Fixture"}')`,
          [randomUUID(), address],
        );
      const status = await emailOutboxStatus(database);
      expect(status.pending).toBeGreaterThanOrEqual(6);
      expect(Object.keys(status).sort()).toEqual([
        'failedLast24Hours',
        'leaseExpired',
        'oldestWaitingSeconds',
        'pending',
        'sending',
      ]);
      // Two processes (an API and a worker, or two workers in a deploy).
      await Promise.all([drain(), drain()]);
      for (const address of addresses) expect(ours(address)).toHaveLength(1);
    } finally {
      await owners.end();
    }
  });

  it('gives the runtime role no direct access to the outbox', async () => {
    const runtime = new Pool({ connectionString: url, max: 1 });
    try {
      await expect(
        runtime.query('SELECT * FROM app.email_outbox LIMIT 1'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        runtime.query(
          "SELECT app.enqueue_email($1, $2, 'someone@example.com', 'invitation', '{}', NULL)",
          [randomUUID(), companyId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await runtime.end();
    }
  });

  it('shows notifications only to their recipient', async () => {
    await migrator.query(
      `INSERT INTO app.notifications (id, company_id, recipient_membership_id, kind, params)
       VALUES ($1, $2, $3, 'payroll.finalized', '{"periodStartsOn":"2026-01-01"}')`,
      [randomUUID(), companyId, colleagueMembership],
    );
    const list = (session: Session) =>
      app.inject({
        method: 'GET',
        url: `/api/companies/${companyId}/notifications`,
        headers: { cookie: session.cookie },
      });
    const mine = await list(colleague);
    expect(mine.statusCode, mine.body).toBe(200);
    const body = mine.json<{
      items: { id: string; kind: string }[];
      unread: number;
    }>();
    expect(body.unread).toBe(1);
    expect(body.items.map((item) => item.kind)).toEqual(['payroll.finalized']);
    expect((await list(owner)).json()).toMatchObject({ items: [], unread: 0 });

    const id = body.items[0]!.id;
    const ownerMark = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/notifications/${id}/read`,
      headers: headersOf(owner),
    });
    expect(ownerMark.statusCode).toBe(404);
    const mark = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/notifications/${id}/read`,
      headers: headersOf(colleague),
    });
    expect(mark.statusCode).toBe(204);
    expect((await list(colleague)).json()).toMatchObject({ unread: 0 });
  });
});
