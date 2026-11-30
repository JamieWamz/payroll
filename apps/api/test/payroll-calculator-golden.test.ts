import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { zambianMonthlyPayrollCalculator } from '../src/modules/payroll/calculation/zambian-monthly-calculator.js';
import {
  calculatorInput,
  component,
  decimal,
  outcomeView,
  type CalculatorCase,
} from './helpers/calculator-input.js';

/**
 * Characterization of the pure calculator for a fictional reference payroll
 * under the synthetic TEST configuration. The expected results are committed
 * in golden/calculator-reference.json; any change to calculator output fails
 * this test. Regenerate deliberately with UPDATE_GOLDEN=1 and review the diff.
 */
const goldenFile = new URL(
  './golden/calculator-reference.json',
  import.meta.url,
);

const earning = (code: string, amount: string) =>
  component(code, 'earning', amount);
const deduction = (code: string, amount: string) =>
  component(code, 'deduction', amount);

export const referenceCases: Record<string, CalculatorCase> = {
  'basic-only-below-first-band': {
    compensation: [earning('BASE_SALARY', '4000.00')],
  },
  'basic-at-first-band-boundary': {
    compensation: [earning('BASE_SALARY', '5100.00')],
  },
  'allowances-and-deductions': {
    compensation: [
      earning('BASE_SALARY', '12000.00'),
      earning('HOUSING', '1500.00'),
      earning('TRANSPORT', '800.00'),
      earning('MEAL', '300.00'),
      deduction('STAFF_LOAN', '200.00'),
      deduction('UNION_DUES', '50.00'),
    ],
  },
  'napsa-cap-hit': {
    compensation: [
      earning('BASE_SALARY', '45000.00'),
      earning('HOUSING', '5000.00'),
    ],
  },
  'paye-refund-after-overpayment': {
    month: 3,
    compensation: [earning('BASE_SALARY', '6000.00')],
    context: {
      taxableIncomeBeforePeriod: decimal('40000.00'),
      payeBeforePeriod: decimal('12000.00'),
    },
  },
  'mid-tax-year-opening-balances': {
    month: 7,
    compensation: [
      earning('BASE_SALARY', '10000.00'),
      earning('HOUSING', '1000.00'),
      deduction('STAFF_LOAN', '250.00'),
    ],
    context: {
      taxableIncomeBeforePeriod: decimal('60000.00'),
      payeBeforePeriod: decimal('8500.00'),
    },
  },
  'second-payment-in-month-consumes-napsa-cap': {
    month: 2,
    compensation: [earning('BASE_SALARY', '9000.00')],
    context: {
      taxableIncomeBeforePeriod: decimal('60000.00'),
      payeBeforePeriod: decimal('15000.00'),
      napsaEarningsBeforePeriod: decimal('30000.00'),
      napsaEmployeeContributionBeforePeriod: decimal('1500.00'),
      napsaEmployerContributionBeforePeriod: decimal('1500.00'),
    },
  },
  'odd-cents-half-up': {
    compensation: [
      earning('BASE_SALARY', '7333.33'),
      earning('HOUSING', '0.01'),
    ],
  },
  'contribution-exactly-half-a-ngwee-rounds-up': {
    compensation: [earning('BASE_SALARY', '5000.50')],
  },
  'no-pay': { compensation: [] },
};

function calculateAll() {
  return Object.fromEntries(
    Object.entries(referenceCases).map(([name, value]) => [
      name,
      outcomeView(
        zambianMonthlyPayrollCalculator.calculate(calculatorInput(value)),
      ),
    ]),
  );
}

describe('calculator golden reference payroll', () => {
  it('matches the committed full-month results', () => {
    const actual = calculateAll();
    if (process.env.UPDATE_GOLDEN === '1')
      writeFileSync(goldenFile, `${JSON.stringify(actual, null, 2)}\n`);
    const expected: unknown = JSON.parse(readFileSync(goldenFile, 'utf8'));
    expect(actual).toEqual(expected);
  });

  it('covers every characterised scenario', () => {
    const golden = JSON.parse(readFileSync(goldenFile, 'utf8')) as Record<
      string,
      { paye: string; napsa: string }
    >;
    expect(Object.keys(golden).sort()).toEqual(
      Object.keys(referenceCases).sort(),
    );
    expect(golden['paye-refund-after-overpayment']!.paye.startsWith('-')).toBe(
      true,
    );
    expect(golden['napsa-cap-hit']!.napsa).toBe('1708.20');
  });
});
