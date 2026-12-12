import { describe, expect, it } from 'vitest';

import { isPredictablePassword } from '../src/modules/identity-access/security/common-password-blocklist.js';
import { commonPasswordBlocklist } from '../src/modules/identity-access/security/index.js';

// ADR 0007 amendment, 12 December 2026. Fictional passwords only.
describe('predictable password check', () => {
  it.each([
    'Password1!',
    'P@ssw0rd',
    'Pa$$w0rd2026',
    'Welcome1!',
    'Zambia2026!',
    'Lusaka@123',
    'Zampayroll1!',
    'Qwerty123!',
    'Admin@123',
    'Abcd1234',
    'Abc12345',
    'Ab#12345',
    'Kafue#Kafue#1',
    'Пароль#7',
    '密码密码#2026',
    'passwordpassword',
  ])('refuses %s', (password) => {
    expect(isPredictablePassword(password)).toBe(true);
  });

  it.each([
    'Kafue7Rv',
    'Kw7#mQ2x',
    'Мост2Река',
    '工资安全7号码表',
    'نهر٣زامبيا',
    'a calm payroll passphrase',
    'Correct horse battery staple 2026!',
  ])('accepts %s', (password) => {
    expect(isPredictablePassword(password)).toBe(false);
  });

  it('is the built-in blocklist', async () => {
    expect(await commonPasswordBlocklist.contains('P@ssw0rd1')).toBe(true);
    expect(await commonPasswordBlocklist.contains('Kafue7Rv')).toBe(false);
  });
});
