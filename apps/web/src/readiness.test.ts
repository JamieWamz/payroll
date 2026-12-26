import { describe, expect, it } from 'vitest';
import type { Run, RunSummary } from './payroll-types';
import {
  nextOpenPeriod,
  primaryAction,
  readinessChecks,
  type OverviewData,
  type Period,
} from './readiness';
import { currency } from './payroll-types';

const all = () => true;
const only =
  (...allowed: string[]) =>
  (p: string) =>
    allowed.includes(p);
const money = (amount: string) => ({ amount, currency: 'ZMW', scale: 2 });
const period = (month: string, overrides: Partial<Period> = {}): Period => ({
  id: month,
  code: month,
  kind: 'regular',
  startsOn: `${month}-01`,
  endsOn: `${month}-28`,
  paymentDate: `${month}-28`,
  ...overrides,
});
const run = (
  month: string,
  status: Run['status'],
  cancelled = false,
): RunSummary => ({
  id: `run-${month}`,
  code: month,
  status,
  startsOn: `${month}-01`,
  endsOn: `${month}-28`,
  paymentDate: `${month}-28`,
  version: 1,
  configurationVersion: 'TEST',
  finalizedAt: status === 'finalized' ? '2025-01-31T10:00:00Z' : null,
  cancelledAt: cancelled ? '2025-01-20T10:00:00Z' : null,
  cancellationReason: cancelled ? 'Wrong month' : null,
  calculatedAt: null,
  approvedAt: null,
  createdAt: '2025-01-15T10:00:00Z',
  employeeCount: 1,
  totals: { netPay: money('1000.00') },
});
const overview = (overrides: Partial<OverviewData> = {}): OverviewData => ({
  counts: { employees: 14, missingSalaries: 0, verifiedRules: 1, periods: 2 },
  runs: [],
  latest: null,
  ...overrides,
});
const allReady = {
  steps: ['business', 'people', 'period', 'rules'].map((id) => ({
    id,
    title: id,
    complete: true,
  })),
};

describe('next open period', () => {
  it('ignores months before the latest payroll the overview lists', () => {
    // The overview lists recent runs only; January's run isn't in the list.
    const periods = ['01', '02', '03', '04', '05'].map((m) =>
      period(`2026-${m}`),
    );
    const recent = [run('2026-03', 'finalized'), run('2026-04', 'calculated')];
    expect(nextOpenPeriod(periods, recent)?.code).toBe('2026-05');
  });

  it('skips months that already have an active payroll, but not cancelled ones', () => {
    const periods = [
      period('2025-02'),
      period('2025-01'),
      period('2025-03', { kind: 'off_cycle' }),
    ];
    expect(nextOpenPeriod(periods, [run('2025-01', 'finalized')])?.code).toBe(
      '2025-02',
    );
    expect(nextOpenPeriod(periods, [run('2025-01', 'draft', true)])?.code).toBe(
      '2025-01',
    );
    expect(
      nextOpenPeriod(periods, [
        run('2025-01', 'finalized'),
        run('2025-02', 'draft'),
      ]),
    ).toBeUndefined();
  });
});

describe('readiness checks', () => {
  it('reports only real facts and offers a fix for each gap', () => {
    const checks = readinessChecks(
      overview({
        counts: {
          employees: 3,
          missingSalaries: 2,
          verifiedRules: 0,
          periods: 0,
        },
      }),
      { steps: [{ id: 'business', title: 'Your business', complete: false }] },
      undefined,
      all,
    );
    expect(checks.map((c) => [c.id, c.status, c.detail])).toEqual([
      ['business', 'todo', 'Add your TPIN, NAPSA and NHIMA numbers.'],
      ['people', 'todo', '2 people have no current salary.'],
      ['period', 'todo', 'No pay months yet.'],
      [
        'rules',
        'todo',
        'No verified statutory rules cover your pay schedule yet.',
      ],
    ]);
    expect(checks.map((c) => c.fix?.page)).toEqual([
      'Settings',
      'People',
      'Payroll periods',
      'Statutory rules',
    ]);
  });

  it('names allowances that still need a tax treatment (ADR 0038)', () => {
    const setup = {
      steps: allReady.steps.map((s) =>
        s.id === 'rules' ? { ...s, complete: false } : s,
      ),
      counts: { unclassified: 2 },
    };
    const rules = readinessChecks(
      overview(),
      setup,
      period('2026-12'),
      all,
    ).find((c) => c.id === 'rules');
    expect(rules).toMatchObject({
      status: 'todo',
      detail: '2 allowances need a PAYE, NAPSA and NHIMA treatment.',
      fix: { label: 'Review rules', page: 'Statutory rules' },
    });
  });

  it('omits the registrations check when setup data is unavailable to the role', () => {
    expect(
      readinessChecks(overview(), undefined, period('2025-02'), all).map(
        (c) => c.id,
      ),
    ).toEqual(['people', 'period', 'rules']);
  });

  it('never offers fixes the role cannot use', () => {
    const checks = readinessChecks(
      overview({
        counts: {
          employees: 0,
          missingSalaries: 0,
          verifiedRules: 0,
          periods: 0,
        },
      }),
      undefined,
      undefined,
      only('payroll.view'),
    );
    expect(checks.every((c) => !c.fix)).toBe(true);
  });
});

describe('primary action', () => {
  const open = period('2025-02');
  const checks = (data: OverviewData) =>
    readinessChecks(data, allReady, open, all);

  it('runs the next month when everything is ready', () => {
    const data = overview();
    expect(primaryAction(data, checks(data), open, all)).toEqual({
      label: 'Run February 2025 payroll',
      page: 'Payroll',
      detail: 'Paid on 28 February 2025.',
    });
  });

  it('continues an active payroll before anything else', () => {
    for (const [status, label] of [
      ['draft', 'Calculate January 2025 payroll'],
      ['calculated', 'Review January 2025 payroll'],
      ['approved', 'Finalize January 2025 payroll'],
    ] as const) {
      const data = overview({ latest: run('2025-01', status) });
      expect(primaryAction(data, checks(data), open, all).label).toBe(label);
    }
  });

  it('tells people without permission who acts next, with no button', () => {
    const data = overview({ latest: run('2025-01', 'approved') });
    expect(
      primaryAction(data, checks(data), open, only('payroll.view')),
    ).toEqual({
      label: 'January 2025 payroll is approved',
      detail: 'A Payroll Manager will finalize it.',
    });
  });

  it('sends owners to setup while checks are outstanding, with a real count', () => {
    const data = overview({
      counts: {
        employees: 0,
        missingSalaries: 0,
        verifiedRules: 1,
        periods: 1,
      },
    });
    const list = readinessChecks(data, allReady, open, all);
    expect(primaryAction(data, list, open, all)).toEqual({
      label: 'Finish setting up',
      page: 'Setup',
      detail: '3 of 4 ready.',
    });
  });

  it('asks for the next pay month when every month has a payroll', () => {
    const data = overview({ latest: run('2025-01', 'finalized') });
    expect(primaryAction(data, checks(data), undefined, all).label).toBe(
      'Add your next pay month',
    );
  });
});

describe('ZMW formatting', () => {
  it('formats kwacha consistently, including refunds', () => {
    expect(currency(money('71940.00'))).toBe('K 71,940.00');
    expect(currency(money('1234567.5'))).toBe('K 1,234,567.50');
    expect(currency(money('-120.00'))).toBe('−K 120.00');
    expect(currency(undefined)).toBe('—');
  });
});
