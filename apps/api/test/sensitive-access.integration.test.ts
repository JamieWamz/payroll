import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  maskSensitive,
  sensitiveGroups,
} from '../src/routes/payroll-details.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

// Fictional values that must never appear in audit records or logs.
const details = {
  nrc: '987654/32/1',
  tpin: '9876543210',
  napsaNumber: 'FIXTURE-NAPSA-77',
  nhimaNumber: '',
  bankName: 'Fixture Bank',
  accountName: 'Fixture Person',
  accountNumber: '5550001112223',
  branchCode: '009',
  bankCode: '',
};
const secretValues = [
  '987654/32/1',
  '9876543210',
  'FIXTURE-NAPSA-77',
  '5550001112223',
];

describe('sensitive field groups', () => {
  it('names groups that hold a value, never the values', () => {
    expect(sensitiveGroups(details)).toEqual(['nrc', 'tpin', 'napsa', 'bank']);
    expect(sensitiveGroups({ nrc: ' ', tpin: '' })).toEqual([]);
  });

  it('blanks every sensitive field when masking', () => {
    const masked = maskSensitive({ ...details, openingPaye: '10.00' });
    for (const value of secretValues)
      expect(JSON.stringify(masked)).not.toContain(value);
    expect(masked['openingPaye']).toBe('10.00');
  });
});

describe.runIf(url && migrationUrl)('sensitive data access audit', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  const logs: string[] = [];
  const marker = `sensitive-${randomUUID().slice(0, 8)}`;
  let companyId: string;
  let employeeId: string;
  let headers: Record<string, string>;

  beforeAll(async () => {
    const environment = loadEnvironment({
      DATABASE_URL: url,
      NODE_ENV: 'test',
    });
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
      logger: {
        level: 'debug',
        stream: new Writable({
          write(chunk, _encoding, done) {
            logs.push(String(chunk));
            done();
          },
        }),
      },
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Sensitive Fixture',
        displayName: 'Fixture Owner',
        email: `${marker}@example.com`,
        password: 'Correct horse battery staple 2026!',
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    companyId = registration.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
    headers = {
      cookie: registration.cookies
        .map((c) => `${c.name}=${c.value}`)
        .join('; '),
      'x-csrf-token': registration.json<{ csrfToken: string }>().csrfToken,
    };
    const employee = await app.inject({
      method: 'POST',
      url: `/api/companies/${companyId}/employees`,
      headers,
      payload: {
        employeeNumber: 'SEN-001',
        employment: { positionTitle: 'Clerk', startsOn: '2026-01-01' },
        familyName: 'Fixture',
        givenName: 'Person',
      },
    });
    expect(employee.statusCode, employee.body).toBe(201);
    employeeId = employee.json<{ id: string }>().id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
  });

  it('records who viewed which groups, and nothing else', async () => {
    const saved = await app.inject({
      method: 'PUT',
      url: `/api/companies/${companyId}/employees/${employeeId}/payroll-details`,
      headers,
      payload: { expectedVersion: 0, details },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const viewed = await app.inject({
      method: 'GET',
      url: `/api/companies/${companyId}/employees/${employeeId}/payroll-details`,
      headers: { cookie: headers['cookie']! },
    });
    expect(viewed.statusCode).toBe(200);
    expect(viewed.json()).toMatchObject({ details: { nrc: details.nrc } });
    const events = await migrator.query<{
      event_type: string;
      metadata: Record<string, unknown>;
      actor: string | null;
    }>(
      `SELECT event_type, metadata, actor_user_account_id::text AS actor
       FROM app.audit_events WHERE company_id = $1 AND event_type = 'employee.sensitive-viewed'`,
      [companyId],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]!.metadata).toEqual({ fields: 'nrc,tpin,napsa,bank' });
    expect(events.rows[0]!.actor).not.toBeNull();
  });

  it('never writes the values to audit records, the outbox or logs', async () => {
    // A rejected save must not echo the submitted values into logs.
    const rejected = await app.inject({
      method: 'PUT',
      url: `/api/companies/${companyId}/employees/${employeeId}/payroll-details`,
      headers,
      payload: { expectedVersion: 1, details: { ...details, tpin: '12' } },
    });
    expect(rejected.statusCode).toBe(400);
    const audit = await migrator.query<{ metadata: unknown }>(
      'SELECT metadata FROM app.audit_events WHERE company_id = $1',
      [companyId],
    );
    const outbox = await migrator.query<{ params: unknown }>(
      'SELECT params FROM app.email_outbox WHERE company_id = $1',
      [companyId],
    );
    const stored = JSON.stringify([audit.rows, outbox.rows]);
    const written = logs.join('\n');
    expect(written).toContain('Request failed');
    for (const value of secretValues) {
      expect(stored).not.toContain(value);
      expect(written).not.toContain(value);
    }
  });
});
