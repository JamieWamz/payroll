import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { StrictMode } from 'react';
import type { Session } from './api';
import { installDialogStandIn } from './test/dialog';

const session: Session = {
  companies: [
    {
      id: 'company-a',
      code: 'a',
      name: 'Company Alpha',
      membershipId: 'member-a',
    },
    {
      id: 'company-b',
      code: 'b',
      name: 'Company Beta',
      membershipId: 'member-b',
    },
  ],
  csrfToken: 'test-csrf',
  user: {
    id: 'user',
    displayName: 'Payroll Owner',
    email: 'owner@example.com',
  },
};
/** An Owner's own access, as GET /companies/:id/me returns it. */
const ownerMe = {
  membershipId: 'member-a',
  roles: ['owner'],
  permissions: [
    'company.view',
    'company.edit',
    'employee.view',
    'employee.edit',
    'employee.invite',
    'compensation.view',
    'compensation.edit',
    'payroll.view',
    'payroll.create',
    'payroll.approve',
    'payroll.finalize',
    'payments.export',
    'reports.view',
    'statutory.view',
    'statutory.verify',
    'users.manage',
    'users.manage-admins',
    'self.profile.view',
  ],
  employee: null,
};
/** The bank payment templates list with nothing saved yet. */
const noBankTemplates = {
  banks: ['Example bank'],
  libraryBank: 'Any bank',
  formats: [],
  configurations: [],
  submissions: [],
};
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
// The workspace loads each screen with React.lazy. In a test the first load
// also compiles the module, which on a busy machine took longer than
// findBy*'s one-second wait (the test then failed and passed on rerun).
// Loading the screens once up front leaves each test waiting only on its
// own rendering and mocked responses.
beforeAll(async () => {
  await Promise.all([
    import('./Overview'),
    import('./Setup'),
    import('./Employees'),
    import('./Payroll'),
    import('./Reports'),
    import('./Settings'),
    import('./Team'),
    import('./Banking'),
    import('./exports'),
    import('./About'),
    import('./Notifications'),
    import('./AccountSecurity'),
    import('./MyWork'),
  ]);
}, 60_000);
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

/** Opens an area from the main navigation, then one of its section tabs. */
async function openSection(area: string, section: string) {
  const nav = await screen.findByRole('navigation', {
    name: 'Main navigation',
  });
  fireEvent.click(within(nav).getByRole('button', { name: area }));
  fireEvent.click(await screen.findByRole('button', { name: section }));
}

describe('authenticated payroll workspace', () => {
  it('saves a PAYE template using operator headings and explicit layout settings', async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/me')) return json(ownerMe);
      if (url.endsWith('/auth/session')) return json(session);
      if (url.endsWith('/payroll-overview'))
        return json({
          counts: {
            employees: 0,
            missingSalaries: 0,
            verifiedRules: 0,
            periods: 0,
          },
          runs: [],
          latest: null,
        });
      if (init.method === 'POST') return json({ id: 'template' }, 201);
      return json({ items: [], banks: [] });
    });
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    await openSection('Reports', 'Filings');
    fireEvent.click(
      await screen.findByText('PAYE export templates & reference guides'),
    );
    fireEvent.change(await screen.findByLabelText('Template name'), {
      target: { value: 'PAYE review layout' },
    });
    fireEvent.change(screen.getByLabelText(/Layout source/), {
      target: { value: 'Operator review copy' },
    });
    fireEvent.change(screen.getByLabelText('Delimiter'), {
      target: { value: ',' },
    });
    fireEvent.change(screen.getByLabelText('Include header row?'), {
      target: { value: 'yes' },
    });
    fireEvent.change(screen.getByLabelText('Column 1 heading'), {
      target: { value: 'TPIN' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Save template version' }),
    );
    expect(
      await screen.findByText(/Template version saved/),
    ).toBeInTheDocument();
    const write = fetcher.mock.calls.find(
      ([url, init]) => url.endsWith('/operations') && init.method === 'POST',
    );
    expect(JSON.parse(write![1].body as string)).toEqual({
      kind: 'export_template',
      settings: {
        name: 'PAYE review layout',
        sourceReference: 'Operator review copy',
        delimiter: ',',
        header: true,
        purpose: 'paye_return',
        columns: [
          { field: 'employeeTpin', header: 'TPIN' },
          { field: 'taxableIncome', header: 'Taxable income' },
          { field: 'paye', header: 'PAYE' },
        ],
      },
    });
  });

  it('submits preview rows in StrictMode and reports server validation failures without downloading', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/me')) return json(ownerMe);
      if (url.endsWith('/auth/session')) return json(session);
      if (url.endsWith('/payroll-overview'))
        return json({
          counts: {
            employees: 0,
            missingSalaries: 0,
            verifiedRules: 0,
            periods: 0,
          },
          runs: [],
          latest: null,
        });
      if (url.endsWith('/export-preview'))
        return json({ message: 'Account number is missing or invalid' }, 400);
      if (url.endsWith('/bank-payments')) return json(noBankTemplates);
      return json({
        items: [
          {
            id: 'template',
            kind: 'export_template',
            settings: {
              name: 'Salary review',
              purpose: 'salary_batch',
              bank: 'Example bank',
              columns: [
                { field: 'accountNumber', header: 'Account' },
                { field: 'netPay', header: 'Amount' },
                { field: 'reference', header: 'Reference' },
              ],
            },
          },
        ],
        banks: [{ name: 'Example bank', connectionStatus: 'not_connected' }],
      });
    });
    vi.stubGlobal('fetch', fetcher);
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await openSection('Reports', 'Bank');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Salary files' }),
    );
    await screen.findAllByRole('option', { name: 'Salary review' });
    fireEvent.change(screen.getByLabelText('Export template'), {
      target: { value: 'template' },
    });
    for (const [label, value] of [
      ['Account', 'bad'],
      ['Amount', '100.00'],
      ['Reference', 'PAY-1'],
    ]) {
      fireEvent.change(screen.getByLabelText(`Row 1 ${label}`), {
        target: { value },
      });
    }
    fireEvent.click(
      screen.getByRole('button', { name: 'Download CSV preview' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Account number is missing or invalid',
    );
    expect(fetcher).toHaveBeenCalledWith(
      '/api/companies/company-a/operations/export-preview',
      expect.objectContaining({
        body: JSON.stringify({
          templateId: 'template',
          rows: [
            { accountNumber: 'bad', netPay: '100.00', reference: 'PAY-1' },
          ],
        }),
        signal: expect.objectContaining({ aborted: false }),
      }),
    );
  });
  it('restores sessions without displaying invented payroll figures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/auth/session')
          ? json(session)
          : url.endsWith('/me')
            ? json(ownerMe)
            : json({
                counts: {
                  employees: 0,
                  missingSalaries: 0,
                  verifiedRules: 0,
                  periods: 0,
                },
                runs: [],
                latest: null,
              }),
      ),
    );
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: 'Overview' }),
    ).toBeInTheDocument();
    // No invented figures: nothing has been calculated or finalized yet.
    expect(
      await screen.findByText('No payroll has been finalized yet.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No verified statutory rules cover your pay schedule/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/K \d/)).not.toBeInTheDocument();
  });
  it('signs in through the actual auth contract and signs out with CSRF', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/me')) return json(ownerMe);
      if (url.endsWith('/auth/session'))
        return json({ message: 'Authentication required' }, 401);
      if (url.endsWith('/auth/login')) return json(session);
      if (url.endsWith('/payroll-overview'))
        return json({
          counts: {
            employees: 0,
            missingSalaries: 0,
            verifiedRules: 0,
            periods: 0,
          },
          runs: [],
          latest: null,
        });
      if (url.endsWith('/auth/logout'))
        return new Response(null, { status: 204 });
      return json({ items: [] });
    });
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Email address'), {
      target: { value: 'owner@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'A long private passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByRole('heading', { name: 'Overview' }),
    ).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/login',
      expect.objectContaining({
        credentials: 'same-origin',
        method: 'POST',
        body: JSON.stringify({
          email: 'owner@example.com',
          password: 'A long private passphrase',
        }),
      }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: /Account and settings/ }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(
      await screen.findByRole('heading', { name: 'Welcome back.' }),
    ).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/logout',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-csrf-token': 'test-csrf' }),
      }),
    );
  });
  it('keeps focus on the chosen page after the account sheet closes', async () => {
    const removeStandIn = installDialogStandIn();
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) =>
          url.endsWith('/auth/session')
            ? json(session)
            : url.endsWith('/me')
              ? json(ownerMe)
              : url.endsWith('/payroll-overview')
                ? json({
                    counts: {
                      employees: 0,
                      missingSalaries: 0,
                      verifiedRules: 0,
                      periods: 0,
                    },
                    runs: [],
                    latest: null,
                  })
                : url.endsWith('/auth/sessions')
                  ? json({ sessions: [] })
                  : json({ items: [] }),
        ),
      );
      render(<App />);
      const trigger = await screen.findByRole('button', {
        name: /Account and settings/,
      });
      const deliverClose = () =>
        act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      // Escape returns focus to the account button.
      trigger.focus();
      fireEvent.click(trigger);
      const choice = await screen.findByRole('button', {
        name: 'Password and sign-in',
      });
      choice.focus();
      fireEvent.keyDown(choice, { key: 'Escape' });
      await deliverClose();
      expect(trigger).toHaveFocus();
      // Choosing a page moves focus to its heading and leaves it there.
      fireEvent.click(trigger);
      const again = await screen.findByRole('button', {
        name: 'Password and sign-in',
      });
      again.focus();
      fireEvent.click(again);
      await deliverClose();
      expect(
        screen.getByRole('heading', { level: 1, name: 'Password and sign-in' }),
      ).toHaveFocus();
    } finally {
      removeStandIn();
    }
  });
  it('shows rejected login errors without opening company screens', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ message: 'Invalid credentials' }, 401)),
    );
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Email address'), {
      target: { value: 'owner@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'wrong-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid credentials',
    );
    expect(
      screen.queryByRole('navigation', { name: 'Main navigation' }),
    ).not.toBeInTheDocument();
  });
  it('creates employees and refreshes the company directory', async () => {
    let saved = false;
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/me')) return json(ownerMe);
      if (url.endsWith('/auth/session')) return json(session);
      if (url.endsWith('/payroll-overview'))
        return json({
          counts: {
            employees: 0,
            missingSalaries: 0,
            verifiedRules: 0,
            periods: 0,
          },
          runs: [],
          latest: null,
        });
      if (url.endsWith('/employees')) {
        saved = true;
        return json({ id: 'employee' }, 201);
      }
      if (url.endsWith('/employees/employee'))
        return json({
          id: 'employee',
          employeeNumber: 'EMP001',
          givenName: 'Jane',
          familyName: 'Banda',
          status: 'active',
          version: 1,
          employments: [],
        });
      if (url.includes('/employees?'))
        return json({
          items: saved
            ? [
                {
                  id: 'employee',
                  employeeNumber: 'EMP001',
                  givenName: 'Jane',
                  familyName: 'Banda',
                  status: 'active',
                },
              ]
            : [],
        });
      return json({ items: [], method: init.method });
    });
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /People/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add employee' }),
    );
    for (const [label, value] of [
      ['Employee number', 'EMP001'],
      ['First name', 'Jane'],
      ['Last name', 'Banda'],
      ['Job title', 'Accountant'],
      ['Employment start', '2026-09-01'],
    ]) {
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save employee' }));
    expect(await screen.findByText('Jane Banda')).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(
      '/api/companies/company-a/employees',
      expect.objectContaining({
        body: JSON.stringify({
          employeeNumber: 'EMP001',
          givenName: 'Jane',
          familyName: 'Banda',
          employment: { positionTitle: 'Accountant', startsOn: '2026-09-01' },
        }),
        headers: expect.objectContaining({ 'x-csrf-token': 'test-csrf' }),
      }),
    );
  });
  it('clears company data and ignores an old pending response on company switch', async () => {
    let finishOld: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/me')) return json(ownerMe);
        if (url.endsWith('/auth/session')) return json(session);
        if (url.endsWith('/payroll-overview'))
          return json({
            counts: {
              employees: 0,
              missingSalaries: 0,
              verifiedRules: 0,
              periods: 0,
            },
            runs: [],
            latest: null,
          });
        if (url.includes('company-a/employees'))
          return new Promise<Response>((resolve) => {
            finishOld = resolve;
          });
        if (url.includes('company-b/employees'))
          return json({
            items: [
              {
                id: 'b',
                employeeNumber: 'B1',
                givenName: 'Beta',
                familyName: 'Person',
                status: 'active',
              },
            ],
          });
        return json({ items: [] });
      }),
    );
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /People/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Add employee' }),
    );
    fireEvent.change(screen.getByLabelText('First name'), {
      target: { value: 'Unsaved Alpha' },
    });
    await waitFor(() => expect(finishOld).toBeDefined());
    fireEvent.change(screen.getByLabelText('Company'), {
      target: { value: 'company-b' },
    });
    expect(await screen.findByText('Beta Person')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add employee' }));
    expect(screen.getByLabelText('First name')).toHaveValue('');
    await act(async () => {
      finishOld?.(
        json({
          items: [
            {
              id: 'a',
              employeeNumber: 'A1',
              givenName: 'Alpha',
              familyName: 'Secret',
              status: 'active',
            },
          ],
        }),
      );
    });
    expect(screen.queryByText('Alpha Secret')).not.toBeInTheDocument();
    expect(screen.getByText('Beta Person')).toBeInTheDocument();
  });
  it('clears sensitive screens after a session expires', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/me')) return json(ownerMe);
        if (url.endsWith('/auth/session')) return json(session);
        if (url.endsWith('/payroll-overview'))
          return json({
            counts: {
              employees: 0,
              missingSalaries: 0,
              verifiedRules: 0,
              periods: 0,
            },
            runs: [],
            latest: null,
          });
        if (url.includes('/employees'))
          return json({ message: 'Authentication required' }, 401);
        return json({ items: [] });
      }),
    );
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /People/ }));
    expect(
      await screen.findByRole('heading', { name: 'Welcome back.' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Your session has expired',
    );
  });
  it('labels bank and TaxOnline export templates as unverified previews', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/auth/session')
          ? json(session)
          : url.endsWith('/me')
            ? json(ownerMe)
            : url.endsWith('/bank-payments')
              ? json(noBankTemplates)
              : url.endsWith('/payroll-overview')
                ? json({
                    counts: {
                      employees: 0,
                      missingSalaries: 0,
                      verifiedRules: 0,
                      periods: 0,
                    },
                    runs: [],
                    latest: null,
                  })
                : json({
                    items: [],
                    banks: [
                      {
                        name: 'Example bank',
                        connectionStatus: 'not_connected',
                      },
                    ],
                  }),
      ),
    );
    render(<App />);
    await openSection('Reports', 'Bank');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Salary files' }),
    );
    expect(await screen.findByText('Not connected')).toBeInTheDocument();
    expect(screen.getByText(/No funds can be sent/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Filings' }));
    fireEvent.click(
      await screen.findByText('PAYE export templates & reference guides'),
    );
    expect(screen.getByText(/not certified return files/)).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Column mapping' }),
    ).toBeInTheDocument();
  });
});

describe('employee self-service', () => {
  it('sends an Employee-only member to My Work with no company navigation', async () => {
    const employeePermissions = [
      'self.documents.view',
      'self.leave.request',
      'self.notifications.view',
      'self.payslips.view',
      'self.profile.view',
    ];
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/session')) return json(session);
      if (url.endsWith('/me'))
        return json({
          membershipId: 'member-a',
          roles: ['employee'],
          permissions: employeePermissions,
          employee: {
            id: 'employee-a',
            employeeNumber: 'SA-001',
            givenName: 'Alice',
            middleName: null,
            familyName: 'Fixture',
            status: 'active',
          },
        });
      return json({ message: 'Company access is forbidden' }, 403);
    });
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    expect(await screen.findByText(/Hello, Alice\./)).toBeTruthy();
    // Their own pages are the whole navigation: no company areas, no tabs.
    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(
      within(nav)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['My work', 'Pay', 'Leave', 'Docs', 'Details']);
    expect(
      screen.queryByRole('navigation', { name: 'My Work sections' }),
    ).toBeNull();
    fireEvent.click(within(nav).getByRole('button', { name: 'Pay' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'My pay' }),
    ).toBeTruthy();
    expect(window.location.hash).toBe('#My%20pay');
    expect(
      fetcher.mock.calls.some(([url]) => url.endsWith('/payroll-overview')),
    ).toBe(false);
  });

  it('shows unread notifications on the bell and in plain language', async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/session')) return json(session);
      if (url.endsWith('/me'))
        return json({
          membershipId: 'member-a',
          roles: ['employee'],
          permissions: ['self.notifications.view', 'self.profile.view'],
          employee: null,
        });
      if (url.endsWith('/notifications/n1/read') && init.method === 'POST')
        return new Response(null, { status: 204 });
      if (url.endsWith('/notifications'))
        return json({
          unread: 1,
          items: [
            {
              id: 'n1',
              kind: 'payroll.finalized',
              params: { periodStartsOn: '2026-10-01' },
              createdAt: '2026-10-31T10:00:00Z',
              readAt: null,
            },
          ],
        });
      return json({ message: 'Company access is forbidden' }, 403);
    });
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    const bell = await screen.findByRole('button', {
      name: 'Notifications, 1 unread',
    });
    fireEvent.click(bell);
    expect(
      await screen.findByText(
        'October 2026 payroll was finalized. Payslips and reports are ready.',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mark as read' }));
    await waitFor(() =>
      expect(
        fetcher.mock.calls.some(
          ([url, init]) =>
            url.endsWith('/notifications/n1/read') &&
            (init as RequestInit).method === 'POST',
        ),
      ).toBe(true),
    );
  });

  it('opens the page a notification is about and marks it read', async () => {
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/session')) return json(session);
      if (url.endsWith('/me'))
        return json({
          membershipId: 'member-a',
          roles: ['employee'],
          permissions: [
            'self.notifications.view',
            'self.payslips.view',
            'self.profile.view',
          ],
          employee: {
            id: 'employee-a',
            employeeNumber: 'SA-001',
            givenName: 'Alice',
            middleName: null,
            familyName: 'Fixture',
            status: 'active',
          },
        });
      if (url.endsWith('/notifications/n2/read') && init.method === 'POST')
        return new Response(null, { status: 204 });
      if (url.endsWith('/notifications'))
        return json({
          unread: 1,
          items: [
            {
              id: 'n2',
              kind: 'payslip.ready',
              params: { periodStartsOn: '2026-10-01' },
              createdAt: '2026-10-31T10:00:00Z',
              readAt: null,
            },
          ],
        });
      if (url.endsWith('/me/payslips')) return json({ items: [], years: [] });
      return json({ message: 'Company access is forbidden' }, 403);
    });
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Notifications, 1 unread' }),
    );
    expect(
      await screen.findByText('Your October 2026 payslip is ready.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See payslip' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'My pay' }),
    ).toBeTruthy();
    expect(
      fetcher.mock.calls.some(
        ([url, init]) =>
          url.endsWith('/notifications/n2/read') &&
          (init as RequestInit).method === 'POST',
      ),
    ).toBe(true);
  });
});
