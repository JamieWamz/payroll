import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  createDataKeyring,
  parseDataKey,
} from '../src/shared/security/data-encryption.js';

const key = (id: string) => `${id}:${randomBytes(32).toString('base64')}`;

describe('data encryption', () => {
  it('round-trips a value bound to its purpose', () => {
    const keyring = createDataKeyring(key('k1'));
    const ciphertext = keyring.encrypt('one-time-token', 'purpose-a');
    expect(ciphertext.startsWith('k1.')).toBe(true);
    expect(ciphertext).not.toContain('one-time-token');
    expect(keyring.decrypt(ciphertext, 'purpose-a')).toBe('one-time-token');
    expect(keyring.encrypt('one-time-token', 'purpose-a')).not.toBe(ciphertext);
  });

  it('refuses tampering, another purpose or an unknown key', () => {
    const keyring = createDataKeyring(key('k1'));
    const ciphertext = keyring.encrypt('secret', 'purpose-a');
    const parts = ciphertext.split('.');
    const body = Buffer.from(parts[3]!, 'base64url');
    body[0] = body[0]! ^ 1;
    const tampered = [...parts.slice(0, 3), body.toString('base64url')].join(
      '.',
    );
    expect(() => keyring.decrypt(tampered, 'purpose-a')).toThrow(
      'Encrypted value cannot be read',
    );
    expect(() => keyring.decrypt(ciphertext, 'purpose-b')).toThrow();
    expect(() =>
      createDataKeyring(key('k2')).decrypt(ciphertext, 'purpose-a'),
    ).toThrow();
    expect(() => keyring.decrypt('k1.not.enough', 'purpose-a')).toThrow();
  });

  it('still reads values written with a previous key', () => {
    const old = key('k1');
    const written = createDataKeyring(old).encrypt('kept', 'purpose');
    const rotated = createDataKeyring(key('k2'), [old]);
    expect(rotated.currentKeyId).toBe('k2');
    expect(rotated.decrypt(written, 'purpose')).toBe('kept');
  });

  it('rejects malformed keys without echoing them', () => {
    expect(() => parseDataKey('k1:short')).toThrow(
      'DATA_ENCRYPTION_KEY must be',
    );
    try {
      parseDataKey('k1:short');
    } catch (error) {
      expect((error as Error).message).not.toContain('short');
    }
  });
});
