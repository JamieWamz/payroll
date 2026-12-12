import { createHmac } from 'node:crypto';

import type { DataKeyring } from './data-encryption.js';

/**
 * Field-level encryption of employee identifiers at rest (ADR 0029): NRC,
 * TPIN and bank account numbers. Values are stored as
 * `enc:v1:<keyring ciphertext>` (AES-256-GCM, bound to the field name), and
 * NRC and TPIN also get a keyed blind index (HMAC-SHA256) so imports can find
 * an existing employee by them without decrypting every record.
 *
 * Plain values written before this change still read correctly; finalized
 * payroll snapshots are never rewritten.
 */
export const sealedFields = ['nrc', 'tpin', 'accountNumber'] as const;
export type SealedField = (typeof sealedFields)[number];
export const indexedFields = ['nrc', 'tpin'] as const;
export type IndexedField = (typeof indexedFields)[number];

const prefix = 'enc:v1:';
const purpose = (field: SealedField) => `employee-detail:${field}`;

export const isSealed = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith(prefix);

export function sealValue(
  keyring: DataKeyring,
  field: SealedField,
  value: string,
): string {
  if (value === '' || isSealed(value)) return value;
  return prefix + keyring.encrypt(value, purpose(field));
}

export function openValue(
  keyring: DataKeyring,
  field: SealedField,
  value: unknown,
): string {
  if (typeof value !== 'string') return '';
  return isSealed(value)
    ? keyring.decrypt(value.slice(prefix.length), purpose(field))
    : value;
}

/** Normalizes an identifier the same way for storing and for searching. */
const normalize = (value: string) => value.replace(/[\s/-]/g, '').toUpperCase();

/**
 * Blind indexes of `value` under every configured key, current key first, so
 * a lookup still matches records indexed before a key rotation.
 */
export function blindIndexes(
  keys: readonly Buffer[],
  field: IndexedField,
  value: string,
): string[] {
  if (!value) return [];
  return keys.map((key) =>
    createHmac('sha256', key)
      .update(`${field}:${normalize(value)}`)
      .digest('base64url'),
  );
}

/** Details as stored: identifiers sealed, NRC and TPIN indexed. */
export function sealDetails<T extends Record<string, unknown>>(
  keyring: DataKeyring,
  details: T,
  /**
   * The details as stored before this write. An unchanged value keeps its
   * ciphertext, so saving the same details does not change a payroll
   * snapshot's fingerprint (review fix, ADR 0029).
   */
  previous?: Record<string, unknown>,
): Record<string, unknown> {
  const stored: Record<string, unknown> = { ...details };
  for (const field of sealedFields) {
    const value = stored[field];
    if (typeof value !== 'string') continue;
    const before = previous?.[field];
    let unchanged = false;
    if (isSealed(before)) {
      try {
        unchanged = openValue(keyring, field, before) === value;
      } catch {
        unchanged = false;
      }
    }
    stored[field] = unchanged ? before : sealValue(keyring, field, value);
  }
  for (const field of indexedFields) {
    const plain = openValue(keyring, field, details[field]);
    const index = blindIndexes(keyring.indexKeys.slice(0, 1), field, plain)[0];
    if (index) stored[`${field}Index`] = index;
    else delete stored[`${field}Index`];
  }
  return stored;
}

/** Details as the application uses them: identifiers in plain, no indexes. */
export function openDetails(
  keyring: DataKeyring,
  stored: unknown,
): Record<string, unknown> {
  if (!stored || typeof stored !== 'object') return {};
  const details: Record<string, unknown> = {
    ...(stored as Record<string, unknown>),
  };
  for (const field of sealedFields)
    if (field in details)
      details[field] = openValue(keyring, field, details[field]);
  for (const field of indexedFields) delete details[`${field}Index`];
  return details;
}

/** A payroll input snapshot with its identifiers opened for a document. */
export function openSnapshotIdentity<
  T extends { identity: { details: object } },
>(keyring: DataKeyring, input: T): T {
  return {
    ...input,
    identity: {
      ...input.identity,
      details: openDetails(keyring, input.identity.details),
    },
  };
}
