// Overview readiness: one primary action and a checklist, derived only from
// facts the API returns (docs/archive/ui-redesign.md §1.5, §6.1). Never a percentage.
import type { Run, RunSummary } from './payroll-types';

export interface OverviewData {
  counts: {
    employees: number;
    missingSalaries: number;
    verifiedRules: number;
    periods: number;
  };
  runs: Run[];
  latest: RunSummary | null;
}

export interface SetupData {
  steps: { id: string; title: string; complete: boolean }[];
  /** Allowances people get that no verified rules give a treatment (ADR 0038). */
  counts?: { unclassified?: number };
}

export interface Period {
  id: string;
  code: string;
  kind: string;
  startsOn: string;
  endsOn: string;
  paymentDate: string;
}

export type Destination =
  | 'Setup'
  | 'People'
  | 'Payroll'
  | 'Payroll periods'
  | 'Statutory rules'
  | 'Settings';

export interface PrimaryAction {
  /** Button text, or a status line when the user can't act. */
  label: string;
  page?: Destination;
  /** Plain context shown with the action. */
  detail: string;
}

export type CheckStatus = 'ready' | 'todo';

export interface ReadinessCheck {
  id: 'business' | 'people' | 'period' | 'rules';
  label: string;
  status: CheckStatus;
  detail: string;
  fix?: { label: string; page: Destination };
}

export const monthName = (iso: string) => {
  const [year, month] = iso.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, 1)));
};

export const longDate = (iso: string) => {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number) as [
    number,
    number,
    number,
  ];
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)));
};

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

/** The earliest regular period with no active (uncancelled) run. */
export function nextOpenPeriod(
  periods: readonly Period[],
  runs: readonly Run[],
): Period | undefined {
  const active = runs.filter((r) => !r.cancelledAt);
  const taken = new Set(active.map((r) => `${r.startsOn}:${r.endsOn}`));
  // Payroll months go in order (PAYE needs every earlier month), and the
  // overview lists only recent runs, so months before the latest run are
  // never "open" even when their run isn't in the list.
  const latest = active.reduce(
    (max, r) => (r.startsOn > max ? r.startsOn : max),
    '',
  );
  return [...periods]
    .filter(
      (p) =>
        p.kind === 'regular' &&
        p.startsOn > latest &&
        !taken.has(`${p.startsOn}:${p.endsOn}`),
    )
    .sort((a, b) => a.startsOn.localeCompare(b.startsOn))[0];
}

export function readinessChecks(
  overview: OverviewData,
  setup: SetupData | undefined,
  open: Period | undefined,
  can: (permission: string) => boolean,
): ReadinessCheck[] {
  const step = (id: string) => setup?.steps.find((s) => s.id === id)?.complete;
  const checks: ReadinessCheck[] = [];
  const business = step('business');
  if (business !== undefined)
    checks.push({
      id: 'business',
      label: 'Employer registrations',
      status: business ? 'ready' : 'todo',
      detail: business
        ? 'TPIN, NAPSA and NHIMA numbers are saved.'
        : 'Add your TPIN, NAPSA and NHIMA numbers.',
      ...(business
        ? {}
        : { fix: { label: 'Add numbers', page: 'Settings' as const } }),
    });
  const { employees, missingSalaries } = overview.counts;
  const peopleReady = employees > 0 && missingSalaries === 0;
  checks.push({
    id: 'people',
    label: 'People and salaries',
    status: peopleReady ? 'ready' : 'todo',
    detail: !employees
      ? 'No employees yet.'
      : missingSalaries
        ? `${people(missingSalaries)} ${missingSalaries === 1 ? 'has' : 'have'} no current salary.`
        : `${people(employees)}, each with a current salary.`,
    ...(peopleReady || !can('employee.view')
      ? {}
      : {
          fix: {
            label: employees ? 'Review salaries' : 'Add people',
            page: 'People' as const,
          },
        }),
  });
  checks.push({
    id: 'period',
    label: 'Pay schedule',
    status: open ? 'ready' : 'todo',
    detail: open
      ? `${monthName(open.startsOn)} is set up, paid on ${longDate(open.paymentDate)}.`
      : overview.counts.periods
        ? 'Every saved month already has a payroll. Add the next month.'
        : 'No pay months yet.',
    ...(open || !can('payroll.create')
      ? {}
      : {
          fix: { label: 'Add a pay month', page: 'Payroll periods' as const },
        }),
  });
  const rulesReady = step('rules') ?? overview.counts.verifiedRules > 0;
  const unclassified = setup?.counts?.unclassified ?? 0;
  checks.push({
    id: 'rules',
    label: 'Statutory rules',
    status: rulesReady ? 'ready' : 'todo',
    detail: rulesReady
      ? 'Verified PAYE, NAPSA and NHIMA rules cover your pay schedule.'
      : unclassified > 0 && overview.counts.verifiedRules > 0
        ? `${unclassified} ${unclassified === 1 ? 'allowance needs' : 'allowances need'} a PAYE, NAPSA and NHIMA treatment.`
        : 'No verified statutory rules cover your pay schedule yet.',
    ...(rulesReady || !can('statutory.view')
      ? {}
      : { fix: { label: 'Review rules', page: 'Statutory rules' as const } }),
  });
  return checks;
}

/** One obvious next step, chosen from real state (docs/archive/ui-redesign.md §6.1). */
export function primaryAction(
  overview: OverviewData,
  checks: readonly ReadinessCheck[],
  open: Period | undefined,
  can: (permission: string) => boolean,
): PrimaryAction {
  const latest = overview.latest;
  const active = latest && !latest.cancelledAt ? latest : null;
  const month = (run: { startsOn: string }) => monthName(run.startsOn);
  if (active?.status === 'draft')
    return can('payroll.create')
      ? {
          label: `Calculate ${month(active)} payroll`,
          page: 'Payroll',
          detail: `${people(active.employeeCount)} selected.`,
        }
      : {
          label: `${month(active)} payroll is being prepared`,
          detail: 'A Payroll Manager will calculate it.',
        };
  if (active?.status === 'calculated')
    return can('payroll.approve')
      ? {
          label: `Review ${month(active)} payroll`,
          page: 'Payroll',
          detail: 'Check the amounts, then approve.',
        }
      : {
          label: `${month(active)} payroll is waiting for review`,
          detail: 'A Payroll Manager will approve it.',
        };
  if (active?.status === 'approved')
    return can('payroll.finalize')
      ? {
          label: `Finalize ${month(active)} payroll`,
          page: 'Payroll',
          detail: 'Approved and ready to lock.',
        }
      : {
          label: `${month(active)} payroll is approved`,
          detail: 'A Payroll Manager will finalize it.',
        };
  const todo = checks.filter((c) => c.status === 'todo');
  if (todo.length && can('company.edit'))
    return {
      label: 'Finish setting up',
      page: 'Setup',
      detail: `${checks.length - todo.length} of ${checks.length} ready.`,
    };
  if (open)
    return can('payroll.create')
      ? {
          label: `Run ${monthName(open.startsOn)} payroll`,
          page: 'Payroll',
          detail: `Paid on ${longDate(open.paymentDate)}.`,
        }
      : {
          label: `${monthName(open.startsOn)} payroll has not started`,
          detail: 'A Payroll Manager will start it.',
        };
  return can('payroll.create')
    ? {
        label: 'Add your next pay month',
        page: 'Payroll periods',
        detail: 'Every saved month already has a payroll.',
      }
    : {
        label: 'Nothing to do right now',
        detail: 'There is no open pay month.',
      };
}
