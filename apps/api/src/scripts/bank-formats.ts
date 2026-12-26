// Operator commands for the global Bank Format Library (ADR 0036). Run with
// the deployment operator connection; see docs/operations-runbook.md section 10.
import { parseArgs } from 'node:util';
import { Pool } from 'pg';

import {
  approveSubmission,
  deprecateFormat,
  listFormats,
  listPendingSubmissions,
  markBankTested,
  rejectSubmission,
  showSubmission,
} from '../modules/banking/application/bank-format-library.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    submission: { type: 'string' },
    format: { type: 'string' },
    key: { type: 'string' },
    reason: { type: 'string' },
    evidence: { type: 'string' },
    operator: { type: 'string' },
  },
});

const required = (name: keyof typeof values) => {
  const value = values[name];
  if (typeof value !== 'string' || !value.trim())
    throw new Error(`Missing --${name}`);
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
    switch (positionals[0]) {
      case 'submissions':
        console.table(await listPendingSubmissions(pool));
        break;
      case 'show':
        // Structure only: submissions never hold company values.
        console.info(
          JSON.stringify(
            await showSubmission(pool, required('submission')),
            null,
            2,
          ),
        );
        break;
      case 'approve': {
        const result = await approveSubmission(pool, {
          submissionId: required('submission'),
          formatKey: required('key'),
          operator: required('operator'),
        });
        console.info(
          `Approved as library format ${result.formatId} (version ${result.version}), structurally validated. It is not bank tested.`,
        );
        break;
      }
      case 'reject':
        await rejectSubmission(pool, {
          submissionId: required('submission'),
          reason: required('reason'),
          operator: required('operator'),
        });
        console.info('Submission rejected. The company sees the reason.');
        break;
      case 'bank-tested':
        await markBankTested(pool, {
          formatId: required('format'),
          evidence: required('evidence'),
          operator: required('operator'),
        });
        console.info('Format marked bank tested.');
        break;
      case 'deprecate':
        await deprecateFormat(pool, {
          formatId: required('format'),
          operator: required('operator'),
        });
        console.info(
          'Format deprecated. Companies already using it keep their pinned copy.',
        );
        break;
      case 'formats':
        console.table(await listFormats(pool));
        break;
      default:
        throw new Error(
          'Use submissions, show, approve, reject, bank-tested, deprecate or formats. See docs/operations-runbook.md section 10.',
        );
    }
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  // Database errors can embed data; print only our own messages and the
  // database's refusal text for library rules.
  const code = (error as { code?: string }).code;
  const message =
    error instanceof Error && (code === undefined || code === '23514')
      ? error.message
      : code === '23505'
        ? 'That format key and version already exist.'
        : 'Bank format command failed. Check operator access and the values given.';
  console.error(message);
  process.exitCode = 1;
});
