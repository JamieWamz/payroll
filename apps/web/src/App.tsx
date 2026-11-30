import { useEffect, useState } from 'react';
import {
  message,
  needsTwoStep,
  request,
  RequestError,
  type Session,
} from './api';
import { TwoStepScreen } from './TwoStep';
import { JoinCompany } from './JoinCompany';
import { ResetPassword } from './ResetPassword';
import { ActivateWorkspace } from './ActivateWorkspace';
import { AuthScreen } from './AuthScreen';
import { Workspace } from './Workspace';
import type { Theme } from './ThemeToggle';
import './styles.css';
import './product.css';
import './ui/tokens.css';
import './ui/base.css';
import './ui/components.css';
import './ui/shell.css';
import './ui/auth.css';
import './ui/imagery.css';
import { brand } from './brand';
export function App() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = window.localStorage.getItem('zampayroll-theme');
    if (saved === 'dark' || saved === 'light') return saved;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  });
  const [workspaceToken, setWorkspaceToken] = useState(
    () =>
      /^#workspace-invite=([A-Za-z0-9_-]{43})$/.exec(
        window.location.hash,
      )?.[1] ?? '',
  );
  const [inviteToken, setInviteToken] = useState(
    () => /^#invite=([A-Za-z0-9_-]{43})$/.exec(window.location.hash)?.[1] ?? '',
  );
  useEffect(() => {
    const readInvitation = () => {
      const token = /^#invite=([A-Za-z0-9_-]{43})$/.exec(
        window.location.hash,
      )?.[1];
      setInviteToken(token ?? '');
      setWorkspaceToken(
        /^#workspace-invite=([A-Za-z0-9_-]{43})$/.exec(
          window.location.hash,
        )?.[1] ?? '',
      );
    };
    window.addEventListener('hashchange', readInvitation);
    return () => window.removeEventListener('hashchange', readInvitation);
  }, []);
  const [resetToken, setResetToken] = useState(
    () => /^#reset=([A-Za-z0-9_-]{43})$/.exec(window.location.hash)?.[1] ?? '',
  );
  useEffect(() => {
    const readReset = () =>
      setResetToken(
        /^#reset=([A-Za-z0-9_-]{43})$/.exec(window.location.hash)?.[1] ?? '',
      );
    window.addEventListener('hashchange', readReset);
    return () => window.removeEventListener('hashchange', readReset);
  }, []);
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem('zampayroll-theme', theme);
  }, [theme]);
  const toggleTheme = () => {
    setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  };
  useEffect(() => {
    const controller = new AbortController();
    void request<Session>('/auth/session', { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSession(value);
      })
      .catch((failure: unknown) => {
        if (
          !controller.signal.aborted &&
          !(failure instanceof RequestError && failure.status === 401)
        )
          setError(message(failure));
      })
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    const expired = () => {
      setSession(null);
      setError('Your session has expired. Sign in again.');
    };
    window.addEventListener('payroll-session-expired', expired);
    return () => {
      controller.abort();
      window.removeEventListener('payroll-session-expired', expired);
    };
  }, []);
  if (workspaceToken && !checking)
    return (
      <ActivateWorkspace
        key={workspaceToken}
        token={workspaceToken}
        done={(value) => {
          window.history.replaceState(null, '', '#Setup');
          setWorkspaceToken('');
          setSession(value);
          setError('');
        }}
        cancel={() => {
          window.history.replaceState(null, '', '/');
          setWorkspaceToken('');
        }}
      />
    );
  if (resetToken)
    return (
      <ResetPassword
        key={resetToken}
        token={resetToken}
        done={() => {
          window.history.replaceState(null, '', '/');
          setResetToken('');
          setSession(null);
        }}
      />
    );
  if (inviteToken && !checking)
    return (
      <JoinCompany
        key={inviteToken}
        token={inviteToken}
        done={(value) => {
          window.history.replaceState(null, '', '#Overview');
          setInviteToken('');
          setSession(value);
          setError('');
        }}
        cancel={() => {
          window.history.replaceState(null, '', '/');
          setInviteToken('');
        }}
      />
    );
  if (checking)
    return (
      <main className="boot" role="status">
        Opening {brand.productName}…
      </main>
    );
  if (session && needsTwoStep(session))
    return (
      <TwoStepScreen
        session={session}
        done={setSession}
        signOut={() => setSession(null)}
      />
    );
  if (session)
    return (
      <Workspace
        session={session}
        theme={theme}
        toggleTheme={toggleTheme}
        onLogout={() => setSession(null)}
        onSessionUpdated={setSession}
      />
    );
  return (
    <AuthScreen
      error={error}
      theme={theme}
      toggleTheme={toggleTheme}
      onAuthenticated={(value) => {
        setError('');
        setSession(value);
      }}
    />
  );
}
