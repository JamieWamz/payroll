import { describe, expect, it } from 'vitest';

import {
  summarizePayYears,
  toEmployeePayslip,
  toEmployeePayslipSummary,
} from '../src/modules/payroll/application/employee-payslip.js';
import {
  payrollPdf,
  payslipSections,
} from '../src/modules/payroll/application/documents.js';
import type { PreparedInput } from '../src/modules/payroll/application/preparation.js';
import type { PayrollCalculationOutcome } from '../src/modules/payroll/calculation/types.js';

const m = (minorUnits: bigint) => ({ currency: 'ZMW', minorUnits, scale: 2 });

// Fictional snapshot pieces; only the fields the payslip reads.
const input = {
  period: {
    periodId: 'p',
    startsOn: '2026-10-01',
    endsOn: '2026-10-31',
    paymentDate: '2026-10-28',
  },
  identity: {
    employeeNumber: 'TEL-007',
    name: 'Natasha Fixture',
    positionTitle: 'Bursar',
    companyName: 'Telos Fixture School',
    details: {
      nrc: '123456/78/1',
      tpin: '1234567890',
      accountNumber: '9990001112223',
    },
    employerDetails: { tpin: '2000000000' },
  },
} as unknown as PreparedInput;

const outcome = (paye: bigint) =>
  ({
    breakdown: [
      { code: 'BASE_SALARY', kind: 'earning', amount: m(1_000_000n) },
      { code: 'HOUSING_ALLOWANCE', kind: 'earning', amount: m(150_000n) },
      { code: 'PAYE', kind: 'statutory_deduction', amount: m(paye) },
      {
        code: 'NAPSA-EMPLOYEE',
        kind: 'statutory_deduction',
        amount: m(57_500n),
      },
      {
        code: 'NHIMA-EMPLOYEE',
        kind: 'statutory_deduction',
        amount: m(10_000n),
      },
      { code: 'STAFF_LOAN', kind: 'other_deduction', amount: m(20_000n) },
      {
        code: 'NAPSA-EMPLOYER',
        kind: 'employer_contribution',
        amount: m(57_511n),
      },
      {
        code: 'NHIMA-EMPLOYER',
        kind: 'employer_contribution',
        amount: m(10_011n),
      },
    ],
    employerContributions: [
      { code: 'NAPSA-EMPLOYER', amount: m(57_511n) },
      { code: 'NHIMA-EMPLOYER', amount: m(10_011n) },
    ],
    grossPay: m(1_150_000n),
    taxableIncome: m(1_150_000n),
    paye: m(paye),
    napsa: m(57_500n),
    nhima: m(10_000n),
    otherDeductions: m(20_000n),
    netPay: m(1_150_000n - paye - 57_500n - 10_000n - 20_000n),
    statutoryConfigurationVersion: 'TEST-2026',
    calculationVersion: 'ZAMBIA-MONTHLY-1',
  }) as unknown as PayrollCalculationOutcome;

describe('employee payslip view', () => {
  const payslip = toEmployeePayslip('line-1', input, outcome(250_000n));

  it('splits pay into salary, allowances, statutory and other deductions', () => {
    expect(payslip.earnings).toEqual([
      { code: 'BASE_SALARY', amount: '10000.00' },
    ]);
    expect(payslip.allowances).toEqual([
      { code: 'HOUSING_ALLOWANCE', amount: '1500.00' },
    ]);
    expect(payslip.statutoryDeductions).toEqual([
      { code: 'PAYE', amount: '2500.00' },
      { code: 'NAPSA', amount: '575.00' },
      { code: 'NHIMA', amount: '100.00' },
    ]);
    expect(payslip.otherDeductions).toEqual([
      { code: 'STAFF_LOAN', amount: '200.00' },
    ]);
    expect(payslip).toMatchObject({
      grossPay: '11500.00',
      totalDeductions: '3375.00',
      netPay: '8125.00',
      paymentDate: '2026-10-28',
      companyName: 'Telos Fixture School',
      employee: { name: 'Natasha Fixture', employeeNumber: 'TEL-007' },
    });
  });

  it('never carries employer contributions or sensitive identity fields', () => {
    const text = JSON.stringify(payslip);
    for (const hidden of [
      'EMPLOYER',
      '575.11',
      '100.11',
      '123456/78/1',
      '1234567890',
      '9990001112223',
      '2000000000',
    ])
      expect(text).not.toContain(hidden);
  });

  it('keeps the sign of a PAYE refund', () => {
    const refund = toEmployeePayslip('line-2', input, outcome(-12_000n));
    expect(refund.statutoryDeductions[0]).toEqual({
      code: 'PAYE',
      amount: '-120.00',
    });
    expect(toEmployeePayslipSummary(refund)).toEqual({
      id: 'line-2',
      periodStartsOn: '2026-10-01',
      periodEndsOn: '2026-10-31',
      paymentDate: '2026-10-28',
      grossPay: '11500.00',
      totalDeductions: '755.00',
      netPay: '10745.00',
    });
  });
});

describe('employee payslip PDF', () => {
  it('leaves employer contributions out of the employee’s copy', () => {
    expect(payslipSections('employee')).not.toContain('employer_contribution');
    expect(payslipSections('employer')).toContain('employer_contribution');
  });

  it('renders a PDF that is smaller than the employer’s copy of the same payslip', async () => {
    const entry = {
      input: {
        ...input,
        identity: {
          ...input.identity,
          employerDetails: { address: 'Plot 1, Fixture Road' },
        },
      } as unknown as PreparedInput,
      outcome: outcome(250_000n),
    };
    const employee = await payrollPdf('payslips', [entry], 'OCT-2026', {
      audience: 'employee',
    });
    const employer = await payrollPdf('payslips', [entry], 'OCT-2026');
    expect(employee.subarray(0, 5).toString()).toBe('%PDF-');
    expect(employee.length).toBeLessThan(employer.length);
  });
});

describe('tax-year summary', () => {
  const inYear = (startsOn: string) =>
    ({
      ...input,
      period: { ...input.period, startsOn },
    }) as PreparedInput;

  it('adds each tax year’s payslips exactly, newest year first', () => {
    const years = summarizePayYears([
      { input: inYear('2026-10-01'), outcome: outcome(250_000n) },
      { input: inYear('2026-09-01'), outcome: outcome(-12_000n) },
      // A December 2025 period paid in January still counts in 2025.
      { input: inYear('2025-12-01'), outcome: outcome(250_001n) },
    ]);
    expect(years).toEqual([
      {
        year: '2026',
        payslips: 2,
        grossPay: '23000.00',
        taxableIncome: '23000.00',
        paye: '2380.00',
        napsa: '1150.00',
        nhima: '200.00',
        otherDeductions: '400.00',
        netPay: '18870.00',
      },
      {
        year: '2025',
        payslips: 1,
        grossPay: '11500.00',
        taxableIncome: '11500.00',
        paye: '2500.01',
        napsa: '575.00',
        nhima: '100.00',
        otherDeductions: '200.00',
        netPay: '8124.99',
      },
    ]);
  });

  it('keeps a net PAYE refund negative and never shows employer amounts', () => {
    const [year] = summarizePayYears([{ input, outcome: outcome(-12_000n) }]);
    expect(year?.paye).toBe('-120.00');
    const text = JSON.stringify(year);
    expect(text).not.toContain('575.11');
    expect(text).not.toContain('100.11');
  });

  it('is empty before the first finalized payslip', () => {
    expect(summarizePayYears([])).toEqual([]);
  });
});
