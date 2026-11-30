import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadProrationMethod } from '../src/modules/payroll/application/preparation.js';

const url = process.env.TEST_DATABASE_URL;
const migrationUrl = process.env.TEST_DATABASE_MIGRATION_URL;

/**
 * RLS hides the proration policy without company.view. Preparation must
 * then refuse, not quietly fall back to calendar days.
 */
describe.runIf(url && migrationUrl)('proration policy visibility', () => {
  let runtime: Pool;
  let migrator: Pool;
  const companyId = randomUUID();

  beforeAll(async () => {
    runtime = new Pool({ connectionString: url, max: 1 });
    migrator = new Pool({ connectionString: migrationUrl, max: 1 });
    await migrator.query(
      `INSERT INTO app.companies (id, code, name) VALUES ($1, $2, 'Policy Visibility Fixture')`,
      [companyId, `policy-${companyId.slice(0, 8)}`],
    );
  });

  afterAll(async () => {
    await runtime?.end();
    await migrator?.end();
  });

  async function withPermissions<T>(
    permissions: string,
    work: (tx: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT pg_catalog.set_config('app.current_company_id', $1, true),
                pg_catalog.set_config('app.current_permissions', $2, true)`,
        [companyId, permissions],
      );
      return await work(client);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it('reads the default with company.view', async () => {
    await expect(
      withPermissions('company.view,payroll.create', (tx) =>
        loadProrationMethod(tx),
      ),
    ).resolves.toBe('calendar-days');
  });

  it('fails loudly without company.view', async () => {
    await expect(
      withPermissions('payroll.create', (tx) => loadProrationMethod(tx)),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
