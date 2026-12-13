import { useState, type FormEvent } from 'react';

import { brand } from './brand';
import { message, request, type Session } from './api';
import type { Theme } from './ThemeToggle';
import { AuthLayout } from './ui/AuthLayout';
import { Button } from './ui/Button';
import { Notice } from './ui/Feedback';
import { PasswordField, TextField } from './ui/Field';
import { passwordHint } from './password-hint';
import { usePublicSettings } from './public-settings';
import { SupportContact } from './SupportContact';

type AccessMode = 'register' | 'sign-in' | 'forgot';

function companyCodeFrom(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[^\w\s-]/gu, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(/^-|-$/gu, '')
    .slice(0, 64);
}

export function AuthScreen({
  error,
  onAuthenticated,
  theme,
  toggleTheme,
}: {
  error: string;
  onAuthenticated: (session: Session) => void;
  theme: Theme;
  toggleTheme: () => void;
}) {
  const [mode, setMode] = useState<AccessMode>('sign-in');
  const settings = usePublicSettings();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [resetSent, setResetSent] = useState('');
  const [values, setValues] = useState({
    companyCode: '',
    companyName: '',
    confirmPassword: '',
    displayName: '',
    email: '',
    password: '',
  });
  const update = (key: keyof typeof values, value: string) => {
    setValues((current) => ({
      ...current,
      [key]: value,
      ...(key === 'companyName' && !current.companyCode
        ? { companyCode: companyCodeFrom(value) }
        : {}),
    }));
    setFailure('');
  };
  const switchMode = (next: AccessMode) => {
    setMode(next);
    setFailure('');
    setResetSent('');
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (mode === 'register' && values.password !== values.confirmPassword) {
      // The confirmation field already says so; take the person there.
      document.getElementById('confirm-password')?.focus();
      return;
    }
    setBusy(true);
    setFailure('');
    try {
      if (mode === 'forgot') {
        const answer = await request<{ message: string }>(
          '/auth/password-reset',
          { body: { email: values.email } },
        );
        setResetSent(answer.message);
      } else if (mode === 'sign-in') {
        onAuthenticated(
          await request<Session>('/auth/login', {
            body: { email: values.email, password: values.password },
          }),
        );
      } else {
        const session = await request<Session>('/auth/register', {
          body: {
            companyCode: values.companyCode,
            companyName: values.companyName,
            displayName: values.displayName,
            email: values.email,
            password: values.password,
          },
        });
        window.history.replaceState(null, '', '#Setup');
        onAuthenticated(session);
      }
    } catch (e) {
      setFailure(message(e));
    } finally {
      setBusy(false);
    }
  };

  // Only an explicit "invitation-only" hides sign-up; the API refuses it
  // anyway (SELF_SIGNUP), so a failed settings request changes nothing.
  const signupClosed = settings?.selfSignup === 'invitation-only';
  const isRegistration = mode === 'register';
  const isForgot = mode === 'forgot';
  const mismatch =
    isRegistration &&
    values.confirmPassword !== '' &&
    values.password !== values.confirmPassword;
  return (
    <AuthLayout
      photos
      theme={theme}
      toggleTheme={toggleTheme}
      title={
        isRegistration
          ? 'Create your workspace.'
          : isForgot
            ? 'Reset your password.'
            : 'Welcome back.'
      }
      lead={
        <p>
          {isRegistration
            ? 'Start with your company and your own account. You can finish payroll setup next.'
            : isForgot
              ? 'Enter the email you sign in with. We’ll send a link to choose a new password.'
              : 'Sign in to take care of your people and payroll.'}
        </p>
      }
    >
      {resetSent && (
        <Notice tone="success" role="status">
          {resetSent}
        </Notice>
      )}
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
      <form
        className="form"
        onSubmit={(event) => void submit(event)}
        onInvalidCapture={(event) => {
          const first = event.currentTarget.querySelector(':invalid');
          if (first === event.target) (first as HTMLElement).focus();
        }}
      >
        <fieldset disabled={busy} className="form-fields">
          {isRegistration && (
            <>
              <TextField
                id="display-name"
                label="Your name"
                autoComplete="name"
                value={values.displayName}
                onChange={(e) => update('displayName', e.target.value)}
                required
                maxLength={120}
              />
              <TextField
                id="company-name"
                label="Company name"
                autoComplete="organization"
                value={values.companyName}
                onChange={(e) => update('companyName', e.target.value)}
                required
                maxLength={160}
              />
              <TextField
                id="company-code"
                label="Company code"
                hint="Filled in from the company name. It names your workspace and must be unique."
                value={values.companyCode}
                onChange={(e) => update('companyCode', e.target.value)}
                pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*"
                patternMessage="Use lower-case letters and numbers, starting with a letter, with single hyphens between words."
                placeholder="your-company"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={64}
              />
            </>
          )}
          <TextField
            id="email"
            label="Email address"
            type="email"
            autoComplete="username"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@company.com"
            value={values.email}
            onChange={(e) => update('email', e.target.value)}
            required
            maxLength={254}
          />
          {!isForgot && (
            <PasswordField
              id="password"
              label="Password"
              hint={isRegistration ? passwordHint : undefined}
              autoComplete={
                isRegistration ? 'new-password' : 'current-password'
              }
              visible={visible}
              onVisibleChange={setVisible}
              value={values.password}
              onChange={(e) => update('password', e.target.value)}
              required
              maxLength={128}
            />
          )}
          {mode === 'sign-in' && (
            <button
              type="button"
              className="text-button auth-inline-link"
              onClick={() => switchMode('forgot')}
            >
              Forgot password?
            </button>
          )}
          {isRegistration && (
            <PasswordField
              id="confirm-password"
              label="Confirm password"
              autoComplete="new-password"
              visible={visible}
              toggle={false}
              value={values.confirmPassword}
              onChange={(e) => update('confirmPassword', e.target.value)}
              {...(mismatch ? { error: 'Passwords do not match.' } : {})}
              required
              maxLength={128}
            />
          )}
        </fieldset>
        {failure && (
          <Notice tone="danger" role="alert">
            {failure}
          </Notice>
        )}
        <div className="form-actions">
          <Button type="submit" block busy={busy} busyLabel="Please wait…">
            {isRegistration
              ? 'Create workspace'
              : isForgot
                ? 'Send reset link'
                : 'Sign in'}
          </Button>
        </div>
      </form>
      <p className="auth-switch">
        {isForgot ? (
          <>
            Remembered it?
            <button
              className="text-button"
              type="button"
              onClick={() => switchMode('sign-in')}
            >
              Back to sign in
            </button>
          </>
        ) : isRegistration ? (
          <>
            Already have an account?
            <button
              className="text-button"
              type="button"
              onClick={() => switchMode('sign-in')}
            >
              Sign in
            </button>
          </>
        ) : signupClosed ? (
          <>
            New to {brand.productName}? Workspaces are set up by invitation.{' '}
            <SupportContact prefix="Contact us:" />
          </>
        ) : (
          <>
            New to {brand.productName}?
            <button
              className="text-button"
              type="button"
              onClick={() => switchMode('register')}
            >
              Create your workspace
            </button>
          </>
        )}
      </p>
    </AuthLayout>
  );
}
