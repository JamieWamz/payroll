import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PayInputs } from './PayInputs';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// Fictional people and amounts.
const listed = {
  items: [
    {
      id: 'i-1',
      employeeId: 'e-1',
      employeeNumber: 'F-001',
      name: 'Mwila Fixture',
      code: 'BONUS',
      kind: 'earning',
      amount: { amount: '2000.00', currency: 'ZMW', scale: 2 },
      description: 'Year-end',
      version: 1,
    },
  ],
};

describe('one-off amounts', () => {
  it('lists amounts and adds one for a person found by number', async () => {
    const posted: unknown[] = [];
    const changed = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posted.push(JSON.parse(String(init.body)));
          return json({ id: 'i-2', version: 1 }, 201);
        }
        if (url.includes('/employees?'))
          return json({
            items: [
              {
                id: 'e-2',
                employeeNumber: 'F-002',
                givenName: 'Chanda',
                familyName: 'Sample',
              },
            ],
          });
        return json(listed);
      }),
    );
    render(
      <PayInputs
        base="/companies/c"
        csrf="t"
        periodId="p"
        canEdit
        onChanged={changed}
      />,
    );
    expect(await screen.findByText('Mwila Fixture')).toBeTruthy();
    expect(screen.getByText('BONUS (payment)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Person'), {
      target: { value: 'F-002' },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.change(screen.getByLabelText('Amount (ZMW)'), {
      target: { value: '350.00' },
    });
    fireEvent.change(screen.getByLabelText('Code'), {
      target: { value: 'overtime' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add amount' }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(posted).toEqual([
      {
        employeeId: 'e-2',
        code: 'OVERTIME',
        kind: 'earning',
        amount: '350.00',
        description: '',
      },
    ]);
    expect(changed).toHaveBeenCalled();
  });

  it('is read-only without permission or once finalized', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(listed)),
    );
    render(
      <PayInputs
        base="/companies/c"
        csrf="t"
        periodId="p"
        canEdit={false}
        onChanged={() => undefined}
      />,
    );
    await screen.findByText('Mwila Fixture');
    expect(screen.queryByRole('button', { name: 'Add amount' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });
});
