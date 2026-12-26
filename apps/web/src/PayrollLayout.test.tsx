import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PayrollLayoutDownload, PayrollLayoutSetting } from './PayrollLayout';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const layout = {
  sourceFileName: 'November 2026 payroll.xlsx',
  savedAt: '2026-12-14T09:00:00.000Z',
  version: 2,
  inUse: true,
  columns: 22,
  unfilled: ['Days Worked'],
};

function stubApi(saved: typeof layout | null) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push({
        method,
        url,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith('/payroll-layout')) return json({ layout: saved });
      if (url.endsWith('/payroll-layout/stop'))
        return json({ inUse: false, version: 3 });
      return json({ message: 'unexpected' }, 500);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('payroll layout (ADR 0038)', () => {
  it('offers the payroll sheet in the kept layout, naming what stays empty', async () => {
    stubApi(layout);
    render(<PayrollLayoutDownload base="/companies/c1" runId="r1" />);
    expect(
      await screen.findByRole('button', {
        name: 'Payroll sheet in your layout',
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /The same columns and headings as November 2026 payroll\.xlsx.*Left empty: Days Worked\./,
      ),
    ).toBeInTheDocument();
  });

  it('shows nothing without a layout in use', async () => {
    const calls = stubApi({ ...layout, inUse: false });
    render(<PayrollLayoutDownload base="/companies/c1" runId="r1" />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('lets an editor stop using the layout', async () => {
    const calls = stubApi(layout);
    render(
      <PayrollLayoutSetting base="/companies/c1" csrf="token" canEdit={true} />,
    );
    const file = await screen.findByText('November 2026 payroll.xlsx');
    expect(file.closest('p')).toHaveTextContent(
      'From November 2026 payroll.xlsx, saved 14 December 2026: 22 columns. ZamPayroll leaves these empty: Days Worked.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop using it' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toMatchObject({
        url: '/api/companies/c1/payroll-layout/stop',
        body: { expectedVersion: 2 },
      }),
    );
  });
});
