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

describe('a large payroll run', () => {
  it('shows one page of people at a time and asks the server for the next', async () => {
    const urls: string[] = [];
    const run = {
      id: 'run-1',
      code: 'JAN-2026',
      kind: 'regular',
      status: 'finalized',
      startsOn: '2026-01-01',
      endsOn: '2026-01-31',
      paymentDate: '2026-01-30',
      version: 5,
      configurationVersion: 'TEST-2026',
      finalizedAt: '2026-01-30T10:00:00Z',
      cancelledAt: null,
      cancellationReason: null,
      calculatedAt: null,
      approvedAt: null,
      createdAt: '2026-01-15T10:00:00Z',
    };
    const money = (amount: string) => ({ amount, currency: 'ZMW', scale: 2 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.includes('/payroll-runs?')) return json({ items: [run] });
        if (url.includes('/payroll-runs/run-1?')) {
          const offset = Number(
            new URL(url, 'http://x').searchParams.get('offset'),
          );
          return json({
            ...run,
            totals: { netPay: money('120000.00') },
            employeeCount: 120,
            previousRun: null,
            page: {
              offset,
              limit: 50,
              search: '',
              sort: 'name',
              matching: 120,
            },
            employees: Array.from(
              { length: Math.min(50, 120 - offset) },
              (_, i) => ({
                id: `e-${offset + i}`,
                identity: {
                  name: `Person ${offset + i}`,
                  employeeNumber: `F-${offset + i}`,
                },
                outcome: null,
              }),
            ),
          });
        }
        return new Promise<Response>(() => undefined);
      }),
    );
    render(
      <Payroll base="/companies/c" csrf="t" permissions={['payroll.view']} />,
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open January 2026 payroll' }),
    );
    expect(await screen.findByText('1–50 of 120')).toBeTruthy();
    expect(screen.getByText(/to 120 people/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('51–100 of 120')).toBeTruthy();
    expect(
      urls.some((u) => u.includes('/payroll-runs/run-1?limit=50&offset=50')),
    ).toBe(true);
    fireEvent.change(screen.getByLabelText('Find a person'), {
      target: { value: 'F-7' },
    });
    await screen.findByText('1–50 of 120');
    const runUrls = urls.filter((u) => u.includes('/payroll-runs/run-1?'));
    expect(runUrls.at(-1)).toContain('offset=0');
    expect(runUrls.at(-1)).toContain('search=F-7');
  });
});

describe('reversing finalized payroll', () => {
  const base = {
    id: 'run-9',
    code: 'FEB-2026',
    kind: 'regular',
    status: 'finalized',
    startsOn: '2026-02-01',
    endsOn: '2026-02-28',
    paymentDate: '2026-02-27',
    version: 6,
    configurationVersion: 'TEST-2026',
    finalizedAt: '2026-02-27T10:00:00Z',
    cancelledAt: null,
    cancellationReason: null,
    calculatedAt: null,
    approvedAt: null,
    createdAt: '2026-02-15T10:00:00Z',
    totals: {},
    employeeCount: 0,
    previousRun: null,
    page: { offset: 0, limit: 50, search: '', sort: 'name', matching: 0 },
    employees: [],
  };
  const open = async (run: Record<string, unknown>, permissions: string[]) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/payroll-runs?')) return json({ items: [run] });
        if (url.includes('/payroll-runs/run-9?')) return json(run);
        if (url.includes('/pay-inputs') || url.includes('/comparisons'))
          return json({ items: [] });
        return new Promise<Response>(() => undefined);
      }),
    );
    render(<Payroll base="/companies/c" csrf="t" permissions={permissions} />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open February 2026 payroll' }),
    );
  };

  it('offers reversal only to people allowed to reverse', async () => {
    await open(base, ['payroll.view', 'payroll.reverse']);
    const reverse = await screen.findByText('Reverse finalized payroll');
    // It comes after the payslips and records people open this page for.
    expect(
      screen
        .getByRole('heading', { name: 'Payslips and records' })
        .compareDocumentPosition(reverse) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    cleanup();
    await open(base, ['payroll.view', 'payroll.finalize']);
    await screen.findByText('Payroll finalized');
    expect(screen.queryByText('Reverse finalized payroll')).toBeNull();
  });

  it('shows a reversed run as a record that cannot be paid', async () => {
    await open(
      {
        ...base,
        reversedAt: '2026-03-01T09:00:00Z',
        reversalReason: 'Paid the wrong month by mistake',
      },
      ['payroll.view', 'payroll.reverse', 'payments.export'],
    );
    expect(await screen.findByText('Payroll reversed')).toBeTruthy();
    expect(screen.getAllByText('Reversed').length).toBeGreaterThan(0);
    expect(screen.queryByText('Download payslips')).toBeNull();
    expect(screen.queryByText('Payment instructions')).toBeNull();
    expect(screen.queryByText('Reverse finalized payroll')).toBeNull();
  });
});
