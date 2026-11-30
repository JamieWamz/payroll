import { formatMoney, type Money } from '../../../shared/domain/money.js';
import type { PayrollCalculationOutcome } from '../calculation/types.js';
import { money, type PreparedInput } from './preparation.js';

/**
 * What an employee sees of their own finalized payslip. It is built only
 * from the run's immutable snapshots, so nothing is recalculated. It leaves
 * out employer contributions, employer cost and every identity field except
 * name, number and position (no NRC, TPIN, NAPSA, NHIMA or bank details).
 * Money is a decimal string; a PAYE refund keeps its minus sign.
 */
export interface EmployeePayslipLine {
  code: string;
  amount: string;
}

export interface EmployeePayslipSummary {
  id: string;
  periodStartsOn: string;
  periodEndsOn: string;
  paymentDate: string;
  grossPay: string;
  totalDeductions: string;
  netPay: string;
}

export interface EmployeePayslip extends EmployeePayslipSummary {
  companyName: string;
  employee: { name: string; employeeNumber: string; positionTitle: string };
  /** Basic salary. */
  earnings: EmployeePayslipLine[];
  /** Every other earning line (housing, transport, …). */
  allowances: EmployeePayslipLine[];
  /** PAYE, NAPSA and NHIMA: the employee's shares only. */
  statutoryDeductions: EmployeePayslipLine[];
  otherDeductions: EmployeePayslipLine[];
  taxableIncome: string;
  rulesVersion: string;
  calculationVersion: string;
}

const line = (code: string, amount: Readonly<Money>): EmployeePayslipLine => ({
  code,
  amount: formatMoney(amount),
});

export function toEmployeePayslip(
  id: string,
  input: PreparedInput,
  outcome: PayrollCalculationOutcome,
): EmployeePayslip {
  const earningLines = outcome.breakdown.filter(
    (entry) => entry.kind === 'earning',
  );
  const totalDeductions =
    outcome.paye.minorUnits +
    outcome.napsa.minorUnits +
    outcome.nhima.minorUnits +
    outcome.otherDeductions.minorUnits;
  return {
    id,
    periodStartsOn: input.period.startsOn,
    periodEndsOn: input.period.endsOn,
    paymentDate: input.period.paymentDate,
    companyName: input.identity.companyName,
    employee: {
      name: input.identity.name,
      employeeNumber: input.identity.employeeNumber,
      positionTitle: input.identity.positionTitle,
    },
    earnings: earningLines
      .filter((entry) => entry.code === 'BASE_SALARY')
      .map((entry) => line(entry.code, entry.amount)),
    allowances: earningLines
      .filter((entry) => entry.code !== 'BASE_SALARY')
      .map((entry) => line(entry.code, entry.amount)),
    statutoryDeductions: [
      line('PAYE', outcome.paye),
      line('NAPSA', outcome.napsa),
      line('NHIMA', outcome.nhima),
    ],
    otherDeductions: outcome.breakdown
      .filter((entry) => entry.kind === 'other_deduction')
      .map((entry) => line(entry.code, entry.amount)),
    grossPay: formatMoney(outcome.grossPay),
    taxableIncome: formatMoney(outcome.taxableIncome),
    totalDeductions: formatMoney(money(totalDeductions)),
    netPay: formatMoney(outcome.netPay),
    rulesVersion: String(outcome.statutoryConfigurationVersion),
    calculationVersion: String(outcome.calculationVersion),
  };
}

export function toEmployeePayslipSummary(
  payslip: EmployeePayslip,
): EmployeePayslipSummary {
  return {
    id: payslip.id,
    periodStartsOn: payslip.periodStartsOn,
    periodEndsOn: payslip.periodEndsOn,
    paymentDate: payslip.paymentDate,
    grossPay: payslip.grossPay,
    totalDeductions: payslip.totalDeductions,
    netPay: payslip.netPay,
  };
}
