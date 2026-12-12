import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MyDetailsPage, MyPayPage, MyWork } from './MyWork';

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

const years = [
  {
    year: '2026',
    payslips: 2,
    grossPay: '23000.00',
    taxableIncome: '23000.00',
    paye: '5000.00',
    napsa: '1150.00',
    nhima: '200.00',
    otherDeductions: '400.00',
    netPay: '16125.00',
  },
];

describe('My work home', () => {
  it('leads with the latest net pay and the tax year so far', async () => {
    const api = serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () =>
        json({
          items: [
            summary('p2', '02', '8125.00'),
            summary('p1', '01', '8000.00'),
          ],
          years,
        }),
    });
    render(<MyWork base={base} csrf="csrf" navigate={vi.fn()} />);
    await api.settle();
    expect(screen.getByText(/Hello, Natasha\./)).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Your pay for February 2026' }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('K 8,125.00')[0]).toBeInTheDocument();
    expect(screen.getAllByText('− K 3,375.00')[0]).toBeInTheDocument();
    const year = screen.getByRole('region', { name: /Tax year 2026/ });
    expect(within(year).getByText('PAYE (income tax)')).toBeInTheDocument();
    expect(within(year).getByText('K 5,000.00')).toBeInTheDocument();
    expect(within(year).getByText('K 16,125.00')).toBeInTheDocument();
    expect(
      within(year).getByText(/your 2 payslips so far/),
    ).toBeInTheDocument();
  });

  it('says there are no payslips yet', async () => {
    const api = serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () => json({ items: [], years: [] }),
    });
    render(<MyWork base={base} csrf="csrf" navigate={vi.fn()} />);
    await api.settle();
    expect(
      screen.getByRole('heading', { name: 'No payslips yet' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Tax year/ })).toBeNull();
  });

  it('shows the error and tries again', async () => {
    let calls = 0;
    const api = serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () =>
        ++calls === 1
          ? json({ message: 'Payslips are unavailable right now.' }, 503)
          : json({ items: [], years: [] }),
    });
    render(<MyWork base={base} csrf="csrf" navigate={vi.fn()} />);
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

  it('opens the latest payslip with no employer contributions, downloads it and goes back', async () => {
    const api = serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () =>
        json({ items: [summary('p2', '02', '8125.00')], years }),
      [`${base}/me/payslips/p2`]: () => json(detail),
      [`${base}/me/payslips/p2/pdf`]: () =>
        new Response(new Blob(['%PDF-'], { type: 'application/pdf' })),
    });
    const createObjectURL = vi.fn(() => 'blob:payslip');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL }));
    render(<MyWork base={base} csrf="csrf" navigate={vi.fn()} />);
    await api.settle();
    fireEvent.click(screen.getByRole('button', { name: 'View payslip' }));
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
      screen.getByRole('heading', { name: 'Your pay for February 2026' }),
    ).toBeInTheDocument();
  });

  it('lists what needs doing and links to the page where it is done', async () => {
    const navigate = vi.fn();
    const api = serve({
      [`${base}/me`]: () =>
        json({
          ...me(),
          permissions: [
            'self.payslips.view',
            'self.profile.view',
            'self.leave.request',
            'self.documents.view',
          ],
        }),
      [`${base}/me/payslips`]: () => json({ items: [], years: [] }),
      [`${base}/me/documents`]: () =>
        json({
          items: [
            {
              id: 'd1',
              title: 'Staff handbook',
              acknowledgementRequired: true,
              acknowledgedAt: null,
            },
          ],
        }),
      [`${base}/me/profile`]: () =>
        json({
          linked: true,
          canSuggest: true,
          contact: { phone: '0977000000' },
          nextOfKin: {},
          bank: {},
          requests: [
            {
              id: 'r1',
              section: 'next_of_kin',
              status: 'pending',
              proposed: {},
              reviewNote: null,
              createdAt: '2026-02-01T08:00:00Z',
              decidedAt: null,
            },
          ],
        }),
      [`${base}/me/leave`]: () =>
        json({
          year: 2026,
          types: [{ id: 't1', name: 'Annual leave', paid: true }],
          balances: [
            {
              leaveTypeId: 't1',
              code: 'ANNUAL',
              name: 'Annual leave',
              paid: true,
              entitlement: '24',
              accrued: null,
              adjustments: '0',
              taken: '2',
              pending: '3',
              available: '19',
            },
          ],
          requests: [
            {
              id: 'l1',
              employeeId: 'e1',
              employeeNumber: 'TEL-007',
              name: 'Natasha Mwila',
              leaveTypeId: 't1',
              typeName: 'Annual leave',
              startsOn: '2026-03-02',
              endsOn: '2026-03-04',
              days: '3',
              reason: '',
              status: 'pending',
              decisionNote: '',
              version: 1,
            },
          ],
        }),
    });
    render(<MyWork base={base} csrf="csrf" navigate={navigate} />);
    await api.settle();
    const tasks = within(
      screen.getByRole('region', { name: 'Things to do' }),
    ).getAllByRole('listitem');
    expect(
      tasks.map((task) => task.querySelector('strong')?.textContent),
    ).toEqual([
      'Read and confirm “Staff handbook”',
      'Add the bank account your pay goes to',
      'Your change to your next of kin is with HR',
      'Annual leave waiting for approval',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Open documents' }));
    expect(navigate).toHaveBeenLastCalledWith('My documents');
    fireEvent.click(screen.getByRole('button', { name: 'Add details' }));
    expect(navigate).toHaveBeenLastCalledWith('My details');

    const leave = screen.getByRole('region', { name: 'Leave in 2026' });
    expect(within(leave).getByText('Annual leave')).toBeInTheDocument();
    expect(within(leave).getByText('19 days')).toBeInTheDocument();
    fireEvent.click(
      within(leave).getByRole('button', { name: 'Ask for leave' }),
    );
    expect(navigate).toHaveBeenLastCalledWith('My leave');
  });

  it('says when nothing needs doing', async () => {
    const api = serve({
      [`${base}/me`]: () => json(me()),
      [`${base}/me/payslips`]: () => json({ items: [], years: [] }),
    });
    render(<MyWork base={base} csrf="csrf" navigate={vi.fn()} />);
    await api.settle();
    expect(screen.getByText('You’re up to date')).toBeInTheDocument();
  });

  it('tells a former employee their payslips are still here', async () => {
    const api = serve({
      [`${base}/me`]: () => json(me('archived')),
      [`${base}/me/payslips`]: () => json({ items: [], years: [] }),
    });
    render(<MyWork base={base} csrf="csrf" navigate={vi.fn()} />);
    await api.settle();
    expect(
      screen.getByText(/Your employment here has ended/),
    ).toBeInTheDocument();
  });
});

describe('My pay', () => {
  it('groups payslips by tax year under that year’s totals', async () => {
    const api = serve({
      [`${base}/me/payslips`]: () =>
        json({
          items: [
            summary('p2', '02', '8125.00'),
            summary('p1', '01', '8000.00'),
          ],
          years,
        }),
    });
    render(<MyPayPage base={base} csrf="csrf" />);
    await api.settle();
    const year = screen.getByRole('region', { name: 'Tax year 2026' });
    expect(within(year).getByText('2 payslips')).toBeInTheDocument();
    expect(within(year).getByText('K 16,125.00')).toBeInTheDocument();
    const rows = within(
      within(year).getByRole('list', { name: 'Payslips in 2026' }),
    ).getAllByRole('button');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('February 2026'),
      expect.stringContaining('January 2026'),
    ]);
    expect(
      within(year).getByRole('button', {
        name: 'Download 2026 summary (PDF)',
      }),
    ).toBeInTheDocument();
    fireEvent.click(rows[0]!);
    await api.settle();
    expect(api).toHaveBeenCalledWith(
      `/api${base}/me/payslips/p2`,
      expect.anything(),
    );
  });
});

describe('My details', () => {
  it('shows the job HR recorded, read-only', async () => {
    const api = serve({
      [`${base}/me`]: () =>
        json({
          ...me(),
          job: {
            positionTitle: 'Bursar',
            startsOn: '2024-02-01',
            endsOn: null,
          },
        }),
    });
    render(<MyDetailsPage base={base} csrf="csrf" />);
    await api.settle();
    const job = screen.getByRole('region', { name: 'Your job' });
    expect(within(job).getByText('TEL-007')).toBeInTheDocument();
    expect(within(job).getByText('Bursar')).toBeInTheDocument();
    expect(within(job).getByText('1 February 2024')).toBeInTheDocument();
    expect(within(job).queryByText('Ended')).toBeNull();
    expect(within(job).queryByRole('button')).toBeNull();
  });
});
