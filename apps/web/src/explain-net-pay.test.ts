import { describe, expect, it } from 'vitest';
import { componentLabel, explainNetPay } from './explain-net-pay';
import type { Outcome } from './payroll-types';

const money = (amount: string) => ({ amount, currency: 'ZMW', scale: 2 });
const outcome = (overrides: Partial<Outcome> = {}): Outcome => ({
  grossPay: money('10500.00'),
  taxableIncome: money('10500.00'),
  paye: money('1034.40'),
  napsa: money('525.00'),
  nhima: money('100.00'),
  otherDeductions: money('198.50'),
  netPay: money('8642.10'),
  employerContributions: [
    { code: 'NAPSA-EMPLOYER', amount: money('525.00') },
    { code: 'NHIMA-EMPLOYER', amount: money('100.00') },
  ],
  breakdown: [
    { code: 'BASE_SALARY', kind: 'earning', amount: money('10000.00') },
    { code: 'TRANSPORT_ALLOWANCE', kind: 'earning', amount: money('500.00') },
    { code: 'STAFF_LOAN', kind: 'deduction', amount: money('198.50') },
    { code: 'PAYE', kind: 'statutory_deduction', amount: money('1034.40') },
    {
      code: 'NAPSA-EMPLOYER',
      kind: 'employer_contribution',
      amount: money('525.00'),
    },
  ],
  ...overrides,
});

describe('explain this net pay', () => {
  it('uses only the stored outcome, in reading order', () => {
    const explained = explainNetPay(outcome());
    expect(explained.earnings).toEqual([
      { label: 'Basic salary', amount: money('10000.00') },
      { label: 'Transport allowance', amount: money('500.00') },
    ]);
    expect(explained.deductions.map((d) => [d.label, d.amount.amount])).toEqual(
      [
        ['PAYE (income tax)', '1034.40'],
        ['NAPSA (pension)', '525.00'],
        ['NHIMA (health insurance)', '100.00'],
        ['Staff loan', '198.50'],
      ],
    );
    expect(explained.netPay.amount).toBe('8642.10');
    expect(explained.employer.map((e) => e.label)).toEqual([
      'NAPSA, employer share',
      'NHIMA, employer share',
    ]);
    // Statutory and employer lines are not repeated as earnings or deductions.
    expect(explained.deductions).toHaveLength(4);
  });

  it('labels a negative PAYE as a refund', () => {
    const explained = explainNetPay(outcome({ paye: money('-120.00') }));
    expect(explained.payeRefund).toBe(true);
    expect(explained.deductions[0]?.label).toBe('PAYE refund (income tax)');
  });

  it('shows deductions the API names other_deduction', () => {
    const explained = explainNetPay(
      outcome({
        breakdown: [
          { code: 'BASE_SALARY', kind: 'earning', amount: money('10000.00') },
          {
            code: 'STAFF_LOAN',
            kind: 'other_deduction',
            amount: money('198.50'),
          },
        ],
      }),
    );
    expect(explained.deductions.map((d) => d.label)).toContain('Staff loan');
  });

  it('notes prorated lines from the stored allocation only', () => {
    const explained = explainNetPay(
      outcome({
        breakdown: [
          { code: 'BASE_SALARY', kind: 'earning', amount: money('3870.97') },
          { code: 'HOUSING', kind: 'earning', amount: money('500.00') },
          {
            code: 'STAFF_LOAN',
            kind: 'other_deduction',
            amount: money('77.42'),
          },
        ],
      }),
      {
        method: 'calendar-days',
        basisDays: 31,
        allocated: [
          {
            code: 'BASE_SALARY',
            kind: 'earning',
            coveredDays: 12,
            prorated: true,
          },
          {
            code: 'HOUSING',
            kind: 'earning',
            coveredDays: 31,
            prorated: false,
          },
          {
            code: 'STAFF_LOAN',
            kind: 'deduction',
            coveredDays: 12,
            prorated: true,
          },
        ],
      },
    );
    expect(explained.earnings.map((e) => e.note)).toEqual([
      'Prorated: 12 of 31 calendar days',
      undefined,
    ]);
    expect(explained.deductions.at(-1)?.note).toBe(
      'Prorated: 12 of 31 calendar days',
    );
  });

  it('turns codes into plain labels', () => {
    expect(componentLabel('HOUSING_ALLOWANCE')).toBe('Housing allowance');
    expect(componentLabel('BASE_SALARY')).toBe('Basic salary');
  });
});
