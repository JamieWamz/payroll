import { describe, expect, it } from 'vitest';

import { zambianMonthlyPayrollCalculator } from '../src/modules/payroll/calculation/zambian-monthly-calculator.js';
import type { CompensationComponentSnapshot } from '../src/modules/payroll/calculation/types.js';
import { DomainError } from '../src/shared/domain/domain-error.js';
import type { Money } from '../src/shared/domain/money.js';
import {
  calculatorInput,
  component,
  testCalculatorParameters,
  zmwMoney,
  type CalculatorCase,
} from './helpers/calculator-input.js';

/**
 * Property-based tests for the pure calculator, driven by a small seeded
 * generator (no extra dependency). Every rate, band and cap comes from the
 * synthetic TEST configuration; a failing case prints its seed and index so
 * it can be replayed with PROPERTY_SEED.
 */
const seeds = process.env.PROPERTY_SEED
  ? [Number(process.env.PROPERTY_SEED)]
  : [20261210, 1, 77, 4242];
const casesPerSeed = 400;

/** mulberry32: tiny deterministic PRNG. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) =>
    min + Math.floor(next() * (max - min + 1));
  /** Minor units, biased towards small values and exact band edges. */
  const minor = (maxKwacha: number): bigint => {
    const roll = next();
    if (roll < 0.1) return 0n;
    if (roll < 0.25)
      return edges[int(0, edges.length - 1)]! + BigInt(int(-2, 2));
    const kwacha = roll < 0.6 ? int(0, 10_000) : int(0, maxKwacha);
    return BigInt(kwacha) * 100n + BigInt(int(0, 99));
  };
  return { next, int, minor };
}

const parameters = testCalculatorParameters as unknown as {
  napsa: Record<string, string | null>;
  nhima: Record<string, string | null>;
  paye: { bands: { ratePercent: string; upTo: string | null }[] };
};
const toMinor = (value: string) => {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
};
const basisPoints = (value: string) => toMinor(value);
const halfUp = (minorUnits: bigint, bp: bigint) =>
  (minorUnits * bp + 5_000n) / 10_000n;
const napsaRate = basisPoints(parameters.napsa['employeeRatePercent']!);
const napsaEmployerRate = basisPoints(parameters.napsa['employerRatePercent']!);
const napsaCap = toMinor(parameters.napsa['employeeMonthlyCap']!);
const napsaEmployerCap = toMinor(parameters.napsa['employerMonthlyCap']!);
const nhimaRate = basisPoints(parameters.nhima['employeeRatePercent']!);
const min = (a: bigint, b: bigint) => (a < b ? a : b);
/**
 * Amounts the generator favours, all read from the TEST configuration: each
 * bounded PAYE band's monthly upper limit and the earnings at which the
 * NAPSA employee cap is reached (cap ÷ rate).
 */
const edges: readonly bigint[] = [
  ...parameters.paye.bands
    .filter((band) => band.upTo !== null)
    .map((band) => toMinor(band.upTo!)),
  (napsaCap * 10_000n) / napsaRate,
];

/** Independent oracle for cumulative PAYE, written from ADR 0011. */
function oraclePaye(cumulative: bigint, month: number, before: bigint) {
  let lower = 0n;
  let tax = 0n;
  for (const band of parameters.paye.bands) {
    const upper =
      band.upTo === null ? cumulative : toMinor(band.upTo) * BigInt(month);
    if (cumulative > lower)
      tax += halfUp(
        min(cumulative, upper) - lower,
        basisPoints(band.ratePercent),
      );
    if (cumulative <= upper) break;
    lower = upper;
  }
  return tax - before;
}

interface GeneratedCase extends CalculatorCase {
  month: number;
  priorExceedsTarget: boolean;
}

function generateCase(random: ReturnType<typeof generator>): GeneratedCase {
  const month = random.int(1, 12);
  const compensation: CompensationComponentSnapshot[] = [
    component('BASE_SALARY', 'earning', zmwMoney(random.minor(150_000))),
  ];
  for (const code of ['HOUSING', 'TRANSPORT', 'MEAL'])
    if (random.next() < 0.4)
      compensation.push(
        component(code, 'earning', zmwMoney(random.minor(20_000))),
      );
  const deductions = random.int(0, 2);
  for (let index = 0; index < deductions; index++)
    compensation.push(
      component(`LOAN_${index}`, 'deduction', zmwMoney(random.minor(3_000))),
    );
  const taxableBefore = month === 1 ? 0n : random.minor(20_000 * (month - 1));
  // PAYE already deducted: usually the oracle's value for the earlier months,
  // sometimes more (a refund case) or less.
  const fairPaye = month === 1 ? 0n : oraclePaye(taxableBefore, month - 1, 0n);
  const payeBefore =
    random.next() < 0.7
      ? fairPaye
      : random.minor(Number(fairPaye / 100n) + 2_000);
  const napsaEarningsBefore = random.next() < 0.7 ? 0n : random.minor(40_000);
  const employeeTarget = min(halfUp(napsaEarningsBefore, napsaRate), napsaCap);
  const employerTarget = min(
    halfUp(napsaEarningsBefore, napsaEmployerRate),
    napsaEmployerCap,
  );
  const priorExceedsTarget = random.next() < 0.03;
  const extra = priorExceedsTarget
    ? BigInt(random.int(1, 500_000)) + napsaCap
    : 0n;
  return {
    month,
    priorExceedsTarget,
    compensation,
    context: {
      taxableIncomeBeforePeriod: zmwMoney(taxableBefore),
      payeBeforePeriod: zmwMoney(payeBefore),
      napsaEarningsBeforePeriod: zmwMoney(napsaEarningsBefore),
      napsaEmployeeContributionBeforePeriod: zmwMoney(employeeTarget + extra),
      napsaEmployerContributionBeforePeriod: zmwMoney(employerTarget),
    },
  };
}

type Outcome = ReturnType<typeof zambianMonthlyPayrollCalculator.calculate>;
type Result = { ok: true; outcome: Outcome } | { ok: false; rule: string };

function run(value: CalculatorCase): Result {
  try {
    return {
      ok: true,
      outcome: zambianMonthlyPayrollCalculator.calculate(
        calculatorInput(value),
      ),
    };
  } catch (error) {
    if (error instanceof DomainError)
      return { ok: false, rule: String(error.details?.rule) };
    throw error;
  }
}

function allCases() {
  const cases: { label: string; value: GeneratedCase; result: Result }[] = [];
  for (const seed of seeds) {
    const random = generator(seed);
    for (let index = 0; index < casesPerSeed; index++) {
      const value = generateCase(random);
      cases.push({
        label: `seed ${seed} case ${index}`,
        value,
        result: run(value),
      });
    }
  }
  return cases;
}

const cases = allCases();
const calculated = cases.filter(
  (c): c is typeof c & { result: { ok: true; outcome: Outcome } } =>
    c.result.ok,
);
const sumOf = (values: readonly { minorUnits: bigint }[]) =>
  values.reduce((total, value) => total + value.minorUnits, 0n);
const linesOf = (outcome: Outcome, kind: string) =>
  outcome.breakdown.filter((line) => line.kind === kind).map((l) => l.amount);

describe('calculator properties (seeded generator)', () => {
  it('exercises enough calculated, refund, capped and rejected cases', () => {
    expect(calculated.length).toBeGreaterThan(cases.length * 0.7);
    expect(calculated.some((c) => c.result.outcome.paye.minorUnits < 0n)).toBe(
      true,
    );
    expect(
      calculated.some((c) => c.result.outcome.napsa.minorUnits === napsaCap),
    ).toBe(true);
    expect(cases.some((c) => !c.result.ok)).toBe(true);
  });

  it('only rejects for an explicit rule: negative net pay or excess prior contributions', () => {
    for (const { label, value, result } of cases) {
      if (result.ok) {
        expect(value.priorExceedsTarget, label).toBe(false);
        continue;
      }
      if (value.priorExceedsTarget)
        expect(result.rule, label).toBe(
          'prior_contribution_exceeds_monthly_target',
        );
      else expect(result.rule, label).toBe('negative_net_pay');
    }
  });

  it('net = gross − PAYE − NAPSA − NHIMA − other deductions, never negative', () => {
    for (const { label, result } of calculated) {
      const o = result.outcome;
      expect(o.netPay.minorUnits, label).toBe(
        o.grossPay.minorUnits -
          o.paye.minorUnits -
          o.napsa.minorUnits -
          o.nhima.minorUnits -
          o.otherDeductions.minorUnits,
      );
      expect(o.netPay.minorUnits >= 0n, label).toBe(true);
    }
  });

  it('contributions are never negative and never exceed the configured caps', () => {
    for (const { label, value, result } of calculated) {
      const o = result.outcome;
      const employer = (code: string) =>
        o.employerContributions.find((c) => c.code === code)!.amount.minorUnits;
      const before = value.context!;
      for (const amount of [
        o.napsa.minorUnits,
        o.nhima.minorUnits,
        employer('NAPSA-EMPLOYER'),
        employer('NHIMA-EMPLOYER'),
      ])
        expect(amount >= 0n, label).toBe(true);
      expect(
        o.napsa.minorUnits +
          before.napsaEmployeeContributionBeforePeriod!.minorUnits <=
          napsaCap,
        label,
      ).toBe(true);
      expect(
        employer('NAPSA-EMPLOYER') +
          before.napsaEmployerContributionBeforePeriod!.minorUnits <=
          napsaEmployerCap,
        label,
      ).toBe(true);
    }
  });

  it('matches an independent oracle for PAYE, NAPSA and NHIMA', () => {
    for (const { label, value, result } of calculated) {
      const o = result.outcome;
      const ctx = value.context!;
      const amountOf = (codes: string[]) =>
        value.compensation
          .filter((c) => codes.includes(c.code))
          .reduce((s, c) => s + c.amount.minorUnits, 0n);
      const taxable = amountOf(['BASE_SALARY', 'HOUSING', 'TRANSPORT']);
      const napsaBase = taxable;
      const nhimaBase = amountOf(['BASE_SALARY']);
      expect(o.taxableIncome.minorUnits, label).toBe(taxable);
      expect(o.paye.minorUnits, label).toBe(
        oraclePaye(
          ctx.taxableIncomeBeforePeriod!.minorUnits + taxable,
          value.month,
          ctx.payeBeforePeriod!.minorUnits,
        ),
      );
      expect(o.napsa.minorUnits, label).toBe(
        min(
          halfUp(
            ctx.napsaEarningsBeforePeriod!.minorUnits + napsaBase,
            napsaRate,
          ),
          napsaCap,
        ) - ctx.napsaEmployeeContributionBeforePeriod!.minorUnits,
      );
      expect(o.nhima.minorUnits, label).toBe(halfUp(nhimaBase, nhimaRate));
    }
  });

  it('breakdown lines reconcile to every total', () => {
    for (const { label, result } of calculated) {
      const o = result.outcome;
      expect(sumOf(linesOf(o, 'earning')), label).toBe(o.grossPay.minorUnits);
      expect(sumOf(linesOf(o, 'statutory_deduction')), label).toBe(
        o.paye.minorUnits + o.napsa.minorUnits + o.nhima.minorUnits,
      );
      expect(sumOf(linesOf(o, 'other_deduction')), label).toBe(
        o.otherDeductions.minorUnits,
      );
      expect(sumOf(linesOf(o, 'employer_contribution')), label).toBe(
        sumOf(o.employerContributions.map((c) => c.amount)),
      );
    }
  });

  it('uses ZMW minor-unit integers only', () => {
    const isMoney = (value: unknown): value is Money =>
      !!value && typeof value === 'object' && 'minorUnits' in value;
    const visit = (value: unknown, label: string): void => {
      if (isMoney(value)) {
        expect(typeof value.minorUnits, label).toBe('bigint');
        expect(value.scale, label).toBe(2);
        expect(value.currency, label).toBe('ZMW');
        return;
      }
      expect(typeof value === 'number' && !Number.isInteger(value), label).toBe(
        false,
      );
      if (value && typeof value === 'object')
        Object.values(value).forEach((nested) => visit(nested, label));
    };
    for (const { label, result } of calculated) visit(result.outcome, label);
  });

  it('is deterministic for equal inputs', () => {
    for (const { label, value, result } of calculated.slice(0, 300)) {
      const again = run(structuredClone(value));
      expect(again, label).toEqual(result);
    }
  });

  it('never lowers net pay when basic salary rises by at least K1', () => {
    for (const { label, value, result } of calculated.slice(0, 400)) {
      const raised = {
        ...value,
        compensation: value.compensation.map((c) =>
          c.code === 'BASE_SALARY'
            ? { ...c, amount: zmwMoney(c.amount.minorUnits + 100n) }
            : c,
        ),
      };
      const after = run(raised);
      expect(after.ok, label).toBe(true);
      if (after.ok)
        expect(
          after.outcome.netPay.minorUnits >= result.outcome.netPay.minorUnits,
          label,
        ).toBe(true);
    }
  });
});
