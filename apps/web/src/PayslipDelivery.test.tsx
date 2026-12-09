import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PayslipDelivery } from './PayslipDelivery';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('payslip notices', () => {
  it('lists failures and people without a login, and sends again', async () => {
    const posted: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posted.push(url);
          return json({ queued: 1 });
        }
        return json({
          counts: { sent: 3, failed: 1, 'no-login': 1 },
          total: 5,
          items: [
            {
              employeeId: 'e-1',
              employeeNumber: 'F-001',
              name: 'Mwila Fixture',
              emailStatus: 'failed',
              attempts: 5,
              lastErrorCode: 'send_failed',
            },
            {
              employeeId: 'e-2',
              employeeNumber: 'F-002',
              name: 'Chanda Sample',
              emailStatus: 'no-login',
              attempts: 0,
              lastErrorCode: null,
            },
          ],
        });
      }),
    );
    render(
      <PayslipDelivery path="/companies/c/payroll-runs/r" csrf="t" canResend />,
    );
    expect(await screen.findByText('Mwila Fixture (F-001)')).toBeTruthy();
    expect(screen.getByText('Email failed after 5 tries')).toBeTruthy();
    expect(screen.getByText('No login yet')).toBeTruthy();
    await act(async () => {
      screen
        .getByRole('button', { name: 'Send again where it failed' })
        .click();
    });
    expect(posted).toEqual([
      '/api/companies/c/payroll-runs/r/payslip-deliveries/resend',
    ]);
    expect(await screen.findByText('Sent again to 1 person.')).toBeTruthy();
  });
});
