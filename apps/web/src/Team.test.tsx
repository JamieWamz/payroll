import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { installDialogStandIn } from './test/dialog';
import { Team } from './Team';

const member = (id: string, displayName: string, role: string) => ({
  id,
  displayName,
  email: `${id}@example.com`,
  status: 'active',
  version: 3,
  roles: [role],
  accessExpiresAt: null,
});

function stubTeam(answer: () => Response = () => new Response('{}')) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (method !== 'GET') {
        calls.push({ method, url, body: JSON.parse(String(init.body)) });
        return answer();
      }
      return new Response(
        JSON.stringify({
          currentMembershipId: 'owner',
          members: [
            member('owner', 'Mutale Fixture', 'owner'),
            member('m2', 'Mulenga Fixture', 'payroll-manager'),
          ],
          invitations: [],
        }),
      );
    }),
  );
  return calls;
}

const renderTeam = (permissions: string[]) =>
  render(<Team base="/companies/c1" csrf="token" permissions={permissions} />);

let removeStandIn = () => {};
beforeAll(() => {
  removeStandIn = installDialogStandIn();
});
afterAll(() => removeStandIn());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('changing a role', () => {
  const owner = ['users.manage', 'users.manage-admins'];

  it('saves nothing until the new role is submitted', async () => {
    const calls = stubTeam();
    renderTeam(owner);
    const open = await screen.findByRole('button', {
      name: 'Change role for Mulenga Fixture',
    });
    open.focus();
    fireEvent.click(open);
    const sheet = screen.getByRole('dialog', {
      name: 'Change Mulenga Fixture’s role',
    });
    const choice = within(sheet).getByLabelText('New role');
    // The present role isn't offered again, and what each allows is shown.
    expect(
      within(choice).queryByRole('option', { name: 'Payroll Manager' }),
    ).toBeNull();
    expect(sheet).toHaveTextContent(
      'Mulenga Fixture’s role is Payroll Manager. Nothing changes until you press Change role.',
    );
    expect(sheet).toHaveTextContent('Everything, including billing');
    fireEvent.change(choice, { target: { value: 'owner' } });
    expect(calls).toEqual([]);

    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toEqual([]);
    // Focus goes back to where the person was.
    expect(open).toHaveFocus();
  });

  it('sends the chosen role with the version it was based on', async () => {
    const calls = stubTeam();
    renderTeam(owner);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Change role for Mulenga Fixture',
      }),
    );
    const sheet = screen.getByRole('dialog');
    fireEvent.change(within(sheet).getByLabelText('New role'), {
      target: { value: 'accountant' },
    });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Change role' }));
    await waitFor(() =>
      expect(calls).toEqual([
        {
          method: 'PUT',
          url: '/api/companies/c1/team/members/m2/role',
          body: { expectedVersion: 3, role: 'accountant' },
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the sheet open with the reason when it is refused', async () => {
    stubTeam(
      () =>
        new Response(
          JSON.stringify({ message: 'This member changed. Reload.' }),
          { status: 409 },
        ),
    );
    renderTeam(owner);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Change role for Mulenga Fixture',
      }),
    );
    const sheet = screen.getByRole('dialog');
    fireEvent.change(within(sheet).getByLabelText('New role'), {
      target: { value: 'accountant' },
    });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Change role' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent(
      'This member changed. Reload.',
    );
  });

  it('offers Owner and Administrator only to an Owner, and never your own role', async () => {
    stubTeam();
    renderTeam(['users.manage']);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Change role for Mulenga Fixture',
      }),
    );
    const roles = within(screen.getByLabelText('New role'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(roles).toEqual(['Select…', 'HR Manager', 'Manager', 'Accountant']);
    expect(
      screen.queryByRole('button', { name: 'Change role for Mutale Fixture' }),
    ).toBeNull();
  });
});
