import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PayrollComparison } from './PayrollComparison';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

// Fictional people and amounts.
const comparison = {
  id: 'cmp-1',
  fileName: 'old-payroll.xlsx',
  revision: 1,
  expired: false,
  expiresAt: '2026-02-28T00:00:00Z',
  state: { sheet: 0, headerRow: 0, columns: { employeeNumber: 0, netPay: 1 } },
  sheets: [{ index: 0, name: 'Sheet1', hidden: false }],
  headers: ['Man No', 'Net Pay'],
  fields: [
    { key: 'employeeNumber', label: 'Employee number' },
    { key: 'netPay', label: 'Net pay' },
  ],
  counts: {
    same: 4,
    different: 1,
    'only-in-file': 0,
    'only-in-zampayroll': 0,
    unreadable: 0,
  },
  compared: ['netPay'],
  totals: {
    netPay: { previous: '1000.50', current: '1000.00', difference: '-0.50' },
  },
  page: { matching: 1, offset: 0, limit: 100 },
  lines: [
    {
      status: 'different',
      rowNumber: 3,
      employeeNumber: 'F-002',
      name: 'Chanda Sample',
      problems: [],
      amounts: {
        netPay: { previous: '250.50', current: '250.00', difference: '-0.50' },
      },
    },
  ],
};

describe('previous-payroll comparison', () => {
  it('shows the latest comparison, people to check first, and the totals', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith('/comparisons'))
          return json({
            items: [{ id: 'cmp-1', fileName: 'old-payroll.xlsx' }],
          });
        return json(comparison);
      }),
    );
    render(
      <PayrollComparison base="/companies/c" csrf="t" runId="r" canPrepare />,
    );
    expect(await screen.findByText('Chanda Sample')).toBeTruthy();
    expect(screen.getByText(/Different: 1/)).toBeTruthy();
    expect(screen.getAllByText('−K 0.50').length).toBeGreaterThan(0);
    expect(
      urls.some((u) => u.includes('/comparisons/cmp-1?status=needs-attention')),
    ).toBe(true);
    fireEvent.change(screen.getByLabelText('Show'), {
      target: { value: 'all' },
    });
    await screen.findByText('Chanda Sample');
    expect(urls.at(-1)).toContain('status=all');
    expect(screen.getByLabelText('Previous payroll file')).toBeTruthy();
  });

  it('hides the upload from people who cannot prepare payroll', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ items: [] })),
    );
    render(
      <PayrollComparison
        base="/companies/c"
        csrf="t"
        runId="r"
        canPrepare={false}
      />,
    );
    await screen.findByText(/Upload the payroll your old system produced/);
    expect(screen.queryByLabelText('Previous payroll file')).toBeNull();
  });
});
