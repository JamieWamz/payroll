import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MyLeave } from './MyLeave';

const base = '/companies/c1';

function serveLeave(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    ),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('My leave', () => {
  it('shows one line, not an empty table, when HR has set up no leave types', async () => {
    serveLeave({ year: 2026, types: [], balances: [], requests: [] });
    render(<MyLeave base={base} csrf="csrf" />);
    expect(
      await screen.findByText('Leave types haven’t been set up yet. Ask HR.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('No leave this year yet.')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('keeps the history table once leave types exist', async () => {
    serveLeave({
      year: 2026,
      types: [{ id: 't1', name: 'Annual leave', paid: true }],
      balances: [],
      requests: [],
    });
    render(<MyLeave base={base} csrf="csrf" />);
    expect(
      await screen.findByText('No leave this year yet.'),
    ).toBeInTheDocument();
  });
});
