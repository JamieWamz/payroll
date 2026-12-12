import type { PasswordBlocklist } from './password-policy.js';

/*
 * The built-in baseline (ADR 0007). With 8-character passwords allowed, the
 * passwords people actually choose ("Password1!", "P@ssw0rd", "Zambia2026!")
 * pass any complexity rule, so besides exact entries a password is refused
 * when, after undoing common character swaps and dropping the digits and
 * symbols at its ends, what is left is a common word or two, a keyboard run
 * or a repeated sequence. A maintained breached-password source can still be
 * injected through PasswordBlocklist.
 */

const blockedPasswords = new Set([
  '123456789012345',
  'letmeinletmeinletmein',
  'passwordpassword',
  'qwertyqwertyqwerty',
  'welcome123456789',
  'zambia123456789',
]);

/** Common bases, lower case, as they read once the swaps below are undone. */
const predictableWords = new Set([
  'password',
  'passw',
  'pass',
  'passwd',
  'welcome',
  'letmein',
  'admin',
  'administrator',
  'login',
  'user',
  'test',
  'guest',
  'master',
  'secret',
  'changeme',
  'default',
  'iloveyou',
  'love',
  'monkey',
  'dragon',
  'football',
  'soccer',
  'sunshine',
  'princess',
  'baseball',
  'shadow',
  'superman',
  'batman',
  'trustno',
  'hello',
  'freedom',
  'whatever',
  'computer',
  'internet',
  'company',
  'office',
  'manager',
  'summer',
  'winter',
  'spring',
  'autumn',
  'january',
  'february',
  'march',
  'april',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
  'monday',
  'friday',
  'payroll',
  'zampayroll',
  'salary',
  'finance',
  'accounts',
  'zambia',
  'lusaka',
  'kitwe',
  'ndola',
  'livingstone',
  'kabwe',
  'chipata',
  'copperbelt',
  'zesco',
  'zanaco',
  'napsa',
  'nhima',
  'jesus',
  'god',
  'blessed',
  'grace',
  'mother',
  'father',
  'family',
  'пароль',
  '密码',
]);

const keyboardRows = [
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  'qwertzuiop',
  'azertyuiop',
  'йцукенгшщзхъ',
  'фывапролджэ',
  'abcdefghijklmnopqrstuvwxyz',
  'абвгдеёжзийклмнопрстуфхцчшщъыьэюя',
];

const swaps: Readonly<Record<string, string>> = {
  '@': 'a',
  '4': 'a',
  '8': 'b',
  '(': 'c',
  '3': 'e',
  '6': 'g',
  '9': 'g',
  '1': 'i',
  '!': 'i',
  '|': 'l',
  '0': 'o',
  $: 's',
  '5': 's',
  '7': 't',
  '+': 't',
  '2': 'z',
};

const edges = /^[\p{N}\p{P}\p{S}\p{Zs}]+|[\p{N}\p{P}\p{S}\p{Zs}]+$/gu;

function unswapped(password: string): string {
  return [...password].map((c) => swaps[c] ?? c).join('');
}

function isRun(core: string): boolean {
  if ([...core].length < 4) return false;
  return keyboardRows.some(
    (row) => row.includes(core) || [...row].reverse().join('').includes(core),
  );
}

/** "abcabcab", "kafuekafue": a short unit repeated. */
function isRepeated(core: string): boolean {
  const characters = [...core];
  for (let size = 1; size <= characters.length / 2; size++) {
    const unit = characters.slice(0, size).join('');
    if (unit.repeat(Math.ceil(characters.length / size)).startsWith(core))
      return true;
  }
  return false;
}

function isPredictableCore(core: string): boolean {
  const words = core.split(/[\p{Zs}\p{P}\p{S}]+/u).filter(Boolean);
  const joined = words.join('');
  if (!joined) return true; // nothing but digits and symbols
  if (predictableWords.has(joined)) return true;
  // "Password2026Zambia": common words either side of a number.
  const parts = joined.split(/\p{N}+/u).filter(Boolean);
  if (parts.length > 0 && parts.every((part) => predictableWords.has(part)))
    return true;
  return isRun(joined) || isRepeated(joined);
}

export function isPredictablePassword(password: string): boolean {
  const lower = password.toLowerCase();
  if (blockedPasswords.has(lower)) return true;
  // Mostly digits ("Ab#12345", a phone number or a date): too few letters.
  if ((lower.match(/\p{L}/gu) ?? []).length < 4) return true;
  // As typed, and with common swaps undone inside it ("P@ssw0rd2026"); the
  // digits and symbols at the ends are dropped first, so a year stays a year.
  const core = lower.replace(edges, '');
  return isPredictableCore(core) || isPredictableCore(unswapped(core));
}

export const commonPasswordBlocklist: PasswordBlocklist = Object.freeze({
  async contains(password: string): Promise<boolean> {
    return isPredictablePassword(password);
  },
});
