import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Employees } from './Employees';

const json = (body: unknown) => new Response(JSON.stringify(body));

function stubProfile(status: string, login: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const person = {
        id: 'e1',
        employeeNumber: 'CFS-101',
        givenName: 'Chipo',
        middleName: null,
        familyName: 'Fixture',
        status,
        version: 1,
        updatedAt: '2026-12-01T08:00:00.000Z',
      };
      if (url.endsWith('/employees/e1/login'))
        return json({ status: login, staff: false, invitationExpiresAt: null });
      if (url.endsWith('/employees/e1'))
        return json({ ...person, employments: [] });
      if (/\/employees\?/.test(url))
        return json({
          items: [{ ...person, employments: [] }],
          total: 1,
          limit: 50,
          offset: 0,
        });
      return json({ items: [] });
    }),
  );
}

async function openProfile() {
  render(
    <Employees
      base="/companies/c1"
      csrf="token"
      permissions={['employee.view', 'employee.edit', 'employee.invite']}
    />,
  );
  fireEvent.click(await screen.findByRole('button', { name: /Chipo Fixture/ }));
  await screen.findByRole('heading', { name: 'Personal information' });
}

const follows = (first: Element, second: Element) =>
  Boolean(
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('login on the employee profile', () => {
  it('puts a working login, and disabling it, after the person’s details', async () => {
    stubProfile('active', 'active');
    await openProfile();
    const disable = await screen.findByRole('button', {
      name: 'Disable login',
    });
    expect(
      follows(
        screen.getByRole('heading', { name: 'Personal information' }),
        disable,
      ),
    ).toBe(true);
    // Disabling still asks first.
    fireEvent.click(disable);
    expect(
      screen.getByRole('button', { name: 'Disable Chipo’s login' }),
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Keep the login' }),
    ).toBeVisible();
  });

  it('puts it first when someone has left and can still sign in', async () => {
    stubProfile('archived', 'active');
    await openProfile();
    expect(
      follows(
        await screen.findByRole('button', { name: 'Disable login' }),
        screen.getByRole('heading', { name: 'Personal information' }),
      ),
    ).toBe(true);
  });

  it('keeps an invitation to send at the top', async () => {
    stubProfile('active', 'none');
    await openProfile();
    expect(
      follows(
        await screen.findByRole('button', { name: /Invite/ }),
        screen.getByRole('heading', { name: 'Personal information' }),
      ),
    ).toBe(true);
  });
});
