import type {
  CalculationVersion,
  CompensationComponentSnapshot,
  ConfigurationVersion,
  PayrollCalculationInput,
  PayrollCalculationOutcome,
  RoundingPolicyIdentifier,
} from '../../src/modules/payroll/calculation/types.js';
import type { DeepReadonly } from '../../src/shared/domain/deep-readonly.js';
import { parseLocalDate } from '../../src/shared/domain/local-date.js';
import {
  formatMoney,
  moneyFromMinorUnits,
  parseCurrencyCode,
  parseDecimalMoney,
  type Money,
} from '../../src/shared/domain/money.js';
import { testStatutoryConfiguration } from './test-statutory-configuration.js';

/**
 * Builds pure calculator inputs from the synthetic TEST statutory
 * configuration. Only component treatments (classifications, not rates) are
 * added for the fictional allowance codes used by tests.
 */
const zmw = parseCurrencyCode('ZMW');

export const testCalculatorParameters = (() => {
  const parameters = structuredClone(
    testStatutoryConfiguration('TEST-2026', '2026').parameters,
  ) as Record<string, unknown> & {
    componentTreatments: Record<string, unknown>;
  };
  parameters.componentTreatments = {
    ...parameters.componentTreatments,
    HOUSING: { paye: 'taxable', napsa: 'included', nhima: 'excluded' },
    TRANSPORT: { paye: 'taxable', napsa: 'included', nhima: 'excluded' },
    MEAL: { paye: 'exempt', napsa: 'excluded', nhima: 'excluded' },
  };
  return parameters;
})();

export const zmwMoney = (minorUnits: bigint): Money =>
  moneyFromMinorUnits(minorUnits, zmw, 2);
export const decimal = (value: string): Money =>
  parseDecimalMoney(value, zmw, 2);

let componentSequence = 0;
export function component(
  code: string,
  kind: 'earning' | 'deduction',
  amount: Money | string,
  id?: string,
): CompensationComponentSnapshot {
  componentSequence += 1;
  return {
    amount: typeof amount === 'string' ? decimal(amount) : amount,
    code,
    componentId: (id ??
      `c0000000-0000-4000-8000-${String(componentSequence).padStart(12, '0')}`) as CompensationComponentSnapshot['componentId'],
    effectivePeriod: { startsOn: parseLocalDate('2026-01-01') },
    kind,
  };
}

export interface CalculatorCase {
  compensation: readonly CompensationComponentSnapshot[];
  month?: number;
  context?: Partial<
    Record<keyof PayrollCalculationInput['statutoryContext'], Money>
  >;
}

export function calculatorInput(
  value: CalculatorCase,
): PayrollCalculationInput {
  const month = String(value.month ?? 1).padStart(2, '0');
  const lastDay = new Date(Date.UTC(2026, value.month ?? 1, 0))
    .toISOString()
    .slice(0, 10);
  const zero = zmwMoney(0n);
  return {
    calculationVersion: 'ZAMBIA-MONTHLY-1' as CalculationVersion,
    compensation: value.compensation,
    employee: {
      companyId:
        'a1000000-0000-4000-8000-000000000001' as PayrollCalculationInput['employee']['companyId'],
      employeeId:
        'a2000000-0000-4000-8000-000000000001' as PayrollCalculationInput['employee']['employeeId'],
    },
    employment: {
      effectivePeriod: { startsOn: parseLocalDate('2026-01-01') },
      employeeId:
        'a2000000-0000-4000-8000-000000000001' as PayrollCalculationInput['employment']['employeeId'],
      employmentId:
        'a3000000-0000-4000-8000-000000000001' as PayrollCalculationInput['employment']['employmentId'],
    },
    period: {
      endsOn: parseLocalDate(lastDay),
      paymentDate: parseLocalDate(lastDay),
      periodId:
        'a4000000-0000-4000-8000-000000000001' as PayrollCalculationInput['period']['periodId'],
      startsOn: parseLocalDate(`2026-${month}-01`),
    },
    roundingPolicy: 'ZMW-2DP-HALF-UP' as RoundingPolicyIdentifier,
    statutoryConfiguration: {
      configurationId:
        'a5000000-0000-4000-8000-000000000001' as PayrollCalculationInput['statutoryConfiguration']['configurationId'],
      effectivePeriod: {
        startsOn: parseLocalDate('2026-01-01'),
        endsOn: parseLocalDate('2026-12-31'),
      },
      parameters: testCalculatorParameters,
      sources: [],
      verificationStatus: 'verified',
      version: 'TEST-2026' as ConfigurationVersion,
    },
    statutoryContext: {
      napsaEmployeeContributionBeforePeriod: zero,
      napsaEmployerContributionBeforePeriod: zero,
      napsaEarningsBeforePeriod: zero,
      payeBeforePeriod: zero,
      taxableIncomeBeforePeriod: zero,
      ...value.context,
    },
  };
}

/** Plain JSON view of an outcome with money as decimal strings. */
export function outcomeView(outcome: DeepReadonly<PayrollCalculationOutcome>) {
  const m = (value: DeepReadonly<Money>) => formatMoney(value as Money);
  return {
    grossPay: m(outcome.grossPay),
    taxableIncome: m(outcome.taxableIncome),
    paye: m(outcome.paye),
    napsa: m(outcome.napsa),
    nhima: m(outcome.nhima),
    otherDeductions: m(outcome.otherDeductions),
    netPay: m(outcome.netPay),
    employerContributions: outcome.employerContributions.map((c) => ({
      code: c.code,
      amount: m(c.amount),
    })),
    breakdown: outcome.breakdown.map((line) => ({
      code: line.code,
      kind: line.kind,
      amount: m(line.amount),
    })),
  };
}
