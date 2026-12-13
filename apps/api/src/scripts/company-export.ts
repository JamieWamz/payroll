// Operator command: export one company's data (docs/operations-runbook.md,
// "Company data export and closure"). Read-only apart from one audit event.
//
//   npm run company:export --workspace @zampayroll/api -- \
//     --company-code acme --out /secure/exports/acme-2027-01-15 \
//     --reference CASE-2027-0004 [--open-identifiers]
import { parseArgs } from 'node:util';
import { Pool } from 'pg';

import { exportCompany } from '../modules/operations/company-export.js';
import { createDataKeyring } from '../shared/security/data-encryption.js';

const { values } = parseArgs({
  options: {
    'company-code': { type: 'string' },
    out: { type: 'string' },
    reference: { type: 'string' },
    'open-identifiers': { type: 'boolean', default: false },
  },
});

async function main() {
  if (!process.env.DATABASE_MIGRATION_URL)
    throw new Error(
      'DATABASE_MIGRATION_URL is required. Use the deployment operator connection.',
    );
  if (!values['company-code'] || !values.out || !values.reference)
    throw new Error('Use --company-code, --out and --reference.');
  let keyring;
  if (values['open-identifiers']) {
    // Opening needs the environment's real key, never a temporary one.
    if (!process.env.DATA_ENCRYPTION_KEY)
      throw new Error('--open-identifiers needs DATA_ENCRYPTION_KEY.');
    keyring = createDataKeyring(
      process.env.DATA_ENCRYPTION_KEY,
      (process.env.DATA_ENCRYPTION_PREVIOUS_KEYS ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean),
    );
  }
  const pool = new Pool({
    connectionString: process.env.DATABASE_MIGRATION_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
    statement_timeout: 120000,
  });
  try {
    const result = await exportCompany(pool, {
      companyCode: values['company-code'],
      outDirectory: values.out,
      reference: values.reference,
      ...(keyring ? { keyring } : {}),
    });
    const rows = Object.values(result.tables).reduce((a, b) => a + b, 0);
    console.info(
      `Exported ${rows} rows from ${Object.keys(result.tables).length} tables and ${result.files} files. Identifiers ${result.identifiersOpened ? 'OPENED: treat as highly confidential' : 'left sealed'}. Encrypt the folder before it leaves this machine.`,
    );
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error && !('code' in error)
      ? error.message
      : 'Company export failed. Check operator access and the company code.',
  );
  process.exitCode = 1;
});
