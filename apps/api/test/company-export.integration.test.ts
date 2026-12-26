import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import { exportCompany } from '../src/modules/operations/company-export.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import { withWorkspaceInvitation } from './helpers/workspace-invitation.js';
import { unusedDatabaseUrl } from './helpers/unused-database.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

describe.runIf(url && migrationUrl)('company data export (finding R1)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let migrator: Pool;
  const keyring = createDataKeyring(
    `test:${randomBytes(32).toString('base64')}`,
  );
  const environment = loadEnvironment({
    DATABASE_URL: url ?? unusedDatabaseUrl,
    NODE_ENV: 'test',
  });
  const marker = `export-${randomUUID().slice(0, 8)}`;
  const directories: string[] = [];
  let companyId = '';

  beforeAll(async () => {
    app = await buildApp({
      environment,
      database: createPostgresDatabase(environment),
      keyring,
    });
    migrator = new Pool({ connectionString: migrationUrl, max: 2 });
    const registration = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      remoteAddress: '198.51.100.40',
      payload: await withWorkspaceInvitation({
        companyCode: marker,
        companyName: 'Export Fixture Traders',
        displayName: 'Fixture Owner',
        email: `${marker}@example.com`,
        password: 'Correct horse battery staple 2026!',
      }),
    });
    expect(registration.statusCode, registration.body).toBe(201);
    companyId = registration.json<{ companies: { id: string }[] }>()
      .companies[0]!.id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await migrator?.end();
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });

  const fresh = async () => {
    const directory = await mkdtemp(join(tmpdir(), 'zampayroll-export-'));
    directories.push(directory);
    return directory;
  };

  it('writes every tenant table with checksums, without credentials, and audits it', async () => {
    const directory = await fresh();
    const result = await exportCompany(migrator, {
      companyCode: marker,
      outDirectory: directory,
      reference: 'CASE-2027-0001',
    });
    expect(result.identifiersOpened).toBe(false);
    expect(result.tables['company_memberships']).toBe(1);
    expect(result.tables['members']).toBe(1);
    const manifest = JSON.parse(
      await readFile(join(directory, 'manifest.json'), 'utf8'),
    ) as {
      company: { code: string };
      files: Record<string, { sha256: string }>;
    };
    expect(manifest.company.code).toBe(marker);
    const members = await readFile(join(directory, 'members.jsonl'), 'utf8');
    expect(members).toContain(`${marker}@example.com`);
    // Nothing that could sign anyone in leaves ZamPayroll.
    const everything = (
      await Promise.all(
        Object.keys(manifest.files).map((file) =>
          readFile(join(directory, file), 'utf8'),
        ),
      )
    ).join('\n');
    expect(everything).not.toMatch(
      /"[a-z_]*(token|digest|password|secret)[a-z_]*":/,
    );
    expect(everything).not.toContain('$argon2');
    const audit = await migrator.query<{ metadata: { reference: string } }>(
      `SELECT metadata FROM app.audit_events
       WHERE company_id = $1 AND event_type = 'company.data-exported'`,
      [companyId],
    );
    expect(audit.rows[0]?.metadata.reference).toBe('CASE-2027-0001');
  });

  it('refuses a non-empty folder, an unknown company and a missing reference', async () => {
    const used = await fresh();
    await exportCompany(migrator, {
      companyCode: marker,
      outDirectory: used,
      reference: 'CASE-2027-0002',
    });
    await expect(
      exportCompany(migrator, {
        companyCode: marker,
        outDirectory: used,
        reference: 'CASE-2027-0003',
      }),
    ).rejects.toThrow('must be empty');
    await expect(
      exportCompany(migrator, {
        companyCode: `${marker}-missing`,
        outDirectory: await fresh(),
        reference: 'CASE-2027-0004',
      }),
    ).rejects.toThrow('No company');
    await expect(
      exportCompany(migrator, {
        companyCode: marker,
        outDirectory: await fresh(),
        reference: '',
      }),
    ).rejects.toThrow('case reference');
  });
});
