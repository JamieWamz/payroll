import { describe, expect, it } from 'vitest';
import { lastWeekday, nextPayMonth, periodRange } from './pay-months';

describe('pay months', () => {
  it('adds the month after the latest one, paid on its last weekday', () => {
    expect(nextPayMonth('2026-11-01', '2026-11-29')).toEqual({
      code: '2026-12',
      kind: 'regular',
      startsOn: '2026-12-01',
      endsOn: '2026-12-31',
      paymentDate: '2026-12-31',
    });
  });

  it('rolls December into January of the next year', () => {
    expect(nextPayMonth('2026-12-01', '2026-11-29')).toMatchObject({
      code: '2027-01',
      startsOn: '2027-01-01',
      endsOn: '2027-01-31',
      paymentDate: '2027-01-29',
    });
  });

  it('starts with the current month when the schedule is empty', () => {
    expect(nextPayMonth(undefined, '2026-11-29')).toMatchObject({
      code: '2026-11',
      startsOn: '2026-11-01',
      endsOn: '2026-11-30',
      paymentDate: '2026-11-30',
    });
  });

  it('moves a weekend month end back to Friday, and handles February', () => {
    expect(lastWeekday(2026, 5)).toBe('2026-05-29');
    expect(lastWeekday(2026, 2)).toBe('2026-02-27');
    expect(nextPayMonth('2028-01-01', '2028-01-15').endsOn).toBe('2028-02-29');
  });

  it('describes months in plain language', () => {
    expect(periodRange('2026-12-01', '2026-12-31')).toBe('1–31 December 2026');
    expect(periodRange('2026-11-25', '2026-12-05')).toBe(
      '25 November 2026 – 5 December 2026',
    );
  });
});
