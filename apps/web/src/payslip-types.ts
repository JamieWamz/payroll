// Types and formatting for the employee's own payslips (GET /me/payslips).
// Figures come from the API as decimal strings; nothing is recalculated.
import { currency } from './payroll-types';

export interface PayslipSummary {
  id: string;
  periodStartsOn: string;
  periodEndsOn: string;
  paymentDate: string;
  grossPay: string;
  totalDeductions: string;
  netPay: string;
}

export interface PayslipLine {
  code: string;
  amount: string;
}

export interface Payslip extends PayslipSummary {
  companyName: string;
  employee: { name: string; employeeNumber: string; positionTitle: string };
  earnings: PayslipLine[];
  allowances: PayslipLine[];
  statutoryDeductions: PayslipLine[];
  otherDeductions: PayslipLine[];
  taxableIncome: string;
  rulesVersion: string;
  calculationVersion: string;
}

/** "K 12,500.00" from an API decimal string. */
export const zmw = (amount: string) =>
  currency({ amount, currency: 'ZMW', scale: 2 });

/** "− K 525.00" for a deduction; a refund (negative) reads "+ K 120.00". */
export const deduction = (amount: string) =>
  amount.startsWith('-') ? `+ ${zmw(amount.slice(1))}` : `− ${zmw(amount)}`;

const statutoryLabels: Readonly<Record<string, string>> = {
  PAYE: 'PAYE (income tax)',
  NAPSA: 'NAPSA (pension)',
  NHIMA: 'NHIMA (health insurance)',
};

export const statutoryLabel = (code: string, amount: string) =>
  code === 'PAYE' && amount.startsWith('-')
    ? 'PAYE refund (income tax)'
    : (statutoryLabels[code] ?? code);

/** Payslips grouped by the year they were paid, newest first. */
export function byYear(items: readonly PayslipSummary[]) {
  const groups: { year: string; items: PayslipSummary[] }[] = [];
  for (const item of items) {
    const year = item.paymentDate.slice(0, 4);
    const group = groups.find((entry) => entry.year === year);
    if (group) group.items.push(item);
    else groups.push({ year, items: [item] });
  }
  return groups;
}
