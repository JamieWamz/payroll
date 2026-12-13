import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  definitionSchema,
  libraryTextIssues,
  type BankFormatDefinition,
} from '../payment-files/definition.js';
import { validateStructure } from '../payment-files/payment-file.js';

/**
 * Controlled approval for the global Bank Format Library (ADR 0036). Only
 * an operator, over the deployment operator connection, runs these. A
 * company's submission never becomes global by itself: approval validates
 * the structure again and copies it into a new library version.
 */

const formatKey = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const operatorName = (name: string) => {
  const value = name.trim();
  if (value.length < 2 || value.length > 120)
    throw new Error(
      '--operator must name the person approving (2-120 characters).',
    );
  return value;
};

async function inTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Errors a library format must not have, using placeholder company values. */
export function libraryStructureErrors(
  definition: BankFormatDefinition,
): string[] {
  const placeholders = Object.fromEntries(
    definition.columns.flatMap((column) =>
      column.source.kind === 'company' ? [[column.source.key, 'TEST']] : [],
    ),
  );
  return validateStructure(definition, placeholders)
    .filter((issue) => issue.severity === 'error')
    .map((issue) => issue.message);
}

export async function listPendingSubmissions(pool: Pool) {
  return (
    await pool.query<{
      id: string;
      bankName: string;
      productName: string;
      createdAt: Date;
      columns: number;
    }>(
      `SELECT id, bank_name AS "bankName", product_name AS "productName",
              created_at AS "createdAt", jsonb_array_length(definition->'columns') AS columns
         FROM app.bank_format_submissions WHERE review_status = 'pending'
        ORDER BY created_at`,
    )
  ).rows;
}

export async function showSubmission(pool: Pool, id: string) {
  const row = (
    await pool.query<{
      definition: unknown;
      bankName: string;
      productName: string;
    }>(
      `SELECT definition, bank_name AS "bankName", product_name AS "productName"
         FROM app.bank_format_submissions WHERE id = $1`,
      [id],
    )
  ).rows[0];
  if (!row) throw new Error('Submission not found');
  return row;
}

export async function approveSubmission(
  pool: Pool,
  input: { submissionId: string; formatKey: string; operator: string },
) {
  if (!formatKey.test(input.formatKey) || input.formatKey.length > 64)
    throw new Error(
      '--key must be lowercase words joined by hyphens, for example examplebank-bulk-salary-csv',
    );
  const operator = operatorName(input.operator);
  return inTransaction(pool, async (client) => {
    const submission = (
      await client.query<{
        bankName: string;
        productName: string;
        definition: unknown;
        reviewStatus: string;
      }>(
        `SELECT bank_name AS "bankName", product_name AS "productName", definition,
                review_status AS "reviewStatus"
           FROM app.bank_format_submissions WHERE id = $1 FOR UPDATE`,
        [input.submissionId],
      )
    ).rows[0];
    if (!submission) throw new Error('Submission not found');
    if (submission.reviewStatus !== 'pending')
      throw new Error(`Submission was already ${submission.reviewStatus}`);
    const definition = definitionSchema.parse(submission.definition);
    const errors = [
      ...libraryTextIssues(definition, submission.productName),
      ...libraryStructureErrors(definition),
    ];
    if (errors.length)
      throw new Error(`Structural validation failed: ${errors.join(' ')}`);
    const existing = (
      await client.query<{ bankName: string; next: number }>(
        `SELECT min(bank_name) AS "bankName", coalesce(max(version), 0) + 1 AS next
           FROM app.bank_formats WHERE format_key = $1`,
        [input.formatKey],
      )
    ).rows[0]!;
    if (existing.bankName && existing.bankName !== submission.bankName)
      throw new Error(
        `Format key ${input.formatKey} belongs to ${existing.bankName}`,
      );
    const id = randomUUID();
    await client.query(
      `INSERT INTO app.bank_formats
         (id, format_key, version, bank_name, product_name, origin, status, definition, approved_by)
       VALUES ($1, $2, $3, $4, $5, 'customer_submission', 'structurally_validated', $6::jsonb, $7)`,
      [
        id,
        input.formatKey,
        existing.next,
        submission.bankName,
        submission.productName,
        JSON.stringify(definition),
        operator,
      ],
    );
    await client.query(
      `UPDATE app.bank_format_submissions
          SET review_status = 'approved', reviewed_by = $2, reviewed_at = statement_timestamp(),
              approved_format_id = $3
        WHERE id = $1`,
      [input.submissionId, operator, id],
    );
    return { formatId: id, version: existing.next };
  });
}

export async function rejectSubmission(
  pool: Pool,
  input: { submissionId: string; reason: string; operator: string },
) {
  const operator = operatorName(input.operator);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500)
    throw new Error('--reason must be 5-500 characters');
  const result = await pool.query(
    `UPDATE app.bank_format_submissions
        SET review_status = 'rejected', review_note = $2, reviewed_by = $3,
            reviewed_at = statement_timestamp()
      WHERE id = $1 AND review_status = 'pending'`,
    [input.submissionId, reason, operator],
  );
  if (result.rowCount !== 1)
    throw new Error('No pending submission with that id');
}

/**
 * Bank tested needs evidence that the bank accepted a file in this layout,
 * for example a bank's confirmation reference. A valid CSV is not evidence.
 */
export async function markBankTested(
  pool: Pool,
  input: { formatId: string; evidence: string; operator: string },
) {
  operatorName(input.operator);
  const evidence = input.evidence.trim();
  if (evidence.length < 10 || evidence.length > 1000)
    throw new Error(
      '--evidence must describe the bank acceptance (10-1000 characters)',
    );
  const result = await pool.query(
    `UPDATE app.bank_formats
        SET status = 'bank_tested', bank_tested_at = statement_timestamp(), evidence = $2
      WHERE id = $1 AND status = 'structurally_validated'`,
    [input.formatId, `${evidence} (recorded by ${input.operator.trim()})`],
  );
  if (result.rowCount !== 1)
    throw new Error(
      'Only a structurally validated format can be marked bank tested',
    );
}

/** Hidden from new adoptions; companies already using it keep their copy. */
export async function deprecateFormat(
  pool: Pool,
  input: { formatId: string; operator: string },
) {
  operatorName(input.operator);
  const result = await pool.query(
    `UPDATE app.bank_formats SET status = 'deprecated', deprecated_at = statement_timestamp()
      WHERE id = $1 AND status <> 'deprecated'`,
    [input.formatId],
  );
  if (result.rowCount !== 1) throw new Error('No active format with that id');
}

export async function listFormats(pool: Pool) {
  return (
    await pool.query(
      `SELECT id, format_key AS "formatKey", version, bank_name AS "bankName",
              product_name AS "productName", origin, status
         FROM app.bank_formats ORDER BY bank_name, format_key, version`,
    )
  ).rows;
}
