import type { PoolClient } from 'pg';

import { permissions } from '../../src/modules/identity-access/domain/rbac.js';

/**
 * Sets the transaction-local tenant and full company permissions, the way a
 * trusted system path would. RLS denies everything when permissions are
 * missing (ADR 0017), so direct runtime-role tests need both.
 */
export async function setTrustedTenant(
  client: Pick<PoolClient, 'query'>,
  companyId: string,
  /** Narrow the permissions to test a gap; defaults to all of them. */
  granted: readonly string[] = permissions,
): Promise<void> {
  await client.query(
    `SELECT pg_catalog.set_config('app.current_company_id', $1, true),
            pg_catalog.set_config('app.current_permissions', $2, true)`,
    [companyId, granted.join(',')],
  );
}
