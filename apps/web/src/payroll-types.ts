export interface Money {
  amount: string;
  currency: string;
  scale: number;
}
export interface Run {
  id: string;
  code: string;
  status: 'draft' | 'calculated' | 'approved' | 'finalized';
  startsOn: string;
  endsOn: string;
  paymentDate: string;
  version: number;
  configurationVersion: string;
  finalizedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  /** Set when finalized payroll was reversed (ADR 0025). */
  reversedAt?: string | null;
  reversalReason?: string | null;
  calculatedAt: string | null;
  approvedAt: string | null;
  createdAt: string;
  /** 'off_cycle' is an additional payroll for one-off amounts (ADR 0024). */
  kind?: string;
  payrollPeriodId?: string;
}
export interface Outcome {
  grossPay: Money;
  taxableIncome: Money;
  paye: Money;
  napsa: Money;
  nhima: Money;
  otherDeductions: Money;
  netPay: Money;
  employerContributions: { code: string; amount: Money }[];
  breakdown: { code: string; kind: string; amount: Money }[];
}
/** How pay was allocated to a part month (ADR 0018), from the run snapshot. */
export interface Proration {
  method: 'calendar-days' | 'working-days';
  basisDays: number;
  allocated: {
    code: string;
    kind: 'earning' | 'deduction';
    coveredDays: number;
    prorated: boolean;
  }[];
}
export interface RunSummary extends Run {
  totals: Record<string, Money>;
  employeeCount: number;
}
export interface RunDetail extends RunSummary {
  previousRun: { id: string; startsOn: string } | null;
  page: {
    offset: number;
    limit: number;
    search: string;
    sort: 'name' | 'number' | 'net-pay';
    matching: number;
  };
  employees: {
    id: string;
    identity: {
      name: string;
      employeeNumber: string;
      positionTitle?: string | null;
    } | null;
    outcome: Outcome | null;
    proration?: Proration | null;
    /** Net pay in the previous finalized run; null if not in it. */
    previousNetPay?: Money | null;
  }[];
}
export interface Employee {
  id: string;
  employeeNumber: string;
  givenName: string;
  familyName: string;
  status: string;
  version: number;
  employments: Employment[];
}
export interface Employment {
  id: string;
  positionTitle: string;
  startsOn: string;
  endsOn: string | null;
  version: number;
}
/** One ZMW format everywhere: "K 12,500.00"; negatives (refunds) "−K 120.00". */
export function currency(value: Money | undefined) {
  if (!value) return '—';
  const negative = value.amount.startsWith('-');
  const [whole, fraction = '00'] = value.amount.replace(/^-/, '').split('.');
  return `${negative ? '−' : ''}K ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0')}`;
}
export function date(value: string) {
  return new Intl.DateTimeFormat('en-ZM', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Africa/Lusaka',
  }).format(new Date(value.length === 10 ? `${value}T12:00:00Z` : value));
}
