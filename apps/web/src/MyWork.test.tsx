import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MyWork } from './MyWork';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const base = '/companies/c1';
const me = (status = 'active') => ({
  membershipId: 'm1',
  roles: ['employee'],
  permissions: ['self.payslips.view', 'self.profile.view'],
  employee: {
    id: 'e1',
    employeeNumber: 'TEL-007',
    givenName: 'Natasha',
    middleName: null,
    familyName: 'Mwila',
    status,
  },
});
const summary = (id: string, month: string, net: string) => ({
  id,
  periodStartsOn: `2026-${month}-01`,
  periodEndsOn: `2026-${month}-28`,
  paymentDate: `2026-${month}-28`,
  grossPay: '11500.00',
  totalDeductions: '3375.00',
  netPay: net,
});
const detail = {
  ...summary('p2', '02', '8125.00'),
  companyName: 'Telos Fixture School',
  employee: {
    name: 'Natasha Mwila',
    employeeNumber: 'TEL-007',
    positionTitle: 'Bursar',
  },
  earnings: [{ code: 'BASE_SALARY', amount: '10000.00' }],
  allowances: [{ code: 'HOUSING', amount: '1500.00' }],
  statutoryDeductions: [
    { code: 'PAYE', amount: '2500.00' },
    { code: 'NAPSA', amount: '575.00' },
    { code: 'NHIMA', amount: '100.00' },
  ],
  otherDeductions: [{ code: 'STAFF_LOAN', amount: '200.00' }],
  taxableIncome: '11500.00',
  rulesVersion: 'TEST-2026',
  calculationVersion: 'ZAMBIA-MONTHLY-1',
};

function serve(routes: Record<string, () => Response>) {
  const fetcher = vi.fn(async (url: string) => {
    const path = url.replace(/^\/api/, '');
    const route = routes[path];
    return route ? route() : json({ message: 'Not found' }, 404);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('My Work payslips', () => {
  it('leads with the latest net pay and lists payslips newest first', async () => {
    serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () =>
        json({
          items: [
            summary('p2', '02', '8125.00'),
            summary('p1', '01', '8000.00'),
          ],
        }),
    });
    render(<MyWork base={base} csrf="csrf" />);
    expect(
      await screen.findByRole('heading', {
        name: 'Your pay for February 2026',
      }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('K 8,125.00')[0]).toBeInTheDocument();
    expect(screen.getAllByText('K 11,500.00')[0]).toBeInTheDocument();
    expect(screen.getAllByText('− K 3,375.00')[0]).toBeInTheDocument();
    const list = screen.getByRole('list');
    const rows = within(list).getAllByRole('button');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('February 2026'),
      expect.stringContaining('January 2026'),
    ]);
  });

  it('says there are no payslips yet', async () => {
    serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () => json({ items: [] }),
    });
    render(<MyWork base={base} csrf="csrf" />);
    expect(
      await screen.findByRole('heading', { name: 'No payslips yet' }),
    ).toBeInTheDocument();
  });

  it('shows the error and tries again', async () => {
    let calls = 0;
    serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () =>
        ++calls === 1
          ? json({ message: 'Payslips are unavailable right now.' }, 503)
          : json({ items: [] }),
    });
    render(<MyWork base={base} csrf="csrf" />);
    expect(
      await screen.findByText('Payslips are unavailable right now.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { name: 'No payslips yet' }),
    ).toBeInTheDocument();
  });

  it('opens a payslip with no employer contributions, downloads it and goes back', async () => {
    const fetcher = serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () =>
        json({ items: [summary('p2', '02', '8125.00')] }),
      [`${base}/me/payslips/p2`]: () => json(detail),
      [`${base}/me/payslips/p2/pdf`]: () =>
        new Response(new Blob(['%PDF-'], { type: 'application/pdf' })),
    });
    const createObjectURL = vi.fn(() => 'blob:payslip');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL }));
    render(<MyWork base={base} csrf="csrf" />);
    fireEvent.click(
      await screen.findByRole('button', { name: /February 2026/ }),
    );
    expect(
      await screen.findByRole('heading', { name: 'February 2026 payslip' }),
    ).toHaveFocus();
    expect(screen.getByText('Basic salary')).toBeInTheDocument();
    expect(screen.getByText('Housing')).toBeInTheDocument();
    expect(screen.getByText('PAYE (income tax)')).toBeInTheDocument();
    expect(screen.getByText('Staff loan')).toBeInTheDocument();
    expect(screen.queryByText(/employer/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        `/api${base}/me/payslips/p2/pdf`,
        expect.anything(),
      ),
    );
    await waitFor(() => expect(createObjectURL).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: '← Back to payslips' }));
    expect(
      await screen.findByRole('heading', { name: 'Payslips' }),
    ).toBeInTheDocument();
  });

  it('tells a former employee their payslips are still here', async () => {
    serve({
      [`${base}/me`]: () => json(me('archived')),
      [`${base}/me/payslips`]: () => json({ items: [] }),
    });
    render(<MyWork base={base} csrf="csrf" />);
    expect(
      await screen.findByText(/Your employment here has ended/),
    ).toBeInTheDocument();
  });
});
