import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MyDetails } from './MyDetails';
import type { OwnProfile, OwnRequest } from './profile-types';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const base = '/companies/c1';
const profile = (
  requests: OwnRequest[] = [],
  canSuggest = true,
): OwnProfile => ({
  linked: true,
  canSuggest,
  contact: {
    phone: '+260 970 000 001',
    personalEmail: '',
    address: '',
    town: 'Kafue',
    province: 'Lusaka',
  },
  nextOfKin: {
    kin1Name: '',
    kin1Relationship: '',
    kin1Phone: '',
    kin2Name: '',
    kin2Relationship: '',
    kin2Phone: '',
  },
  bank: {
    bankName: 'Fixture Bank',
    branchCode: '001',
    accountName: 'Chanda Banda',
    accountNumber: '•••• 2233',
  },
  requests,
});
const pendingBank: OwnRequest = {
  id: 'r1',
  section: 'bank',
  status: 'pending',
  proposed: {
    bankName: 'Second Fixture Bank',
    branchCode: '',
    accountName: 'Chanda Banda',
    accountNumber: '•••• 6677',
  },
  reviewNote: null,
  createdAt: '2026-12-08T08:00:00Z',
  decidedAt: null,
};

/** Answers by "METHOD path" in order; later answers replace earlier ones. */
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

describe('Your details', () => {
  it('shows the employee’s details with only the last four digits of the account', async () => {
    serve({ [`GET ${base}/me/profile`]: () => json(profile()) });
    render(<MyDetails base={base} csrf="t" />);
    const bank = await screen.findByRole('group', {
      name: 'Bank account for pay',
    });
    expect(within(bank).getByText('•••• 2233')).toBeInTheDocument();
    expect(
      screen.getByRole('group', { name: 'Contact details' }),
    ).toHaveTextContent('Kafue');
    expect(
      screen.getByRole('group', { name: 'Next of kin' }),
    ).toHaveTextContent('Not given');
  });

  it('sends a bank change for review, without prefilling the account number', async () => {
    let current = profile();
    const calls = serve({
      [`GET ${base}/me/profile`]: () => json(current),
      [`POST ${base}/me/profile/requests`]: () => {
        current = profile([pendingBank]);
        return json(pendingBank, 201);
      },
    });
    render(<MyDetails base={base} csrf="t" />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Suggest a change to your bank account',
      }),
    );
    const form = screen.getByRole('form', {
      name: 'Change your bank account',
    });
    const number = within(form).getByLabelText('Account number');
    expect(number).toHaveValue('');
    fireEvent.change(within(form).getByLabelText('Bank'), {
      target: { value: 'Second Fixture Bank' },
    });
    fireEvent.change(number, { target: { value: '5555666677' } });
    fireEvent.click(
      within(form).getByRole('button', { name: 'Send to HR for review' }),
    );
    expect(
      await screen.findByText(/Sent to HR\. You’ll get a notification/),
    ).toBeInTheDocument();
    const sent = calls.find(
      (call) => call.key === `POST ${base}/me/profile/requests`,
    );
    expect(sent?.body).toEqual({
      section: 'bank',
      proposed: {
        bankName: 'Second Fixture Bank',
        branchCode: '001',
        accountName: 'Chanda Banda',
        accountNumber: '5555666677',
      },
    });
    expect(screen.getByText('Waiting for HR review')).toBeInTheDocument();
  });

  it('lets the employee withdraw a pending change', async () => {
    let current = profile([pendingBank]);
    const calls = serve({
      [`GET ${base}/me/profile`]: () => json(current),
      [`POST ${base}/me/profile/requests/r1/withdraw`]: () => {
        current = profile();
        return json({ status: 'withdrawn' });
      },
    });
    render(<MyDetails base={base} csrf="t" />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Withdraw this change' }),
    );
    expect(
      await screen.findByRole('button', {
        name: 'Suggest a change to your bank account',
      }),
    ).toBeInTheDocument();
    expect(calls.map((call) => call.key)).toContain(
      `POST ${base}/me/profile/requests/r1/withdraw`,
    );
  });

  it('shows why the last change was not approved', async () => {
    serve({
      [`GET ${base}/me/profile`]: () =>
        json(
          profile([
            {
              ...pendingBank,
              section: 'contact',
              status: 'rejected',
              reviewNote: 'Please give your full address.',
            },
          ]),
        ),
    });
    render(<MyDetails base={base} csrf="t" />);
    expect(
      await screen.findByText('Your last change was not approved'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Please give your full address.'),
    ).toBeInTheDocument();
  });

  it('offers no changes to a former employee', async () => {
    serve({ [`GET ${base}/me/profile`]: () => json(profile([], false)) });
    render(<MyDetails base={base} csrf="t" />);
    expect(
      await screen.findByText('Ask HR if any of these need to change.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Suggest a change/ }),
    ).not.toBeInTheDocument();
  });
});
