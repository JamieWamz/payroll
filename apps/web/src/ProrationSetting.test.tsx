import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProrationSetting } from './ProrationSetting';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubPolicy(prorationMethod: string) {
  const fetcher = vi.fn(
    async () =>
      new Response(JSON.stringify({ prorationMethod, version: 2 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

describe('partial-month pay setting', () => {
  it('lets someone who can edit pay choose the method', async () => {
    stubPolicy('working-days');
    render(
      <ProrationSetting base="/api/companies/c" csrf="t" canView canEdit />,
    );
    const select = await screen.findByLabelText(
      'When someone starts, leaves or changes pay mid-month',
    );
    expect((select as HTMLSelectElement).value).toBe('working-days');
    expect(
      screen.getByRole('button', { name: 'Save proration method' }),
    ).toBeTruthy();
  });

  it('does not ask for the policy without company.view', () => {
    const fetcher = stubPolicy('calendar-days');
    const { container } = render(
      <ProrationSetting
        base="/api/companies/c"
        csrf="t"
        canView={false}
        canEdit={false}
      />,
    );
    expect(fetcher).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
  });

  it('is read-only without permission to edit pay', async () => {
    stubPolicy('calendar-days');
    render(
      <ProrationSetting
        base="/api/companies/c"
        csrf="t"
        canView
        canEdit={false}
      />,
    );
    expect(
      await screen.findByText(
        'Pay by calendar days (for example 12 of 31 days)',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('says the partial-month rules are under review, whoever is looking', async () => {
    for (const canEdit of [true, false]) {
      stubPolicy('calendar-days');
      const { unmount } = render(
        <ProrationSetting
          base="/api/companies/c"
          csrf="t"
          canView
          canEdit={canEdit}
        />,
      );
      const note = await screen.findByRole('note');
      expect(note.textContent).toContain(
        'Partial-month rules are under review with an accountant',
      );
      expect(note.textContent).toContain('NAPSA ceilings');
      expect(note.textContent).toContain('new starter');
      // Our internal question numbers mean nothing to a customer.
      expect(note.textContent).not.toMatch(/open question|\bS\d+\b/i);
      unmount();
    }
  });
});
