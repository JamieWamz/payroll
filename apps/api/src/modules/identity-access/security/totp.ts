import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

// RFC 6238 TOTP with the parameters every authenticator app supports:
// HMAC-SHA1, 6 digits, 30-second steps. Codes from one step either side of
// now are accepted to allow for clock drift; the caller stores the step used
// so a code never works twice.

const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const totpStepSeconds = 30;
const digits = 6;

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += base32Alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += base32Alphabet[(value << (5 - bits)) & 31];
  return output;
}

export function decodeBase32(text: string): Buffer {
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of clean) {
    const index = base32Alphabet.indexOf(character);
    if (index < 0) throw new Error('Invalid base32 secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** A new 160-bit secret, as base32 (the format authenticator apps accept). */
export function createTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

export function totpStep(nowMs: number): number {
  return Math.floor(nowMs / 1000 / totpStepSeconds);
}

export function totpCode(
  secret: Buffer,
  step: number,
  length = digits,
): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', secret).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    (hmac[offset + 1]! << 16) |
    (hmac[offset + 2]! << 8) |
    hmac[offset + 3]!;
  return String(binary % 10 ** length).padStart(length, '0');
}

/**
 * The step a code belongs to, if it matches now or one step either side and
 * is newer than the last step already used; otherwise null.
 */
export function matchTotp(
  secretBase32: string,
  code: string,
  nowMs: number,
  lastUsedStep: number | null,
): number | null {
  const normalized = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(normalized)) return null;
  const secret = decodeBase32(secretBase32);
  const current = totpStep(nowMs);
  let matched: number | null = null;
  // Check every candidate so timing doesn't reveal which one matched.
  for (const step of [current - 1, current, current + 1]) {
    const expected = Buffer.from(totpCode(secret, step));
    if (
      timingSafeEqual(expected, Buffer.from(normalized)) &&
      step > (lastUsedStep ?? 0)
    )
      matched = step;
  }
  return matched;
}

export function otpauthUri(
  secretBase32: string,
  accountName: string,
  issuer: string,
): string {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  const query = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: 'SHA1',
    digits: String(digits),
    period: String(totpStepSeconds),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

/** Groups a secret in fours so it can be typed into an app by hand. */
export function groupSecret(secretBase32: string): string {
  return secretBase32.match(/.{1,4}/g)?.join(' ') ?? secretBase32;
}

const recoveryAlphabet = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Ten single-use recovery codes like "k7mp-2xqa-9tfe". */
export function createRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const characters = Array.from(
      { length: 12 },
      () => recoveryAlphabet[randomInt(recoveryAlphabet.length)]!,
    );
    return [0, 4, 8]
      .map((start) => characters.slice(start, start + 4).join(''))
      .join('-');
  });
}

export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function digestRecoveryCode(code: string): string {
  return createHash('sha256')
    .update(`zampayroll-recovery:${normalizeRecoveryCode(code)}`)
    .digest('hex');
}
