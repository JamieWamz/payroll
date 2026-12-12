import { DomainError } from '../../../shared/domain/domain-error.js';

declare const validatedPasswordBrand: unique symbol;

export type ValidatedPassword = string & {
  readonly [validatedPasswordBrand]: 'ValidatedPassword';
};

export interface PasswordBlocklist {
  contains(password: string): Promise<boolean>;
}

/*
 * Owner decision, 12 December 2026 (ADR 0007 amendment): a password may be as
 * short as 8 characters if it is complex; a passphrase of 15 or more needs no
 * particular kinds of character. Letters count in any script (Latin,
 * Cyrillic, Chinese and others), so the rule never favours one language.
 */
export const passwordMinimumLength = 8;
export const passphraseMinimumLength = 15;
export const passwordMaximumLength = 128;
const controlCharacterPattern = /\p{Cc}/u;
const minimumDistinctCharacters = 5;

const letterPattern = /\p{L}/u;
const numberPattern = /\p{N}/u;
const symbolPattern = /[\p{P}\p{S}\p{Zs}]/u;
const upperPattern = /\p{Lu}/u;
const lowerPattern = /\p{Ll}/u;
/** Letters from scripts without upper and lower case, such as Chinese. */
const caselessLetterPattern = /\p{Lo}/u;

/**
 * A short password (8 to 14 characters) is complex when it has a letter, a
 * number and at least one of: a symbol or space, both upper and lower case,
 * or a letter from a script without case; and at least 5 different
 * characters, so "Aa1Aa1Aa" is refused.
 */
export function isComplexPassword(normalized: string): boolean {
  const characters = [...normalized];
  return (
    letterPattern.test(normalized) &&
    numberPattern.test(normalized) &&
    (symbolPattern.test(normalized) ||
      (upperPattern.test(normalized) && lowerPattern.test(normalized)) ||
      caselessLetterPattern.test(normalized)) &&
    new Set(characters).size >= minimumDistinctCharacters
  );
}

export const passwordPolicyMessage =
  'Use at least 8 characters with a letter, a number, and a symbol or both capital and small letters (letters in any language count), or a passphrase of 15 characters or more.';

export async function validateNewPassword(
  value: string,
  blocklist: PasswordBlocklist,
): Promise<ValidatedPassword> {
  const normalized = normalizePassword(value);
  const length = [...normalized].length;

  if (
    length < passwordMinimumLength ||
    length > passwordMaximumLength ||
    controlCharacterPattern.test(normalized) ||
    (length < passphraseMinimumLength && !isComplexPassword(normalized))
  ) {
    throw new DomainError('INVALID_PASSWORD', passwordPolicyMessage, {
      maximumLength: passwordMaximumLength,
      minimumLength: passwordMinimumLength,
      passphraseMinimumLength,
    });
  }

  if (await blocklist.contains(normalized)) {
    throw new DomainError(
      'BLOCKED_PASSWORD',
      'This password is too easy to guess. Avoid common words, place names, keyboard runs and simple number sequences.',
    );
  }

  return normalized as ValidatedPassword;
}

export function normalizePresentedPassword(value: string): string {
  const normalized = normalizePassword(value);

  if (
    [...normalized].length > passwordMaximumLength ||
    controlCharacterPattern.test(normalized)
  ) {
    throw new DomainError(
      'INVALID_PASSWORD',
      'Presented password exceeds the supported verification boundary',
      { maximumLength: passwordMaximumLength },
    );
  }

  return normalized;
}

function normalizePassword(value: string): string {
  return value.normalize('NFC');
}
