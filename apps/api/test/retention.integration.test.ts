import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadEnvironment } from '../src/config/environment.js';
import { createPostgresDatabase } from '../src/infrastructure/database.js';
import {
  applyRetention,
  previewRetention,
} from '../src/modules/operations/retention.js';
import { unusedDatabaseUrl } from './helpers/unused-database.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

// ADR 0031. Rows are created old on purpose; fictional addresses.
describe.runIf(url && migrationUrl)('retention', () => {
  let migrator: Pool;
  let runtime: Pool;
  const marker = `keep-${randomUUID().slice(0, 8)}`;
  const ids = {
    oldSent: randomUUID(),
    midSent: randomUUID(),
    pending: randomUUID(),
    recent: randomUUID(),
  };
  const environment = loadEnvironment({
    DATABASE_URL: url ?? unusedDatabaseUrl,
    NODE_ENV: 'test',
  });
  const database = createPostgresDatabase(environment);

  beforeAll(async () => {
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    runtime = new Pool({ connectionString: url, max: 1 });
    const rows: [string, string, string, string, string | null][] = [
      [ids.oldSent, 'sent', '100 days', `${marker}-a@example.com`, '100 days'],
      [ids.midSent, 'sent', '40 days', `${marker}-b@example.com`, '40 days'],
      [ids.pending, 'pending', '100 days', `${marker}-c@example.com`, null],
      [ids.recent, 'sent', '1 day', `${marker}-d@example.com`, '1 day'],
    ];
    for (const [id, status, age, address, sentAge] of rows)
      await migrator.query(
        `INSERT INTO app.email_outbox (id, to_address, template, params, status, sent_at, created_at, updated_at, next_attempt_at)
         VALUES ($1, $3, 'password-changed', '{"companyName":"Fixture"}', $2,
           CASE WHEN $5::text IS NULL THEN NULL ELSE statement_timestamp() - $5::interval END,
           statement_timestamp() - $4::interval, statement_timestamp() - $4::interval,
           statement_timestamp() + interval '1 day')`,
        [id, status, address, age, sentAge],
      );
  });

  afterAll(async () => {
    await migrator?.query(
      'DELETE FROM app.email_outbox WHERE id = ANY($1::uuid[])',
      [Object.values(ids)],
    );
    await runtime?.end();
    await migrator?.end();
    await database.close();
  });

  it('previews what it would remove and changes nothing (the default dry run)', async () => {
    const preview = await previewRetention(database);
    expect(preview.outboxDeleted).toBeGreaterThanOrEqual(1);
    expect(preview.outboxCleared).toBeGreaterThanOrEqual(1);
    const rows = await migrator.query<{ to_address: string }>(
      'SELECT to_address FROM app.email_outbox WHERE id = ANY($1::uuid[]) ORDER BY to_address',
      [Object.values(ids)],
    );
    expect(rows.rows.map((row) => row.to_address)).toEqual(
      ['a', 'b', 'c', 'd'].map((letter) => `${marker}-${letter}@example.com`),
    );
  });

  it('clears and deletes old sent email but keeps pending and recent mail', async () => {
    const preview = await previewRetention(database);
    const counts = await applyRetention(database);
    // The preview names exactly what applying changes.
    expect(counts).toEqual(preview);
    const rows = (
      await migrator.query<{ id: string; to_address: string; params: object }>(
        'SELECT id, to_address, params FROM app.email_outbox WHERE id = ANY($1::uuid[])',
        [Object.values(ids)],
      )
    ).rows;
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.has(ids.oldSent)).toBe(false);
    expect(byId.get(ids.midSent)).toMatchObject({
      to_address: 'cleared@invalid',
      params: {},
    });
    expect(byId.get(ids.pending)!.to_address).toBe(`${marker}-c@example.com`);
    expect(byId.get(ids.recent)!.to_address).toBe(`${marker}-d@example.com`);
  });

  it('is the only delete path the application role has for these tables', async () => {
    await expect(
      runtime.query('DELETE FROM app.email_outbox'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('DELETE FROM app.notifications'),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
