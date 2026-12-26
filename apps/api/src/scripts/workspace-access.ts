import { open, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Pool } from 'pg';
import { createDataKeyring } from '../shared/security/data-encryption.js';
import {
  isSealed,
  openDetails,
  sealDetails,
  sealedFields,
} from '../shared/security/sensitive-fields.js';
import {
  issueWorkspaceInvitation,
  revokeWorkspaceInvitation,
} from '../modules/identity-access/application/workspace-invitations.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    email: { type: 'string' },
    'company-code': { type: 'string' },
    'company-name': { type: 'string' },
    operator: { type: 'string' },
    out: { type: 'string' },
    id: { type: 'string' },
    reference: { type: 'string' },
    confirm: { type: 'string' },
  },
});
const required = (name: keyof typeof values) => {
  const value = values[name];
  if (!value) throw new Error(`Missing --${name}`);
  return value;
};
async function main() {
  if (!process.env.DATABASE_MIGRATION_URL)
    throw new Error(
      'DATABASE_MIGRATION_URL is required. Use the deployment operator connection.',
    );
  const pool = new Pool({
    connectionString: process.env.DATABASE_MIGRATION_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  try {
    if (positionals.length !== 1)
      throw new Error(
        'Use create, list, revoke, reset-two-step or reseal-identifiers. See docs/invite-only-access.md and docs/operations-runbook.md.',
      );
    if (positionals[0] === 'create') {
      const origin = process.env.WEB_ORIGIN;
      if (
        !origin ||
        !['http:', 'https:'].includes(new URL(origin).protocol) ||
        new URL(origin).origin !== origin ||
        (process.env.NODE_ENV === 'production' &&
          !origin.startsWith('https://'))
      )
        throw new Error(
          'Set WEB_ORIGIN to the exact application origin (HTTPS in production).',
        );
      const input = {
        email: required('email'),
        companyCode: required('company-code'),
        companyName: required('company-name'),
        operator: required('operator'),
      };
      const path = resolve(required('out'));
      // Reserve a private new file before issuing a token; never overwrite a link.
      const file = await open(path, 'wx', 0o600);
      let invitation;
      try {
        invitation = await issueWorkspaceInvitation(pool, input);
        await file.writeFile(
          `${origin}/#workspace-invite=${invitation.token}\n`,
        );
        await file.sync();
      } catch (error) {
        if (invitation)
          await revokeWorkspaceInvitation(pool, invitation.id, input.operator);
        await unlink(path);
        throw error;
      } finally {
        await file.close();
      }
      console.info(
        `Invitation ${invitation.id} expires ${invitation.expiresAt.toISOString()}. Private link saved to ${path}.`,
      );
    } else if (positionals[0] === 'revoke') {
      await revokeWorkspaceInvitation(
        pool,
        required('id'),
        required('operator'),
      );
      console.info('Invitation revoked.');
    } else if (positionals[0] === 'list') {
      const result =
        await pool.query(`SELECT id,email,company_code,company_name,
        CASE WHEN status='pending' AND expires_at<=statement_timestamp() THEN 'expired' ELSE status END AS status,
        expires_at,issued_by FROM app.workspace_invitations ORDER BY created_at DESC LIMIT 100`);
      console.table(result.rows);
    } else if (positionals[0] === 'reset-two-step') {
      // ADR 0030: only after the identity check in docs/operations-runbook.md section 8.
      if (values.confirm !== 'identity-checked')
        throw new Error(
          'Add --confirm identity-checked once the identity check in docs/operations-runbook.md section 8 is complete and recorded.',
        );
      const result = (
        await pool.query<{
          result: { ok: boolean; sessionsRevoked?: number; companies?: number };
        }>('SELECT app.operator_reset_two_step($1, $2) AS result', [
          required('email'),
          required('reference'),
        ])
      ).rows[0]!.result;
      if (!result.ok) throw new Error('No account uses that email address.');
      console.info(
        `Two-step sign-in reset. Sessions revoked: ${result.sessionsRevoked}. Companies notified in their audit log: ${result.companies}. The person was emailed.`,
      );
    } else if (positionals[0] === 'reseal-identifiers') {
      // ADR 0029: seal NRC, TPIN and account numbers saved before sealing
      // existed. Needs the environment's real key; never a temporary one.
      const key = process.env.DATA_ENCRYPTION_KEY;
      if (!key)
        throw new Error(
          'Set DATA_ENCRYPTION_KEY to the environment key first; a temporary key would make the identifiers unreadable.',
        );
      const previous = (process.env.DATA_ENCRYPTION_PREVIOUS_KEYS ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
      const keyring = createDataKeyring(key, previous);
      const client = await pool.connect();
      let sealed = 0;
      try {
        await client.query('BEGIN');
        const rows = (
          await client.query<{
            company_id: string;
            employee_id: string;
            details: Record<string, unknown>;
          }>(
            'SELECT company_id, employee_id, details FROM app.employee_payroll_details FOR UPDATE',
          )
        ).rows;
        for (const row of rows) {
          const plain = sealedFields.some(
            (f) =>
              typeof row.details[f] === 'string' &&
              row.details[f] !== '' &&
              !isSealed(row.details[f]),
          );
          if (!plain) continue;
          const next = sealDetails(
            keyring,
            openDetails(keyring, row.details),
            row.details,
          );
          await client.query(
            'UPDATE app.employee_payroll_details SET details = $3::jsonb, version = version + 1 WHERE company_id = $1 AND employee_id = $2',
            [row.company_id, row.employee_id, JSON.stringify(next)],
          );
          sealed += 1;
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      console.info(
        `Sealed identifiers for ${sealed} employee record(s). Recalculate any payroll that is calculated but not approved.`,
      );
    } else
      throw new Error(
        'Use create, list, revoke, reset-two-step or reseal-identifiers. See docs/invite-only-access.md and docs/operations-runbook.md.',
      );
  } finally {
    await pool.end();
  }
}
void main().catch((error: unknown) => {
  // Database errors can embed customer data; never print SQL details or credentials.
  console.error(
    error instanceof Error && !('code' in error)
      ? error.message
      : 'Workspace access command failed. Check operator access, company code and pending invitations.',
  );
  process.exitCode = 1;
});
