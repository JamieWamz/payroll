import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Leave } from './Leave';
import { MyLeave } from './MyLeave';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

// Fictional people and dates.
const request = {
  id: 'r-1',
  employeeId: 'e-1',
  employeeNumber: 'F-001',
  name: 'Mwila Fixture',
  leaveTypeId: 't-1',
  typeName: 'Annual leave',
  startsOn: '2026-03-02',
  endsOn: '2026-03-06',
  days: '5',
  reason: 'Family visit',
  status: 'pending',
  decisionNote: '',
  version: 1,
};

describe('my leave', () => {
  it('shows balances and sends a request', async () => {
    const posted: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posted.push({ url, body: JSON.parse(String(init.body)) });
          return json({ id: 'r-2', days: '1', version: 1 }, 201);
        }
        return json({
          year: 2026,
          types: [{ id: 't-1', name: 'Annual leave', paid: true }],
          balances: [
            {
              leaveTypeId: 't-1',
              code: 'ANNUAL',
              name: 'Annual leave',
              paid: true,
              entitlement: '24',
              accrued: '24',
              adjustments: '0',
              taken: '5',
              pending: '0',
              available: '19',
            },
          ],
          requests: [{ ...request, status: 'approved' }],
        });
      }),
    );
    render(<MyLeave base="/companies/c" csrf="t" />);
    expect(await screen.findByText('19 days')).toBeTruthy();
    expect(screen.getByText('Approved')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('First day'), {
      target: { value: '2026-04-07' },
    });
    fireEvent.click(screen.getByLabelText('Half a day'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ask for leave' }));
    });
    await settle();
    expect(posted).toEqual([
      {
        url: '/api/companies/c/me/leave/requests',
        body: {
          leaveTypeId: 't-1',
          startsOn: '2026-04-07',
          endsOn: '2026-04-07',
          halfDay: true,
          reason: '',
        },
      },
    ]);
    expect(await screen.findByText('Sent for approval: 1 day.')).toBeTruthy();
  });
});

describe('leave for approvers', () => {
  it('approves a waiting request and hides decisions from viewers', async () => {
    const posted: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posted.push(url);
          return json(null, 204);
        }
        if (url.includes('/leave-types')) return json({ items: [] });
        return json({ items: [request], total: 1 });
      }),
    );
    render(
      <Leave
        base="/companies/c"
        csrf="t"
        permissions={['leave.view', 'leave.approve']}
      />,
    );
    expect(await screen.findByText('Mwila Fixture')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    });
    await settle();
    expect(posted).toEqual(['/api/companies/c/leave-requests/r-1/decide']);
    cleanup();
    render(<Leave base="/companies/c" csrf="t" permissions={['leave.view']} />);
    expect(await screen.findByText('Mwila Fixture')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText('Waiting for approval')).toBeTruthy();
  });
});
