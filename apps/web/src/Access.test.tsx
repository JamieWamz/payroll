import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ActivateWorkspace } from './ActivateWorkspace';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('account access', () => {
  it.each([
    ['remembers this device by default', true],
    ['does not remember a device the person unticks', false],
  ])(
    'asks for a code after the password, then opens the workspace (%s)',
    async (_, remember) => {
      const base = {
        companies: [],
        csrfToken: 'csrf',
        user: { id: 'u', email: 'owner@example.com', displayName: 'Owner' },
      };
      let verified = false;
      const fetcher = vi.fn(async (url: string) => {
        if (url.endsWith('/auth/mfa/verify')) {
          verified = true;
          return new Response(null, { status: 204 });
        }
        if (url.endsWith('/auth/session'))
          return json({
            ...base,
            mfa: {
              enrolled: true,
              verified,
              required: true,
              recoveryCodesLeft: 10,
            },
          });
        return json({ message: 'Company access is forbidden' }, 403);
      });
      vi.stubGlobal('fetch', fetcher);
      render(<App />);
      expect(
        await screen.findByRole('heading', { name: 'Enter your code.' }),
      ).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Six-digit code'), {
        target: { value: '123456' },
      });
      const box = screen.getByLabelText(/Remember this device for 30 days/);
      expect(box).toBeChecked();
      if (!remember) fireEvent.click(box);
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await waitFor(() =>
        expect(
          screen.queryByRole('heading', { name: 'Enter your code.' }),
        ).not.toBeInTheDocument(),
      );
      expect(fetcher).toHaveBeenCalledWith(
        '/api/auth/mfa/verify',
        expect.objectContaining({
          body: JSON.stringify({ code: '123456', remember }),
        }),
      );
    },
  );
  it('makes an Owner set up an authenticator app before anything else', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/mfa/enrol'))
        return json({
          setupKey: 'ABCD EFGH IJKL MNOP',
          otpauthUri: 'otpauth://totp/ZamPayroll:owner?secret=ABCD',
        });
      if (url.endsWith('/auth/session'))
        return json({
          companies: [],
          csrfToken: 'csrf',
          user: { id: 'u', email: 'owner@example.com', displayName: 'Owner' },
          mfa: {
            enrolled: false,
            verified: false,
            required: true,
            recoveryCodesLeft: 0,
          },
        });
      return json({ message: 'Company access is forbidden' }, 403);
    });
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Set up my authenticator app',
      }),
    );
    expect(await screen.findByText('ABCD EFGH IJKL MNOP')).toBeInTheDocument();
    // A QR code drawn here (no image service), with the link and key as
    // the ways in from the same phone or without a camera.
    const qr = screen.getByRole('img', {
      name: 'QR code for your authenticator app',
    });
    expect(qr.querySelector('path')?.getAttribute('d')).toMatch(/^M\d/);
    expect(
      screen.getByRole('link', { name: 'open it on this phone' }),
    ).toHaveAttribute('href', 'otpauth://totp/ZamPayroll:owner?secret=ABCD');
  });
  it('sends a reset link without saying whether the account exists', async () => {
    const answer =
      'If that email belongs to an account, we’ve sent a link to reset the password. It works for 30 minutes.';
    const fetcher = vi.fn(async (url: string) =>
      url.endsWith('/auth/password-reset')
        ? json({ message: answer }, 202)
        : json({ message: 'Authentication is required' }, 401),
    );
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Forgot password?' }),
    );
    expect(
      screen.getByRole('heading', { name: 'Reset your password.' }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'someone@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(await screen.findByText(answer)).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(
      '/api/auth/password-reset',
      expect.objectContaining({
        body: JSON.stringify({ email: 'someone@example.com' }),
      }),
    );
  });
  it('opens the reset screen from an emailed link', async () => {
    window.history.replaceState(null, '', `/#reset=${'a'.repeat(43)}`);
    const fetcher = vi.fn(async (url: string) =>
      url.endsWith('/auth/password-reset/complete')
        ? new Response(null, { status: 204 })
        : json({ message: 'Authentication is required' }, 401),
    );
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: 'Choose a new password.' }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'A long fixture passphrase 2026' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'A long fixture passphrase 2026' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save new password' }));
    expect(
      await screen.findByText(/Your password is changed/),
    ).toBeInTheDocument();
  });
  it('shows sign-in and lets a customer begin workspace creation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ message: 'Authentication is required' }, 401)),
    );
    render(<App />);
    expect(
      await screen.findByRole('heading', { name: 'Welcome back.' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Create your workspace' }),
    ).toBeInTheDocument();
    // Maker attribution comes from brand.config.json and is shown discreetly.
    expect(
      screen.getByText('ZamPayroll is a product of Telos Technologies'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Wamz/)).not.toBeInTheDocument();
  });
  it('offers no sign-up when workspaces are by invitation, and shows support', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/public/settings')
          ? json({
              selfSignup: 'invitation-only',
              support: { email: 'support@example.com', phone: null },
            })
          : json({ message: 'Authentication is required' }, 401),
      ),
    );
    render(<App />);
    expect(
      await screen.findByText(/Workspaces are set up by invitation/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Create your workspace' }),
    ).toBeNull();
    expect(
      await screen.findByRole('link', { name: 'support@example.com' }),
    ).toHaveAttribute('href', 'mailto:support@example.com');
  });
  it('submits a self-service workspace registration', async () => {
    const session = {
      companies: [],
      csrfToken: 'test',
      user: { id: 'test', email: 'owner@example.com', displayName: 'Owner' },
    };
    const fetcher = vi.fn(async (url: string) =>
      json(
        url.endsWith('/auth/session')
          ? { message: 'Authentication is required' }
          : session,
        url.endsWith('/auth/session') ? 401 : 200,
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    render(<App />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Create your workspace' }),
    );
    fireEvent.change(screen.getByLabelText('Your name'), {
      target: { value: 'Owner' },
    });
    fireEvent.change(screen.getByLabelText('Company name'), {
      target: { value: 'Owner Payroll' },
    });
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'owner@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'Correct horse battery staple 2026!' },
    });
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'Correct horse battery staple 2026!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        '/api/auth/register',
        expect.objectContaining({ method: 'POST' }),
      ),
    );
    const call = (
      fetcher.mock.calls as unknown as [string, RequestInit][]
    ).find(([url]) => url.endsWith('/auth/register'));
    expect(JSON.parse(call![1].body as string)).toEqual({
      companyCode: 'owner-payroll',
      companyName: 'Owner Payroll',
      displayName: 'Owner',
      email: 'owner@example.com',
      password: 'Correct horse battery staple 2026!',
    });
  });
  it('accepts only the displayed company and email from the workspace invitation', async () => {
    const token = 'a'.repeat(43);
    const done = vi.fn();
    const invitation = {
      email: 'owner@example.com',
      companyCode: 'invited-company',
      companyName: 'Invited Company',
    };
    const session = {
      companies: [],
      csrfToken: 'test',
      user: { id: 'test', email: invitation.email, displayName: 'Owner' },
    };
    const fetcher = vi.fn(async (url: string) =>
      json(url.endsWith('/workspace-invitation') ? invitation : session),
    );
    vi.stubGlobal('fetch', fetcher);
    render(<ActivateWorkspace token={token} done={done} cancel={() => {}} />);
    expect(await screen.findByText(/This invitation is for/)).toHaveTextContent(
      invitation.email,
    );
    expect(screen.queryByLabelText('Company name')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Your name'), {
      target: { value: 'Owner' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'Correct horse battery staple 2026!' },
    });
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Accept invitation & set up payroll',
      }),
    );
    await waitFor(() => expect(done).toHaveBeenCalledWith(session));
    const call = (
      fetcher.mock.calls as unknown as [string, RequestInit][]
    ).find(([url]) => url.endsWith('/auth/register'));
    expect(JSON.parse(call![1].body as string)).toEqual({
      ...invitation,
      inviteToken: token,
      displayName: 'Owner',
      password: 'Correct horse battery staple 2026!',
    });
  });
  it('shows an unavailable invitation without offering account creation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ message: 'Invitation expired' }, 404)),
    );
    render(
      <ActivateWorkspace
        token={'b'.repeat(43)}
        done={() => {}}
        cancel={() => {}}
      />,
    );
    expect(await screen.findByText('Invitation expired')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', {
        name: 'Accept invitation & set up payroll',
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Back to sign in' }),
    ).toBeInTheDocument();
  });
});
