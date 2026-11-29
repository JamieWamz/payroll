// "Explain this net pay": built only from a stored calculation outcome.
// No figures are recalculated in the browser and no rates are stated.
import type { Money, Outcome } from './payroll-types';

export interface ExplainedLine {
  label: string;
  amount: Money;
  /** One plain sentence: what this line is. */
  note?: string;
}

export interface NetPayExplanation {
  earnings: ExplainedLine[];
  grossPay: Money;
  taxableIncome: Money;
  deductions: ExplainedLine[];
  netPay: Money;
  employer: ExplainedLine[];
  payeRefund: boolean;
}

const knownLabels: Readonly<Record<string, string>> = {
  BASE_SALARY: 'Basic salary',
  'NAPSA-EMPLOYER': 'NAPSA, employer share',
  'NHIMA-EMPLOYER': 'NHIMA, employer share',
};

/** "HOUSING_ALLOWANCE" → "Housing allowance". */
export function componentLabel(code: string): string {
  if (knownLabels[code]) return knownLabels[code];
  const words = code.toLowerCase().replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function explainNetPay(outcome: Outcome): NetPayExplanation {
  const lines = Array.isArray(outcome.breakdown) ? outcome.breakdown : [];
  const payeRefund = outcome.paye.amount.startsWith('-');
  return {
    earnings: lines
      .filter((line) => line.kind === 'earning')
      .map((line) => ({
        label: componentLabel(line.code),
        amount: line.amount,
      })),
    grossPay: outcome.grossPay,
    taxableIncome: outcome.taxableIncome,
    deductions: [
      {
        label: payeRefund ? 'PAYE refund (income tax)' : 'PAYE (income tax)',
        amount: outcome.paye,
        note: payeRefund
          ? 'Tax paid earlier this year was more than due, so it is returned.'
          : 'Income tax, worked out on taxable income for the year so far.',
      },
      {
        label: 'NAPSA (pension)',
        amount: outcome.napsa,
        note: "The employee's share of the national pension contribution.",
      },
      {
        label: 'NHIMA (health insurance)',
        amount: outcome.nhima,
        note: "The employee's share of national health insurance.",
      },
      ...lines
        .filter((line) => line.kind === 'deduction')
        .map((line) => ({
          label: componentLabel(line.code),
          amount: line.amount,
          note: 'A fixed deduction set up for this person.',
        })),
    ],
    netPay: outcome.netPay,
    employer: (Array.isArray(outcome.employerContributions)
      ? outcome.employerContributions
      : []
    ).map((line) => ({
      label: componentLabel(line.code),
      amount: line.amount,
    })),
    payeRefund,
  };
}
