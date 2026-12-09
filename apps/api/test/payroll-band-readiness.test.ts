import { describe, expect, it } from 'vitest';

import { zambianMonthlyPayrollCalculator } from '../src/modules/payroll/calculation/zambian-monthly-calculator.js';
import {
  calculatorInput,
  component,
  testCalculatorParameters,
} from './helpers/calculator-input.js';

/**
 * Readiness for new PAYE bands (S4). The 2027 Budget proposes a 39.5% band,
 * not yet enacted, so nothing here is a 2027 rate: the extra band below is a
 * fictional test value. It proves a verified configuration with another band
 * and a rate with a decimal needs no code change.
 */
describe('a configuration with an extra top band', () => {
  type Bands = { upTo: string | null; ratePercent: string }[];
  const parameters = testCalculatorParameters as unknown as {
    paye: { bands: Bands };
  };
  const bands = parameters.paye.bands;
  const extended = structuredClone(parameters);
  const top = bands.at(-1)!;
  extended.paye.bands = [
    ...bands.slice(0, -1),
    { upTo: '37000.00', ratePercent: top.ratePercent },
    { upTo: null, ratePercent: '39.5' },
  ];
  const salary = [component('BASE_SALARY', 'earning', '40000.00')];

  it('taxes only the income above the new threshold at the new rate', () => {
    const base = zambianMonthlyPayrollCalculator.calculate(
      calculatorInput({ compensation: salary }),
    );
    const input = calculatorInput({ compensation: salary });
    const withBand = zambianMonthlyPayrollCalculator.calculate({
      ...input,
      statutoryConfiguration: {
        ...input.statutoryConfiguration,
        parameters: extended,
      },
    });
    // 3,000.00 above the threshold, at 39.5% instead of the previous top rate.
    const previousRate = Number(top.ratePercent);
    const expectedExtraNgwee = BigInt(
      Math.round((300000 * (39.5 - previousRate)) / 100),
    );
    expect(withBand.paye.minorUnits - base.paye.minorUnits).toBe(
      expectedExtraNgwee,
    );
  });

  it('leaves pay at or below the new threshold unchanged', () => {
    const at = [component('BASE_SALARY', 'earning', '37000.00')];
    const input = calculatorInput({ compensation: at });
    expect(
      zambianMonthlyPayrollCalculator.calculate({
        ...input,
        statutoryConfiguration: {
          ...input.statutoryConfiguration,
          parameters: extended,
        },
      }).paye.minorUnits,
    ).toBe(zambianMonthlyPayrollCalculator.calculate(input).paye.minorUnits);
  });
});
