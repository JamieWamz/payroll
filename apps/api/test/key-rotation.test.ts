import { describe, expect, it } from 'vitest';

import { loadEnvironment } from '../src/config/environment.js';
import { createDataKeyring } from '../src/shared/security/data-encryption.js';

const base = {
  DATABASE_URL: 'postgresql://app:test@localhost:5432/zampayroll',
};
const k1 = `k1:${Buffer.alloc(32, 1).toString('base64')}`;
const k2 = `k2:${Buffer.alloc(32, 2).toString('base64')}`;
const k0 = `k0:${Buffer.alloc(32, 3).toString('base64')}`;

const keyringFor = (variables: Record<string, string>) => {
  const environment = loadEnvironment({ ...base, ...variables });
  return createDataKeyring(
    environment.DATA_ENCRYPTION_KEY,
    environment.DATA_ENCRYPTION_PREVIOUS_KEYS,
  );
};

describe('DATA_ENCRYPTION_KEY rotation (docs/operations-runbook.md)', () => {
  it('decrypts values from retired keys and encrypts only with the new one', () => {
    const before = keyringFor({ DATA_ENCRYPTION_KEY: k1 });
    const old = before.encrypt('fixture-totp-secret', 'mfa');

    const after = keyringFor({
      DATA_ENCRYPTION_KEY: k2,
      DATA_ENCRYPTION_PREVIOUS_KEYS: ` ${k0}, ${k1} `,
    });
    expect(after.decrypt(old, 'mfa')).toBe('fixture-totp-secret');
    expect(after.currentKeyId).toBe('k2');
    expect(after.encrypt('x', 'mfa').startsWith('k2.')).toBe(true);
  });

  it('cannot read old values once the retired key is removed', () => {
    const old = keyringFor({ DATA_ENCRYPTION_KEY: k1 }).encrypt('s', 'mfa');
    expect(() =>
      keyringFor({ DATA_ENCRYPTION_KEY: k2 }).decrypt(old, 'mfa'),
    ).toThrow('Encrypted value cannot be read');
  });

  it('refuses a key id that is configured twice', () => {
    const k1Other = `k1:${Buffer.alloc(32, 9).toString('base64')}`;
    for (const previous of [k1Other, `${k0},${k0}`])
      expect(() =>
        keyringFor({
          DATA_ENCRYPTION_KEY: k1,
          DATA_ENCRYPTION_PREVIOUS_KEYS: previous,
        }),
      ).toThrow(/configured more than once/);
    expect(() =>
      keyringFor({
        DATA_ENCRYPTION_KEY: k1,
        DATA_ENCRYPTION_PREVIOUS_KEYS: k1,
      }),
    ).toThrow(/configured more than once/);
  });

  it('treats blank as none and rejects malformed entries', () => {
    expect(
      loadEnvironment({ ...base, DATA_ENCRYPTION_PREVIOUS_KEYS: '' })
        .DATA_ENCRYPTION_PREVIOUS_KEYS,
    ).toBeUndefined();
    expect(() =>
      loadEnvironment({
        ...base,
        DATA_ENCRYPTION_PREVIOUS_KEYS: `${k1},k9:short`,
      }),
    ).toThrow(/DATA_ENCRYPTION_PREVIOUS_KEYS/);
  });
});
