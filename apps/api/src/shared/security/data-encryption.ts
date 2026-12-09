import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto';

/**
 * AES-256-GCM encryption for small secrets at rest (ADR 0016): TOTP secrets
 * and the one-time tokens an outbox email carries until it is sent.
 *
 * Ciphertext format: `<keyId>.<iv>.<tag>.<ciphertext>` (base64url parts).
 * The key id lets a new key be introduced while old values still decrypt.
 * Values are bound to a purpose string (additional authenticated data), so a
 * ciphertext for one purpose can't be replayed as another.
 */
export interface DataKeyring {
  readonly currentKeyId: string;
  /**
   * HMAC keys for blind indexes (ADR 0029), one per configured key, current
   * first. Derived with HKDF, so an index never reveals an encryption key.
   */
  readonly indexKeys: readonly Buffer[];
  encrypt(plaintext: string, purpose: string): string;
  decrypt(ciphertext: string, purpose: string): string;
}

const keyPattern = /^([a-z0-9-]{1,16}):([A-Za-z0-9+/]{43}=)$/;

export function parseDataKey(value: string): { id: string; key: Buffer } {
  const match = keyPattern.exec(value);
  const key = match ? Buffer.from(match[2]!, 'base64') : undefined;
  if (!match || key?.length !== 32) {
    throw new Error(
      'DATA_ENCRYPTION_KEY must be "<key-id>:<32 bytes as base64>"',
    );
  }
  return { id: match[1]!, key };
}

export function createDataKeyring(
  current: string | undefined,
  previous: readonly string[] = [],
): DataKeyring {
  // Without a configured key (development and tests only; the environment
  // check requires one for staging and production) use a per-process key.
  const primary = current
    ? parseDataKey(current)
    : { id: 'ephemeral', key: randomBytes(32) };
  const keys = new Map<string, Buffer>([[primary.id, primary.key]]);
  for (const value of previous) {
    const parsed = parseDataKey(value);
    // A repeated id would make old ciphertexts ambiguous: refuse to start.
    if (keys.has(parsed.id))
      throw new Error(
        `Data encryption key id "${parsed.id}" is configured more than once`,
      );
    keys.set(parsed.id, parsed.key);
  }

  const indexKeys = Object.freeze(
    [...keys.values()].map((key) =>
      Buffer.from(
        hkdfSync(
          'sha256',
          key,
          Buffer.alloc(0),
          'zampayroll blind index v1',
          32,
        ),
      ),
    ),
  );

  return Object.freeze({
    currentKeyId: primary.id,
    indexKeys,
    encrypt(plaintext: string, purpose: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', primary.key, iv);
      cipher.setAAD(Buffer.from(purpose, 'utf8'));
      const body = Buffer.concat([
        cipher.update(plaintext, 'utf8'),
        cipher.final(),
      ]);
      return [
        primary.id,
        iv.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
        body.toString('base64url'),
      ].join('.');
    },
    decrypt(ciphertext: string, purpose: string): string {
      const [keyId, iv, tag, body, extra] = ciphertext.split('.');
      const key = keyId === undefined ? undefined : keys.get(keyId);
      if (!key || !iv || !tag || body === undefined || extra !== undefined) {
        throw new Error('Encrypted value cannot be read');
      }
      const authTag = Buffer.from(tag, 'base64url');
      if (authTag.length !== 16) {
        throw new Error('Encrypted value cannot be read');
      }
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(iv, 'base64url'),
      );
      decipher.setAAD(Buffer.from(purpose, 'utf8'));
      decipher.setAuthTag(authTag);
      try {
        return Buffer.concat([
          decipher.update(Buffer.from(body, 'base64url')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        throw new Error('Encrypted value cannot be read');
      }
    },
  });
}
