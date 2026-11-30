// "Explain this net pay": built only from a stored calculation outcome.
// No figures are recalculated in the browser and no rates are stated.
import type { Money, Outcome, Proration } from './payroll-types';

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

/** "Prorated: 18 of 30 calendar days", from the stored allocation only. */
export function prorationNote(
  proration: Proration | null | undefined,
  code: string,
  kind: 'earning' | 'deduction',
): string | undefined {
  const allocated = proration?.allocated.find(
    (a) => a.code === code && a.kind === kind,
  );
  if (!proration || !allocated?.prorated) return undefined;
  return `Prorated: ${allocated.coveredDays} of ${proration.basisDays} ${proration.method === 'working-days' ? 'working' : 'calendar'} days`;
}

export function explainNetPay(
  outcome: Outcome,
  proration?: Proration | null,
): NetPayExplanation {
  const lines = Array.isArray(outcome.breakdown) ? outcome.breakdown : [];
  const payeRefund = outcome.paye.amount.startsWith('-');
  const note = (code: string, kind: 'earning' | 'deduction') => {
    const text = prorationNote(proration, code, kind);
    return text ? { note: text } : {};
  };
  return {
    earnings: lines
      .filter((line) => line.kind === 'earning')
      .map((line) => ({
        label: componentLabel(line.code),
        amount: line.amount,
        ...note(line.code, 'earning'),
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
        // The API names these other_deduction; 'deduction' is kept for
        // older fixtures.
        .filter(
          (line) =>
            line.kind === 'other_deduction' || line.kind === 'deduction',
        )
        .map((line) => ({
          label: componentLabel(line.code),
          amount: line.amount,
          note: 'A fixed deduction set up for this person.',
          ...note(line.code, 'deduction'),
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
