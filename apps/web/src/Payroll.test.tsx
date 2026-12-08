import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Payroll } from './Payroll';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

/** Fictional active employees, more than one 100-row page. */
const staff = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `e-${i}`,
    employeeNumber: `F-${String(i + 1).padStart(4, '0')}`,
    givenName: `Given${i}`,
    familyName: 'Fixture',
  }));

function stubApi(candidates: {
  items: ReturnType<typeof staff>;
  limit: number;
  overLimit: boolean;
}) {
  const created: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/payroll-runs') && init?.method === 'POST') {
        created.push(JSON.parse(String(init.body)));
        return json({ id: 'run-1', status: 'draft', version: 1 });
      }
      if (url.includes('/payroll-runs?')) return json({ items: [] });
      if (url.includes('/payroll-periods'))
        return json({
          items: [
            {
              id: 'p-1',
              code: 'JAN-2026',
              kind: 'regular',
              startsOn: '2026-01-01',
              endsOn: '2026-01-31',
              paymentDate: '2026-01-30',
            },
          ],
        });
      if (url.includes('/statutory-configurations'))
        return json({
          items: [
            {
              id: 'c-1',
              version: 'TEST-2026',
              effectiveFrom: '2026-01-01',
              effectiveTo: null,
            },
          ],
        });
      if (url.endsWith('/payroll-run-candidates')) return json(candidates);
      // The run opened after creation and the proration setting.
      return new Promise<Response>(() => undefined);
    }),
  );
  return created;
}

describe('preparing a large payroll', () => {
  it('pays every active employee by default, not only the first page', async () => {
    const created = stubApi({
      items: staff(250),
      limit: 5000,
      overLimit: false,
    });
    render(
      <Payroll base="/companies/c" csrf="t" permissions={['payroll.create']} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Run payroll' }));
    expect(
      await screen.findByText('People to pay: 250 of 250 active'),
    ).toBeTruthy();
    // The list shows 100 at a time.
    expect(screen.getAllByRole('checkbox')).toHaveLength(100);
    fireEvent.click(screen.getByRole('button', { name: 'Next 100' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next 100' }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(50);
    expect(
      (screen.getByRole('button', { name: 'Next 100' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    await act(async () => {
      fireEvent.submit(
        screen.getByText('People to pay: 250 of 250 active').closest('form')!,
      );
    });
    expect(created).toHaveLength(1);
    expect((created[0] as { employeeIds: string[] }).employeeIds).toHaveLength(
      250,
    );
  });

  it('says when more people are active than one run can pay', async () => {
    stubApi({ items: staff(120), limit: 120, overLimit: true });
    render(
      <Payroll base="/companies/c" csrf="t" permissions={['payroll.create']} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Run payroll' }));
    expect(
      await screen.findByText(/More than 120 people are active/),
    ).toBeTruthy();
  });
});
