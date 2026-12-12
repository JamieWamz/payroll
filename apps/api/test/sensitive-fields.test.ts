import { describe, expect, it } from 'vitest';

import { createDataKeyring } from '../src/shared/security/data-encryption.js';
import {
  blindIndexes,
  isSealed,
  openDetails,
  openSnapshotIdentity,
  sealDetails,
  sealValue,
} from '../src/shared/security/sensitive-fields.js';

// Fictional identifiers and test keys only.
const key = (byte: number) =>
  `${'k' + byte}:${Buffer.alloc(32, byte).toString('base64')}`;

describe('sealed employee identifiers (ADR 0029)', () => {
  const keyring = createDataKeyring(key(1));
  const details = {
    nrc: '123456/78/1',
    tpin: '1000000001',
    accountNumber: '0123456789',
    bankName: 'Fixture Bank',
    napsaNumber: 'NAPSA-1',
  };

  it('seals NRC, TPIN and account number and leaves the rest readable', () => {
    const stored = sealDetails(keyring, details);
    expect(isSealed(stored['nrc'])).toBe(true);
    expect(isSealed(stored['tpin'])).toBe(true);
    expect(isSealed(stored['accountNumber'])).toBe(true);
    expect(stored['bankName']).toBe('Fixture Bank');
    expect(JSON.stringify(stored)).not.toContain('0123456789');
    expect(JSON.stringify(stored)).not.toContain('123456/78/1');
    expect(openDetails(keyring, stored)).toEqual(details);
  });

  it('keeps the stored ciphertext when a value has not changed', () => {
    const first = sealDetails(keyring, details);
    const again = sealDetails(keyring, details, first);
    expect(again['nrc']).toBe(first['nrc']);
    expect(again['accountNumber']).toBe(first['accountNumber']);
    const changed = sealDetails(
      keyring,
      { ...details, accountNumber: '9999999999' },
      first,
    );
    expect(changed['nrc']).toBe(first['nrc']);
    expect(changed['accountNumber']).not.toBe(first['accountNumber']);
  });

  it('indexes NRC and TPIN the same way however they are typed', () => {
    const stored = sealDetails(keyring, details);
    expect(stored['nrcIndex']).toBe(
      blindIndexes(keyring.indexKeys, 'nrc', '123456 78 1')[0],
    );
    expect(stored['tpinIndex']).toBe(
      blindIndexes(keyring.indexKeys, 'tpin', '1000000001')[0],
    );
    expect(stored).not.toHaveProperty('accountNumberIndex');
    expect(sealDetails(keyring, { ...details, nrc: '' })).not.toHaveProperty(
      'nrcIndex',
    );
  });

  it('still reads values sealed under an earlier key, and plain values', () => {
    const old = createDataKeyring(key(2));
    const sealed = sealValue(old, 'nrc', '123456/78/1');
    const rotated = createDataKeyring(key(1), [key(2)]);
    expect(openDetails(rotated, { nrc: sealed })).toEqual({
      nrc: '123456/78/1',
    });
    expect(openDetails(rotated, { tpin: '1000000001' })).toEqual({
      tpin: '1000000001',
    });
    // Lookups try every key, so an index made under the old key still matches.
    expect(blindIndexes(rotated.indexKeys, 'nrc', '123456/78/1')).toContain(
      blindIndexes(old.indexKeys, 'nrc', '123456/78/1')[0],
    );
  });

  it('binds a value to its field and refuses another key', () => {
    const sealed = sealValue(keyring, 'tpin', '1000000001');
    expect(() => openDetails(keyring, { nrc: sealed })).toThrow();
    expect(() =>
      openDetails(createDataKeyring(key(3)), { tpin: sealed }),
    ).toThrow();
  });

  it('opens a snapshot identity without changing anything else', () => {
    const input = {
      period: { startsOn: '2026-01-01' },
      identity: {
        name: 'Mwila Fixture',
        details: sealDetails(keyring, details),
      },
    };
    const opened = openSnapshotIdentity(keyring, input);
    expect(opened.identity.details).toEqual(details);
    expect(opened.period).toBe(input.period);
  });
});
