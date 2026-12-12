import { describe, expect, it } from 'vitest';

import {
  accruedHalfDays,
  formatDays,
  leaveBalance,
  parseDays,
  requestHalfDays,
} from '../src/modules/leave/domain/leave.js';

describe('leave days', () => {
  it('counts Monday to Friday as two half-days each', () => {
    // Monday 5 January 2026 to Sunday 11 January 2026: five weekdays.
    expect(requestHalfDays('2026-01-05', '2026-01-11')).toBe(10);
    expect(requestHalfDays('2026-01-10', '2026-01-11')).toBe(0);
    expect(requestHalfDays('2026-01-07', '2026-01-07', true)).toBe(1);
    expect(requestHalfDays('2026-01-10', '2026-01-10', true)).toBe(0);
  });

  it('refuses ranges that end early, cross a year, or are not dates', () => {
    expect(() => requestHalfDays('2026-01-07', '2026-01-06')).toThrow();
    expect(() => requestHalfDays('2026-12-30', '2027-01-02')).toThrow();
    expect(() => requestHalfDays('2026-02-30', '2026-03-01')).toThrow();
    expect(() => requestHalfDays('2026-01-05', '2026-01-06', true)).toThrow();
  });

  it('parses and formats whole and half days', () => {
    expect(parseDays('2')).toBe(4);
    expect(parseDays('2.5')).toBe(5);
    expect(parseDays('-1')).toBe(-2);
    expect(() => parseDays('1.25')).toThrow();
    expect(formatDays(5)).toBe('2.5');
    expect(formatDays(-2)).toBe('-1');
  });
});

describe('accrual and balances', () => {
  const monthly = { entitlementHalfDays: 48, accrual: 'monthly' as const };
  const yearly = { entitlementHalfDays: 48, accrual: 'yearly' as const };
  const whole = { startsOn: '2020-01-01', endsOn: null };

  it('accrues monthly up to the month asked about, rounding down to a half-day', () => {
    expect(accruedHalfDays(monthly, 2026, whole, '2026-03-15')).toBe(12);
    expect(accruedHalfDays(monthly, 2026, whole, '2026-12-31')).toBe(48);
    // Joined in April: April to June is three months.
    expect(
      accruedHalfDays(
        monthly,
        2026,
        { startsOn: '2026-04-20', endsOn: null },
        '2026-06-01',
      ),
    ).toBe(12);
    // 7 days a year accrue 14 * 5 / 12 = 5.83 half-days: rounded down to 5.
    expect(
      accruedHalfDays(
        { entitlementHalfDays: 14, accrual: 'monthly' },
        2026,
        whole,
        '2026-05-01',
      ),
    ).toBe(5);
  });

  it('grants a yearly entitlement whole and none outside employment', () => {
    expect(accruedHalfDays(yearly, 2026, whole, '2026-01-01')).toBe(48);
    expect(
      accruedHalfDays(
        yearly,
        2026,
        { startsOn: '2027-01-01', endsOn: null },
        '2026-06-01',
      ),
    ).toBe(0);
    expect(
      accruedHalfDays(
        { entitlementHalfDays: null, accrual: 'yearly' },
        2026,
        whole,
        '2026-06-01',
      ),
    ).toBeNull();
  });

  it('nets adjustments and approved leave, and keeps pending apart', () => {
    expect(
      leaveBalance({
        rule: monthly,
        accrued: 12,
        adjustments: [4, -1],
        approved: [6],
        pending: [2],
      }),
    ).toEqual({
      entitlement: 48,
      accrued: 12,
      adjustments: 3,
      taken: 6,
      pending: 2,
      available: 9,
    });
  });
});
