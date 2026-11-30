import { describe, expect, it } from 'vitest';

import {
  countDays,
  dayNumber,
  divideHalfUp,
  fromDayNumber,
  parseProrationMethod,
  prorate,
  uncoveredRanges,
  weekday,
  type ProrationInterval,
  type ProrationMethod,
} from '../src/modules/payroll/domain/proration.js';
import { prorationProblem } from '../src/modules/payroll/application/preparation.js';

const salary = (
  amount: bigint,
  startsOn: string,
  endsOn: string | null = null,
  id = `salary-${startsOn}`,
): ProrationInterval => ({
  id,
  code: 'BASE_SALARY',
  kind: 'earning',
  amount,
  startsOn,
  endsOn,
});

function single(
  method: ProrationMethod,
  month: { startsOn: string; endsOn: string },
  employment: { startsOn: string; endsOn: string | null },
  amount = 3_100_000n,
) {
  return prorate({
    method,
    period: month,
    employment,
    intervals: [salary(amount, employment.startsOn, employment.endsOn)],
  });
}

const january = { startsOn: '2026-01-01', endsOn: '2026-01-31' };

describe('calendar arithmetic', () => {
  it('round-trips day numbers and knows weekdays', () => {
    expect(dayNumber('1970-01-01')).toBe(0);
    expect(fromDayNumber(dayNumber('2024-02-29'))).toBe('2024-02-29');
    expect(fromDayNumber(dayNumber('2026-12-31') + 1)).toBe('2027-01-01');
    for (
      let day = dayNumber('1999-12-25');
      day < dayNumber('2001-03-05');
      day++
    )
      expect(dayNumber(fromDayNumber(day))).toBe(day);
    expect(weekday('2026-01-01')).toBe(4); // Thursday
    expect(weekday('2026-02-01')).toBe(0); // Sunday
    expect(weekday('2026-11-30')).toBe(1); // Monday
  });

  it('counts calendar and working days inclusively', () => {
    expect(countDays('calendar-days', '2026-01-01', '2026-01-31')).toBe(31);
    expect(countDays('calendar-days', '2026-02-01', '2026-02-28')).toBe(28);
    expect(countDays('calendar-days', '2024-02-01', '2024-02-29')).toBe(29);
    expect(countDays('calendar-days', '2026-01-31', '2026-01-31')).toBe(1);
    expect(countDays('calendar-days', '2026-02-01', '2026-01-31')).toBe(0);
    expect(countDays('working-days', '2026-01-01', '2026-01-31')).toBe(22);
    expect(countDays('working-days', '2026-02-01', '2026-02-28')).toBe(20);
    expect(countDays('working-days', '2024-02-01', '2024-02-29')).toBe(21);
    // Weekend only.
    expect(countDays('working-days', '2026-01-03', '2026-01-04')).toBe(0);
    expect(countDays('working-days', '2026-01-31', '2026-01-31')).toBe(0);
  });

  it('accepts only the two methods', () => {
    expect(parseProrationMethod('calendar-days')).toBe('calendar-days');
    expect(parseProrationMethod('working-days')).toBe('working-days');
    expect(() => parseProrationMethod('hours')).toThrow();
    expect(() => parseProrationMethod(undefined)).toThrow();
  });

  it('divides half-up', () => {
    expect(divideHalfUp(5n, 2n)).toBe(3n);
    expect(divideHalfUp(4n, 3n)).toBe(1n);
    expect(divideHalfUp(5n, 3n)).toBe(2n);
    expect(divideHalfUp(0n, 31n)).toBe(0n);
    expect(() => divideHalfUp(-1n, 2n)).toThrow();
    expect(() => divideHalfUp(1n, 0n)).toThrow();
  });
});

describe('partial-month allocation', () => {
  it('keeps a full month exactly and marks it as not prorated', () => {
    const result = single(
      'calendar-days',
      january,
      {
        startsOn: '2025-06-01',
        endsOn: null,
      },
      1_234_567n,
    );
    expect(result.basisDays).toBe(31);
    expect(result.components).toEqual([
      expect.objectContaining({
        amount: 1_234_567n,
        coveredDays: 31,
        prorated: false,
      }),
    ]);
  });

  it('prorates a start on the first, middle and last day', () => {
    const at = (startsOn: string) =>
      single('calendar-days', january, { startsOn, endsOn: null })
        .components[0]!;
    expect(at('2026-01-01')).toMatchObject({
      amount: 3_100_000n,
      prorated: false,
    });
    expect(at('2026-01-16')).toMatchObject({
      amount: 1_600_000n,
      coveredDays: 16,
      prorated: true,
    });
    expect(at('2026-01-31')).toMatchObject({
      amount: 100_000n,
      coveredDays: 1,
    });
  });

  it('prorates a leaver ending on the first, middle and last day', () => {
    const at = (endsOn: string) =>
      single('calendar-days', january, { startsOn: '2025-01-01', endsOn })
        .components[0]!;
    expect(at('2026-01-01')).toMatchObject({
      amount: 100_000n,
      coveredDays: 1,
    });
    expect(at('2026-01-12')).toMatchObject({
      amount: 1_200_000n,
      coveredDays: 12,
    });
    expect(at('2026-01-31')).toMatchObject({
      amount: 3_100_000n,
      prorated: false,
    });
  });

  it('starts and leaves within the same month', () => {
    const result = single('calendar-days', january, {
      startsOn: '2026-01-10',
      endsOn: '2026-01-20',
    });
    expect(result.employment).toEqual({
      coveredFrom: '2026-01-10',
      coveredTo: '2026-01-20',
      coveredDays: 11,
    });
    expect(result.components[0]!.amount).toBe(1_100_000n);
  });

  it('uses 28 or 29 days for February', () => {
    const feb = (year: string, last: string) =>
      single(
        'calendar-days',
        { startsOn: `${year}-02-01`, endsOn: `${year}-02-${last}` },
        { startsOn: `${year}-02-15`, endsOn: null },
        1_000_000n,
      );
    const common = feb('2026', '28');
    expect(common.basisDays).toBe(28);
    // 10,000.00 × 14 / 28
    expect(common.components[0]!.amount).toBe(500_000n);
    const leap = feb('2024', '29');
    expect(leap.basisDays).toBe(29);
    // 10,000.00 × 15 / 29 = 5,172.413… → 5,172.41
    expect(leap.components[0]!.amount).toBe(517_241n);
  });

  it('counts working days across weekends and month edges', () => {
    // January 2026: 22 weekdays; Saturday 3rd, Sunday 4th.
    const fromSaturday = single(
      'working-days',
      january,
      {
        startsOn: '2026-01-03',
        endsOn: null,
      },
      2_200_000n,
    );
    expect(fromSaturday.basisDays).toBe(22);
    expect(fromSaturday.components[0]).toMatchObject({
      coveredDays: 20,
      amount: 2_000_000n,
    });
    // Leaving on Friday 30th covers every weekday but Saturday 31st is not one.
    const leavingFriday = single(
      'working-days',
      january,
      {
        startsOn: '2025-01-01',
        endsOn: '2026-01-30',
      },
      2_200_000n,
    );
    expect(leavingFriday.components[0]).toMatchObject({
      coveredDays: 22,
      amount: 2_200_000n,
      prorated: false,
    });
    // February 2026 starts on a Sunday: starting on the 1st or the 2nd is the same.
    const feb = { startsOn: '2026-02-01', endsOn: '2026-02-28' };
    expect(
      single('working-days', feb, { startsOn: '2026-02-02', endsOn: null })
        .components[0]!.amount,
    ).toBe(3_100_000n);
  });

  it('drops a code that covers no working days, keeping its line', () => {
    const result = single('working-days', january, {
      startsOn: '2026-01-31',
      endsOn: null,
    });
    expect(result.employment.coveredDays).toBe(0);
    expect(result.components).toEqual([]);
    expect(result.lines[0]).toMatchObject({
      coveredFrom: '2026-01-31',
      coveredDays: 0,
    });
  });

  it('splits a mid-month salary change and rounds once per code', () => {
    const result = prorate({
      method: 'calendar-days',
      period: january,
      employment: { startsOn: '2024-01-01', endsOn: null },
      intervals: [
        salary(1_000_001n, '2024-01-01', '2026-01-10', 'old'),
        salary(1_200_001n, '2026-01-11', null, 'new'),
      ],
    });
    // (1,000,001 × 10 + 1,200,001 × 21) / 31 = 35,200,031 / 31 = 1,135,484.87… → 1,135,485
    expect(result.components).toEqual([
      expect.objectContaining({
        code: 'BASE_SALARY',
        componentId: 'new',
        amount: 1_135_485n,
        coveredDays: 31,
        prorated: true,
        startsOn: '2024-01-01',
        endsOn: null,
      }),
    ]);
    expect(
      result.lines.map((l) => [
        l.componentId,
        l.coveredFrom,
        l.coveredTo,
        l.coveredDays,
      ]),
    ).toEqual([
      ['old', '2026-01-01', '2026-01-10', 10],
      ['new', '2026-01-11', '2026-01-31', 21],
    ]);
  });

  it('prorates allowances and deductions by their own dates and the employment', () => {
    const result = prorate({
      method: 'calendar-days',
      period: january,
      employment: { startsOn: '2026-01-11', endsOn: null },
      intervals: [
        salary(3_100_000n, '2026-01-11'),
        {
          id: 'h',
          code: 'HOUSING',
          kind: 'earning',
          amount: 310_000n,
          startsOn: '2026-01-11',
          endsOn: '2026-01-20',
        },
        {
          id: 'l',
          code: 'STAFF_LOAN',
          kind: 'deduction',
          amount: 62_000n,
          startsOn: '2025-01-01',
          endsOn: null,
        },
      ],
    });
    expect(
      result.components.map((c) => [c.code, c.kind, c.amount, c.coveredDays]),
    ).toEqual([
      ['BASE_SALARY', 'earning', 2_100_000n, 21],
      ['HOUSING', 'earning', 100_000n, 10],
      ['STAFF_LOAN', 'deduction', 42_000n, 21],
    ]);
  });

  it('keeps the rounding error of each code below half a ngwee', () => {
    for (let start = 1; start <= 31; start++)
      for (const amount of [1n, 99n, 333_333n, 1_000_000_007n]) {
        const startsOn = `2026-01-${String(start).padStart(2, '0')}`;
        const result = single(
          'calendar-days',
          january,
          { startsOn, endsOn: null },
          amount,
        );
        const days = BigInt(32 - start);
        const exactTimes31 = amount * days;
        const error = result.components[0]!.amount * 31n - exactTimes31;
        expect(error * 2n <= 31n && error * 2n > -31n).toBe(true);
      }
  });

  it('rejects a code used as both an earning and a deduction', () => {
    expect(() =>
      prorate({
        method: 'calendar-days',
        period: january,
        employment: { startsOn: '2025-01-01', endsOn: null },
        intervals: [
          {
            id: 'a',
            code: 'X',
            kind: 'earning',
            amount: 1n,
            startsOn: '2025-01-01',
            endsOn: '2026-01-10',
          },
          {
            id: 'b',
            code: 'X',
            kind: 'deduction',
            amount: 1n,
            startsOn: '2026-01-11',
            endsOn: null,
          },
        ],
      }),
    ).toThrow();
  });
});

describe('overlapping intervals for one code', () => {
  const two = (
    first: [string, string | null],
    second: [string, string | null],
  ) =>
    prorate({
      method: 'calendar-days',
      period: january,
      employment: { startsOn: '2025-01-01', endsOn: null },
      intervals: [
        salary(100n, first[0], first[1], 'a'),
        salary(200n, second[0], second[1], 'b'),
      ],
    });

  it('rejects days 1–15 and 10–20, an open interval and a shared day', () => {
    expect(() =>
      two(['2026-01-01', '2026-01-15'], ['2026-01-10', '2026-01-20']),
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ rule: 'overlapping_intervals' }),
      }),
    );
    expect(() => two(['2025-01-01', null], ['2026-01-20', null])).toThrow();
    expect(() =>
      two(['2026-01-01', '2026-01-15'], ['2026-01-15', null]),
    ).toThrow();
    // Overlap outside the month is still a data error.
    expect(() =>
      two(['2025-01-01', '2025-12-31'], ['2025-12-01', '2025-12-31']),
    ).toThrow();
  });

  it('accepts adjacent intervals and different codes on the same days', () => {
    expect(
      two(['2026-01-01', '2026-01-15'], ['2026-01-16', null]).components[0]!
        .coveredDays,
    ).toBe(31);
    expect(
      prorate({
        method: 'calendar-days',
        period: january,
        employment: { startsOn: '2025-01-01', endsOn: null },
        intervals: [
          salary(100n, '2025-01-01'),
          {
            id: 'h',
            code: 'HOUSING',
            kind: 'earning',
            amount: 5n,
            startsOn: '2025-01-01',
            endsOn: null,
          },
        ],
      }).components,
    ).toHaveLength(2);
  });
});

describe('refusal messages', () => {
  it('explains each allocation rule separately', () => {
    const rules = [
      'code_used_for_earning_and_deduction',
      'overlapping_intervals',
      'negative_amount',
      'invalid_date',
      'period_without_basis_days',
      'unsupported_proration_method',
      'invalid_allocation',
    ];
    const messages = rules.map(prorationProblem);
    expect(new Set(messages).size).toBe(rules.length);
    expect(prorationProblem('overlapping_intervals')).toContain('overlap');
    expect(prorationProblem('negative_amount')).toContain('negative');
    expect(prorationProblem('something-new')).toContain(
      'could not be allocated',
    );
  });
});

describe('salary coverage gaps', () => {
  it('finds days of employment with no salary', () => {
    expect(
      uncoveredRanges({ from: '2026-01-01', to: '2026-01-31' }, [
        { startsOn: '2025-01-01', endsOn: '2026-01-05' },
        { startsOn: '2026-01-10', endsOn: '2026-01-20' },
      ]),
    ).toEqual([
      { from: '2026-01-06', to: '2026-01-09' },
      { from: '2026-01-21', to: '2026-01-31' },
    ]);
    expect(
      uncoveredRanges({ from: '2026-01-15', to: '2026-01-31' }, [
        { startsOn: '2026-01-15', endsOn: null },
      ]),
    ).toEqual([]);
  });
});
