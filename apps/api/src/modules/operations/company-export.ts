// A whole company's data for the customer (Data Protection Act access and
// portability, account closure; audit finding R1). Run by an operator with
// the operator connection: it reads every tenant table for one company in a
// single read-only snapshot and writes JSON Lines files, document files and
// a manifest with SHA-256 checksums. It changes nothing except appending one
// audit event after the export is complete.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool, PoolClient } from 'pg';

import type { DataKeyring } from '../../shared/security/data-encryption.js';
import {
  indexedFields,
  openDetails,
  openSnapshotIdentity,
} from '../../shared/security/sensitive-fields.js';

/**
 * Columns never exported: credentials and their digests. Session, password,
 * TOTP, recovery-code and one-time-token material stays inside ZamPayroll.
 */
const withheldColumn =
  /(^|_)(token|digest|password|secret|ciphertext|verifier|hash)(_|$)/;

export interface CompanyExportResult {
  directory: string;
  tables: Record<string, number>;
  files: number;
  identifiersOpened: boolean;
}

const safeName = (value: string) =>
  value.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'file';

function withoutIndexes(details: unknown): unknown {
  if (!details || typeof details !== 'object') return details;
  const copy = { ...(details as Record<string, unknown>) };
  for (const field of indexedFields) delete copy[`${field}Index`];
  return copy;
}

async function tenantTables(client: PoolClient): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `SELECT table_name AS name FROM information_schema.columns
     WHERE table_schema = 'app' AND column_name = 'company_id'
       AND table_name IN (SELECT table_name FROM information_schema.tables
                          WHERE table_schema = 'app' AND table_type = 'BASE TABLE')
     ORDER BY table_name`,
  );
  return rows.map((row) => row.name);
}

export async function exportCompany(
  pool: Pool,
  options: {
    companyCode: string;
    outDirectory: string;
    reference: string;
    /** Given: NRC, TPIN and bank numbers are opened (needs the real key). */
    keyring?: DataKeyring;
  },
): Promise<CompanyExportResult> {
  if (!/^[A-Za-z0-9-]{3,64}$/.test(options.reference))
    throw new Error(
      'Give a case reference (--reference), such as CASE-2027-0004.',
    );
  await mkdir(options.outDirectory, { recursive: true, mode: 0o700 });
  if ((await readdir(options.outDirectory)).length > 0)
    throw new Error('The output directory must be empty.');

  const manifest: {
    company: Record<string, unknown>;
    exportedAt: string;
    identifiersOpened: boolean;
    note: string;
    files: Record<string, { sha256: string; rows?: number }>;
  } = {
    company: {},
    exportedAt: new Date().toISOString(),
    identifiersOpened: Boolean(options.keyring),
    note: `${
      options.keyring
        ? 'Employees’ NRC, TPIN and bank account numbers are in plain text: handle this export as highly confidential.'
        : 'Employees’ NRC, TPIN and bank account numbers are sealed (encrypted); ask for an export with identifiers opened if the customer needs them.'
    } What the company typed into its bank file templates, such as its own account number, is included as entered.`,
    files: {},
  };
  const tables: Record<string, number> = {};
  let files = 0;
  const write = async (relative: string, content: string | Buffer) => {
    const path = join(options.outDirectory, relative);
    await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
    await writeFile(path, content, { mode: 0o600 });
    manifest.files[relative] = {
      sha256: createHash('sha256').update(content).digest('hex'),
    };
  };

  const client = await pool.connect();
  let companyId: string;
  try {
    // One consistent snapshot of the whole company.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const company = (
      await client.query<{ id: string; code: string; name: string }>(
        'SELECT id, code, name, status, created_at FROM app.companies WHERE code = lower(btrim($1))',
        [options.companyCode],
      )
    ).rows[0];
    if (!company)
      throw new Error(`No company with code ${options.companyCode}.`);
    companyId = company.id;
    manifest.company = company;

    for (const table of await tenantTables(client)) {
      const { rows } = await client.query<Record<string, unknown>>(
        `SELECT * FROM app.${table} WHERE company_id = $1`,
        [company.id],
      );
      const lines: string[] = [];
      for (const row of rows) {
        const out: Record<string, unknown> = {};
        for (const [column, value] of Object.entries(row)) {
          if (withheldColumn.test(column)) continue;
          if (Buffer.isBuffer(value)) {
            const name =
              typeof row['file_name'] === 'string'
                ? `${String(row['id'])}-${safeName(row['file_name'])}`
                : `${String(row['id'])}-${column}.bin`;
            const relative = join('files', table, name);
            await write(relative, value);
            files += 1;
            out[column] = { file: relative };
            continue;
          }
          out[column] = value;
        }
        if (table === 'employee_payroll_details' && 'details' in out)
          out['details'] = options.keyring
            ? openDetails(options.keyring, out['details'])
            : withoutIndexes(out['details']);
        if (
          table === 'payroll_run_employees' &&
          options.keyring &&
          out['input_snapshot'] &&
          typeof out['input_snapshot'] === 'object' &&
          'identity' in (out['input_snapshot'] as object)
        )
          out['input_snapshot'] = openSnapshotIdentity(
            options.keyring,
            out['input_snapshot'] as { identity: { details: object } },
          );
        lines.push(JSON.stringify(out));
      }
      tables[table] = rows.length;
      await write(join('tables', `${table}.jsonl`), lines.join('\n'));
      manifest.files[join('tables', `${table}.jsonl`)]!.rows = rows.length;
    }

    // People with access: names and sign-in emails, never credentials.
    const members = await client.query(
      `SELECT membership.id, membership.status, membership.employee_id,
              account.display_name, account.email
       FROM app.company_memberships AS membership
       JOIN app.user_accounts AS account ON account.id = membership.user_account_id
       WHERE membership.company_id = $1
       ORDER BY account.email`,
      [company.id],
    );
    tables['members'] = members.rowCount ?? 0;
    await write(
      'members.jsonl',
      members.rows.map((row) => JSON.stringify(row)).join('\n'),
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  await writeFile(
    join(options.outDirectory, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
    { mode: 0o600 },
  );
  // Recorded after the export is complete; no personal data in metadata.
  await pool.query(
    `INSERT INTO app.audit_events
       (id, company_id, actor_user_account_id, event_type, outcome, request_id, metadata)
     VALUES ($1, $2, NULL, 'company.data-exported', 'succeeded', 'operator', $3::jsonb)`,
    [
      randomUUID(),
      companyId,
      JSON.stringify({
        reference: options.reference,
        identifiersOpened: Boolean(options.keyring),
        tables: Object.keys(tables).length,
        files,
      }),
    ],
  );
  return {
    directory: options.outDirectory,
    tables,
    files,
    identifiersOpened: Boolean(options.keyring),
  };
}
