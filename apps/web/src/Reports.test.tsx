import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Reports } from './Reports';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const run = {
  id: 'run-1',
  code: 'JAN-2026',
  status: 'finalized',
  startsOn: '2026-01-01',
  endsOn: '2026-01-31',
  paymentDate: '2026-01-31',
  version: 4,
};
const money = (amount: string) => ({ amount, currency: 'ZMW', scale: 2 });

function stubApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = String(url).endsWith('/payroll-runs/run-1')
        ? {
            ...run,
            employees: [],
            totals: Object.fromEntries(
              [
                'grossPay',
                'netPay',
                'employerContributions',
                'employerCost',
              ].map((key) => [key, money('0.00')]),
            ),
          }
        : { items: [run] };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
}

const reportsOnly = ['company.view', 'payroll.view', 'reports.view'];

describe('Reports payment files (P12)', () => {
  it('hides payment files from someone without payments.export', async () => {
    stubApi();
    render(<Reports base="/companies/c" csrf="t" permissions={reportsOnly} />);
    expect(await screen.findByText('Payroll register')).toBeTruthy();
    expect(screen.getByText('PAYE schedule')).toBeTruthy();
    // The report row, not the metric of the same name.
    expect(screen.getByRole('cell', { name: 'Employer cost' })).toBeTruthy();
    expect(screen.queryByText('Payment schedule')).toBeNull();
    expect(screen.queryByText('Payment instructions')).toBeNull();
  });

  it('offers the payment schedule and instructions with payments.export', async () => {
    stubApi();
    render(
      <Reports
        base="/companies/c"
        csrf="t"
        permissions={[...reportsOnly, 'payments.export']}
      />,
    );
    expect(await screen.findByText('Payment schedule')).toBeTruthy();
    expect(screen.getByText('Payment instructions')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Excel' })).toBeTruthy();
  });
});
