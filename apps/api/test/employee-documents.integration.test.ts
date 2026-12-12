import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { addPaidEmployee, type ApiCall } from './helpers/payroll-fixture.js';
import { reassignRole } from './helpers/roles.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;
const password = 'Correct horse battery staple 2026!';

interface Session {
  cookie: string;
  csrf: string;
}
interface Doc {
  id: string;
  title: string;
  sharedWithEmployee: boolean;
  acknowledgedAt: string | null;
  removedAt: string | null;
  version: number;
}

// ADR 0027. Fictional people and files.
const pdf = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n%%EOF\n',
  'latin1',
);

describe.runIf(url && migrationUrl)('employee documents', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  let companyId: string;
  let owner: Session;
  let employee1: Session;
  let employee2: Session;
  let e1: string;
  const marker = `docs-${randomUUID().slice(0, 8)}`;
  let address = 0;
  const nextAddress = () => `198.51.100.${(address++ % 250) + 1}`;
  const sessionOf = (response: {
    cookies: { name: string; value: string }[];
    json: () => { csrfToken: string };
  }): Session => ({
    cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    csrf: response.json().csrfToken,
  });
  const as =
    (session: Session): ApiCall =>
    (method, path, payload) =>
      app.inject({
        method,
        url: `/api/companies/${companyId}${path}`,
        headers: { cookie: session.cookie, 'x-csrf-token': session.csrf },
        remoteAddress: nextAddress(),
        ...(payload ? { payload } : {}),
      });
  const get = (session: Session, path: string) =>
    app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}${path}`,
      headers: { cookie: session.cookie },
    });
  const upload = (
    body: Buffer,
    title: string,
    options: { share?: boolean; acknowledge?: boolean; type?: string } = {},
  ) =>
    app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/employees/${e1}/documents`,
      headers: {
        cookie: owner.cookie,
        'x-csrf-token': owner.csrf,
        'content-type': options.type ?? 'application/pdf',
        'x-document-title': encodeURIComponent(title),
        'x-document-category': 'contract',
        'x-document-share': String(options.share ?? false),
        'x-document-acknowledge': String(options.acknowledge ?? false),
        'x-file-name': encodeURIComponent(`${title}.pdf`),
      },
      payload: body,
    });
  const mine = async (session: Session) =>
    (await get(session, '/me/documents')).json<{ items: Doc[] }>().items;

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
        companyName: 'Documents Fixture Clinic',
        displayName: 'Fixture Owner',
        email: `${marker}@example.com`,
        password,
      }),
    });
    expect(registered.statusCode, registered.body).toBe(201);
    companyId = registered.json<{ companies: { id: string }[] }>().companies[0]!
      .id;
    owner = sessionOf(registered);
    const ids: string[] = [];
    for (const [number, given] of [
      ['D-001', 'Mwila'],
      ['D-002', 'Chanda'],
    ] as const)
      ids.push(
        (
          await addPaidEmployee(as(owner), {
            employeeNumber: number,
            givenName: given,
            familyName: 'Fixture',
            salary: '6000.00',
            startsOn: '2026-01-01',
          })
        ).employeeId,
      );
    e1 = ids[0]!;
    const sessions: Session[] = [];
    for (const [index, number] of ['D-001', 'D-002'].entries()) {
      const invite = await as(owner)(
        'POST',
        `/employees/${ids[index]}/invitations`,
        {
          email: `${marker}-${number.toLowerCase()}@example.com`,
        },
      );
      expect(invite.statusCode, invite.body).toBe(201);
      const joined = await app.inject({
        method: 'POST',
        url: '/api/auth/join-company',
        remoteAddress: nextAddress(),
        payload: {
          token: invite.json<{ token: string }>().token,
          displayName: 'Fixture Member',
          password,
          employeeNumber: number,
        },
      });
      expect(joined.statusCode, joined.body).toBe(201);
      sessions.push(sessionOf(joined));
    }
    [employee1, employee2] = sessions as [Session, Session];
  }, 300_000);

  afterAll(async () => {
    await migrator?.end();
    await app?.close();
  });

  it('accepts PDF, PNG and JPEG by content and refuses anything else', async () => {
    expect(
      (
        await upload(pdf, 'Employment contract', {
          share: true,
          acknowledge: true,
        })
      ).statusCode,
    ).toBe(201);
    expect((await upload(pdf, 'Disciplinary note')).statusCode).toBe(201);
    const html = await upload(
      Buffer.from('<html><script>alert(1)</script>'),
      'Page',
      {
        type: 'application/pdf',
      },
    );
    expect(html.statusCode).toBe(422);
    const active = await upload(
      Buffer.from(
        '%PDF-1.4\n<< /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>',
        'latin1',
      ),
      'Scripted',
    );
    expect(active.statusCode).toBe(422);
    expect(active.body).toContain('scripts');
    expect(
      (await upload(Buffer.from('plain text'), 'Text', { type: 'text/plain' }))
        .statusCode,
    ).toBe(415);
  });

  it('shows the employee only documents shared with them, and only their own', async () => {
    const items = await mine(employee1);
    expect(items.map((d) => d.title)).toEqual(['Employment contract']);
    expect(await mine(employee2)).toEqual([]);
    const hidden = (await get(owner, `/employees/${e1}/documents`))
      .json<{ items: Doc[] }>()
      .items.find((d) => d.title === 'Disciplinary note')!;
    expect(
      (await get(employee1, `/me/documents/${hidden.id}/file`)).statusCode,
    ).toBe(404);
    expect(
      (await get(employee2, `/me/documents/${items[0]!.id}/file`)).statusCode,
    ).toBe(404);
    expect(
      (await get(employee1, `/employees/${e1}/documents`)).statusCode,
    ).toBe(403);
    const told = await migrator.query(
      `SELECT 1 FROM app.notifications n JOIN app.company_memberships m
         ON m.company_id = n.company_id AND m.id = n.recipient_membership_id
       WHERE n.company_id = $1 AND m.employee_id = $2 AND n.kind = 'document.shared'`,
      [companyId, e1],
    );
    expect(told.rowCount).toBe(1);
  });

  it('downloads as a sandboxed attachment and is acknowledged once', async () => {
    const doc = (await mine(employee1))[0]!;
    const file = await get(employee1, `/me/documents/${doc.id}/file`);
    expect(file.statusCode).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toContain('attachment;');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.headers['content-security-policy']).toContain('sandbox');
    expect(file.rawPayload.equals(pdf)).toBe(true);
    const acknowledge = () =>
      as(employee1)('POST', `/me/documents/${doc.id}/acknowledge`, {
        expectedVersion: doc.version,
      });
    expect((await acknowledge()).statusCode).toBe(204);
    expect((await acknowledge()).statusCode).toBe(409);
    expect((await mine(employee1))[0]!.acknowledgedAt).not.toBeNull();
  });

  it('needs documents permissions, and removal clears the file but keeps the record', async () => {
    await reassignRole(migrator, companyId, 'owner', 'accountant');
    try {
      expect((await get(owner, `/employees/${e1}/documents`)).statusCode).toBe(
        403,
      );
      expect((await upload(pdf, 'Not allowed')).statusCode).toBe(403);
    } finally {
      await reassignRole(migrator, companyId, 'accountant', 'owner');
    }
    const doc = (await get(owner, `/employees/${e1}/documents`))
      .json<{ items: Doc[] }>()
      .items.find((d) => d.title === 'Employment contract')!;
    const remove = () =>
      as(owner)('POST', `/employees/${e1}/documents/${doc.id}/remove`, {
        expectedVersion: doc.version,
      });
    expect((await remove()).statusCode).toBe(204);
    expect((await remove()).statusCode).toBe(409);
    expect(await mine(employee1)).toEqual([]);
    expect(
      (await get(owner, `/employees/${e1}/documents/${doc.id}/file`))
        .statusCode,
    ).toBe(404);
    const row = await migrator.query<{ content: Buffer | null; title: string }>(
      'SELECT content, title FROM app.employee_documents WHERE id = $1',
      [doc.id],
    );
    expect(row.rows[0]).toEqual({
      content: null,
      title: 'Employment contract',
    });
    await expect(
      migrator.query(
        `UPDATE app.employee_documents SET title = 'Changed', version = version + 1 WHERE id = $1`,
        [doc.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const events = await migrator.query<{ type: string }>(
      `SELECT DISTINCT event_type AS type FROM app.audit_events
       WHERE company_id = $1 AND event_type LIKE 'employee.document-%' ORDER BY 1`,
      [companyId],
    );
    expect(events.rows.map((r) => r.type)).toEqual([
      'employee.document-acknowledged',
      'employee.document-downloaded',
      'employee.document-removed',
      'employee.document-uploaded',
    ]);
  });
});
