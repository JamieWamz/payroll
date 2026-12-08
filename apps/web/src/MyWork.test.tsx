import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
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

/**
 * Serves mocked API responses and records each one. `settle()` waits until
 * every request made so far has been answered and rendered, then checks
 * again, because a rendered response can start the next request (/me, then
 * /me/payslips). Tests assert after it with plain getBy* queries, so they
 * no longer race a timeout when the machine is busy.
 */
function serve(routes: Record<string, () => Response>) {
  const answered: Promise<Response>[] = [];
  const fetcher = vi.fn((url: string) => {
    const path = url.replace(/^\/api/, '');
    // "Your details" (MyDetails.test.tsx) is out of scope here.
    const route =
      routes[path] ??
      (path === `${base}/me/profile`
        ? () => json({ linked: false })
        : undefined);
    const response = Promise.resolve(
      route ? route() : json({ message: 'Not found' }, 404),
    );
    answered.push(response);
    return response;
  });
  vi.stubGlobal('fetch', fetcher);
  const settle = async () => {
    let seen = -1;
    while (seen !== answered.length) {
      seen = answered.length;
      await act(async () => {
        await Promise.all(answered);
        // Let the body parsing and state updates after each response run.
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };
  return Object.assign(fetcher, { settle });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('My Work payslips', () => {
  it('leads with the latest net pay and lists payslips newest first', async () => {
    const api = serve({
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
    await api.settle();
    expect(
      screen.getByRole('heading', {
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
    const api = serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () => json({ items: [] }),
    });
    render(<MyWork base={base} csrf="csrf" />);
    await api.settle();
    expect(
      screen.getByRole('heading', { name: 'No payslips yet' }),
    ).toBeInTheDocument();
  });

  it('shows the error and tries again', async () => {
    let calls = 0;
    const api = serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () =>
        ++calls === 1
          ? json({ message: 'Payslips are unavailable right now.' }, 503)
          : json({ items: [] }),
    });
    render(<MyWork base={base} csrf="csrf" />);
    await api.settle();
    expect(
      screen.getByText('Payslips are unavailable right now.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await api.settle();
    expect(
      screen.getByRole('heading', { name: 'No payslips yet' }),
    ).toBeInTheDocument();
  });

  it('opens a payslip with no employer contributions, downloads it and goes back', async () => {
    const api = serve({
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
    await api.settle();
    fireEvent.click(screen.getByRole('button', { name: /February 2026/ }));
    await api.settle();
    expect(
      screen.getByRole('heading', { name: 'February 2026 payslip' }),
    ).toHaveFocus();
    expect(screen.getByText('Basic salary')).toBeInTheDocument();
    expect(screen.getByText('Housing')).toBeInTheDocument();
    expect(screen.getByText('PAYE (income tax)')).toBeInTheDocument();
    expect(screen.getByText('Staff loan')).toBeInTheDocument();
    expect(screen.queryByText(/employer/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await api.settle();
    expect(api).toHaveBeenCalledWith(
      `/api${base}/me/payslips/p2/pdf`,
      expect.anything(),
    );
    expect(createObjectURL).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Back to payslips' }));
    await api.settle();
    expect(
      screen.getByRole('heading', { name: 'Payslips' }),
    ).toBeInTheDocument();
  });

  it('tells a former employee their payslips are still here', async () => {
    const api = serve({
      [`${base}/me`]: () => json(me('archived')),
      [`${base}/me/payslips`]: () => json({ items: [] }),
    });
    render(<MyWork base={base} csrf="csrf" />);
    await api.settle();
    expect(
      screen.getByText(/Your employment here has ended/),
    ).toBeInTheDocument();
  });
});
