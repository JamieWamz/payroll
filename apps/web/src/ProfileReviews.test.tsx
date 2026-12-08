import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProfileReview, ProfileReviewQueue } from './ProfileReviews';
import type { RequestDetail } from './profile-types';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const base = '/companies/c1';
const item = {
  id: 'r1',
  section: 'bank' as const,
  status: 'pending' as const,
  createdAt: '2026-12-08T08:00:00Z',
  employee: { id: 'e1', employeeNumber: 'PR-001', name: 'Chanda Banda' },
};
const detail = (overrides: Partial<RequestDetail> = {}): RequestDetail => ({
  ...item,
  reviewNote: null,
  decidedAt: null,
  current: {
    bankName: 'Fixture Bank',
    branchCode: '001',
    accountName: 'Chanda Banda',
    accountNumber: '1111222233',
  },
  proposed: {
    bankName: 'Second Fixture Bank',
    branchCode: '001',
    accountName: 'Chanda Banda',
    accountNumber: '5555666677',
  },
  ownRequest: false,
  openRuns: 1,
  ...overrides,
});

function serve(routes: Record<string, (body?: unknown) => Response>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url.replace(/^\/api/, '')}`;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ key, body });
      const route = routes[key];
      return Promise.resolve(
        route ? route(body) : json({ message: 'Not found' }, 404),
      );
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Changes to review', () => {
  it('lists who asked for which change, and opens one', async () => {
    serve({
      [`GET ${base}/profile-requests?status=pending`]: () =>
        json({ items: [item] }),
    });
    const onOpen = vi.fn();
    render(<ProfileReviewQueue base={base} revision={0} onOpen={onOpen} />);
    const row = await screen.findByRole('button', {
      name: /Chanda Banda.*Bank account for pay/,
    });
    expect(screen.getByText('Changes to review (1)')).toBeInTheDocument();
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith('r1');
  });

  it('shows nothing when there is nothing to review', async () => {
    const calls = serve({
      [`GET ${base}/profile-requests?status=pending`]: () =>
        json({ items: [] }),
    });
    const { container } = render(
      <ProfileReviewQueue base={base} revision={0} onOpen={() => {}} />,
    );
    await vi.waitFor(() => expect(calls.length).toBe(1));
    expect(container).toBeEmptyDOMElement();
  });

  it('compares current and proposed values and warns about open payrolls', async () => {
    const calls = serve({
      [`GET ${base}/profile-requests/r1`]: () => json(detail()),
      [`POST ${base}/profile-requests/r1/approve`]: () =>
        json({ status: 'approved', openRuns: 1 }),
    });
    render(
      <ProfileReview base={base} csrf="t" requestId="r1" back={() => {}} />,
    );
    const table = await screen.findByRole('table', {
      name: 'Current and proposed bank account',
    });
    const number = within(table).getByRole('row', { name: /Account number/ });
    expect(number).toHaveTextContent('1111222233');
    expect(number).toHaveTextContent('5555666677 (changed)');
    expect(
      screen.getByText(/calculated but not finalized/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve change' }));
    expect(
      await screen.findByText(/Recalculate the open payroll/),
    ).toBeInTheDocument();
    expect(calls.map((call) => call.key)).toContain(
      `POST ${base}/profile-requests/r1/approve`,
    );
  });

  it('needs a reason before not approving', async () => {
    const calls = serve({
      [`GET ${base}/profile-requests/r1`]: () => json(detail()),
      [`POST ${base}/profile-requests/r1/reject`]: () =>
        json({ status: 'rejected', openRuns: 0 }),
    });
    render(
      <ProfileReview base={base} csrf="t" requestId="r1" back={() => {}} />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Don’t approve…' }),
    );
    const reason = screen.getByLabelText('Reason the employee will see');
    expect(reason).toBeRequired();
    fireEvent.change(reason, {
      target: { value: 'The account name does not match.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Don’t approve' }));
    expect(
      await screen.findByText(
        'Not approved. The employee can see your reason.',
      ),
    ).toBeInTheDocument();
    expect(
      calls.find(
        (call) => call.key === `POST ${base}/profile-requests/r1/reject`,
      )?.body,
    ).toEqual({ note: 'The account name does not match.' });
  });

  it('does not offer a decision on the reviewer’s own details', async () => {
    serve({
      [`GET ${base}/profile-requests/r1`]: () =>
        json(detail({ ownRequest: true })),
    });
    render(
      <ProfileReview base={base} csrf="t" requestId="r1" back={() => {}} />,
    );
    expect(
      await screen.findByText(/This change is to your own details/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Approve change' }),
    ).not.toBeInTheDocument();
  });
});
