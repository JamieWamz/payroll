import { describe, expect, it } from 'vitest';

import {
  createRecoveryCodes,
  createTotpSecret,
  decodeBase32,
  digestRecoveryCode,
  encodeBase32,
  groupSecret,
  matchTotp,
  otpauthUri,
  totpCode,
  totpStep,
} from '../src/modules/identity-access/security/totp.js';

// RFC 6238 appendix B, SHA-1 seed "12345678901234567890" (8-digit codes).
const seed = Buffer.from('12345678901234567890', 'ascii');
const vectors: [number, string][] = [
  [59, '94287082'],
  [1111111109, '07081804'],
  [1111111111, '14050471'],
  [1234567890, '89005924'],
  [2000000000, '69279037'],
  [20000000000, '65353130'],
];

describe('TOTP (RFC 6238)', () => {
  it('matches the RFC test vectors', () => {
    for (const [seconds, code] of vectors) {
      expect(totpCode(seed, totpStep(seconds * 1000), 8)).toBe(code);
      expect(totpCode(seed, totpStep(seconds * 1000))).toBe(code.slice(-6));
    }
  });

  it('round-trips base32 secrets of 160 bits', () => {
    expect(encodeBase32(seed)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const secret = createTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(decodeBase32(groupSecret(secret))).toHaveLength(20);
  });

  it('accepts one step either side, once, and nothing older', () => {
    const secret = encodeBase32(seed);
    const now = 1_111_111_111_000;
    const step = totpStep(now);
    const code = (offset: number) => totpCode(seed, step + offset);
    expect(matchTotp(secret, code(0), now, null)).toBe(step);
    expect(matchTotp(secret, code(-1), now, null)).toBe(step - 1);
    expect(matchTotp(secret, code(1), now, null)).toBe(step + 1);
    expect(matchTotp(secret, code(2), now, null)).toBeNull();
    expect(matchTotp(secret, code(-2), now, null)).toBeNull();
    expect(matchTotp(secret, code(0), now, step)).toBeNull();
    expect(
      matchTotp(
        secret,
        ` ${code(0).slice(0, 3)} ${code(0).slice(3)} `,
        now,
        null,
      ),
    ).toBe(step);
    expect(matchTotp(secret, 'abcdef', now, null)).toBeNull();
  });

  it('builds an authenticator link', () => {
    expect(otpauthUri('ABC', 'owner@example.com', 'ZamPayroll')).toBe(
      'otpauth://totp/ZamPayroll%3Aowner%40example.com?secret=ABC&issuer=ZamPayroll&algorithm=SHA1&digits=6&period=30',
    );
  });

  it('makes ten distinct recovery codes, matched however they are typed', () => {
    const codes = createRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes)
      expect(code).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    const [first] = codes;
    expect(digestRecoveryCode(first!.toUpperCase().replaceAll('-', ' '))).toBe(
      digestRecoveryCode(first!),
    );
  });
});
