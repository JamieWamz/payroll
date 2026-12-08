import { describe, expect, it } from 'vitest';

import {
  maskAccountNumber,
  parseProposedChange,
} from '../src/modules/workforce/application/profile-change.js';

describe('profile change rules', () => {
  it('accepts a contact change with at least one field', () => {
    expect(
      parseProposedChange('contact', { phone: '+260 970 000 001' }),
    ).toEqual({
      ok: true,
      value: {
        phone: '+260 970 000 001',
        personalEmail: '',
        address: '',
        town: '',
        province: '',
      },
    });
    expect(parseProposedChange('contact', {}).ok).toBe(false);
  });

  it('refuses unknown fields, so no other record can be targeted', () => {
    for (const section of ['contact', 'next_of_kin', 'bank'] as const)
      expect(
        parseProposedChange(section, { employeeId: 'x', town: 'Kafue' }).ok,
      ).toBe(false);
    expect(parseProposedChange('contact', { nrc: '123456/10/1' }).ok).toBe(
      false,
    );
  });

  it('checks phone numbers and email addresses', () => {
    expect(parseProposedChange('contact', { phone: '12345' }).ok).toBe(false);
    expect(parseProposedChange('contact', { phone: '097-000' }).ok).toBe(false);
    expect(
      parseProposedChange('contact', { personalEmail: 'not an email' }).ok,
    ).toBe(false);
    expect(parseProposedChange('contact', { town: 'Kafue\u0000' }).ok).toBe(
      false,
    );
  });

  it('needs a complete first next of kin and an all-or-nothing second', () => {
    const first = {
      kin1Name: 'Mwila Banda',
      kin1Relationship: 'Sister',
      kin1Phone: '+260 960 000 003',
    };
    expect(parseProposedChange('next_of_kin', first).ok).toBe(true);
    expect(
      parseProposedChange('next_of_kin', { ...first, kin1Phone: '' }).ok,
    ).toBe(false);
    expect(
      parseProposedChange('next_of_kin', { ...first, kin2Name: 'Only Name' })
        .ok,
    ).toBe(false);
  });

  it('keeps bank details bank-neutral: digits only, no format guessed', () => {
    const bank = {
      bankName: 'Fixture Bank',
      accountName: 'Chanda Banda',
      accountNumber: '0123456789',
    };
    expect(parseProposedChange('bank', bank)).toEqual({
      ok: true,
      value: { ...bank, branchCode: '' },
    });
    expect(
      parseProposedChange('bank', { ...bank, accountNumber: '0123-456' }).ok,
    ).toBe(false);
    expect(
      parseProposedChange('bank', { ...bank, accountNumber: '1234' }).ok,
    ).toBe(false);
    expect(parseProposedChange('bank', { bankName: 'Fixture Bank' }).ok).toBe(
      false,
    );
  });

  it('masks account numbers to the last four digits', () => {
    expect(maskAccountNumber('0123456789')).toBe('•••• 6789');
    expect(maskAccountNumber('')).toBe('');
  });
});
