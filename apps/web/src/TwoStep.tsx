import { useState, type FormEvent } from 'react';
import { Brand } from './Brand';
import { message, request, type Session } from './api';
import { ActionButton } from './components';

/** Asks for six digits; used for setup and for each sign-in. */
function CodeForm({
  label,
  submit,
  action,
  pattern = '[0-9 ]{6,7}',
  inputMode = 'numeric',
}: {
  label: string;
  submit: string;
  action: (code: string) => Promise<void>;
  pattern?: string;
  inputMode?: 'numeric' | 'text';
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    void action(code)
      .catch((failure: unknown) => setError(message(failure)))
      .finally(() => setBusy(false));
  };
  return (
    <form className="two-step-form" onSubmit={send}>
      <label htmlFor="two-step-code">{label}</label>
      <input
        id="two-step-code"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        inputMode={inputMode}
        autoComplete="one-time-code"
        pattern={pattern}
        required
        maxLength={32}
        aria-describedby={error ? 'two-step-error' : undefined}
      />
      {error && (
        <p id="two-step-error" className="notice error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy}>
        {busy ? 'Checking…' : submit}
      </button>
    </form>
  );
}

/** Shows new recovery codes once, with a way to copy them. */
export function RecoveryCodes({
  codes,
  done,
}: {
  codes: string[];
  done: () => void;
}) {
  return (
    <>
      <p>
        Save these recovery codes somewhere safe, away from your phone. Each one
        signs you in once if you lose your authenticator app. You won’t see them
        again.
      </p>
      <ol className="recovery-codes">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ol>
      <div className="import-actions">
        <ActionButton
          action={async () => {
            await navigator.clipboard.writeText(codes.join('\n'));
          }}
        >
          Copy codes
        </ActionButton>
        <button type="button" onClick={done}>
          I’ve saved my codes
        </button>
      </div>
    </>
  );
}

/** Sets up an authenticator app: key, code, then recovery codes. */
export function TwoStepSetup({
  csrf,
  done,
}: {
  csrf: string;
  done: () => void;
}) {
  const [setup, setSetup] = useState<{
    setupKey: string;
    otpauthUri: string;
  }>();
  const [codes, setCodes] = useState<string[]>();
  if (codes) return <RecoveryCodes codes={codes} done={done} />;
  if (!setup)
    return (
      <>
        <p>
          You’ll need an authenticator app on your phone, such as Google
          Authenticator or Microsoft Authenticator.
        </p>
        <ActionButton
          className=""
          action={async () =>
            setSetup(await request('/auth/mfa/enrol', { csrf, method: 'POST' }))
          }
        >
          Set up my authenticator app
        </ActionButton>
      </>
    );
  return (
    <>
      <ol className="two-step-steps">
        <li>
          On this phone,{' '}
          <a href={setup.otpauthUri}>open the link in your authenticator app</a>
          . On another device, add an account in the app and type this key:
          <p className="setup-key" aria-label="Setup key">
            <code>{setup.setupKey}</code>
          </p>
        </li>
        <li>Enter the six-digit code the app shows.</li>
      </ol>
      <CodeForm
        label="Six-digit code"
        submit="Turn on two-step sign-in"
        action={async (code) => {
          const result = await request<{ recoveryCodes: string[] }>(
            '/auth/mfa/enrol/confirm',
            { csrf, body: { code } },
          );
          setCodes(result.recoveryCodes);
        }}
      />
    </>
  );
}

/** Shown after the password when the session still needs two-step. */
export function TwoStepScreen({
  session,
  done,
  signOut,
}: {
  session: Session;
  done: (session: Session) => void;
  signOut: () => void;
}) {
  const [recovery, setRecovery] = useState(false);
  const refresh = async () => done(await request<Session>('/auth/session'));
  const enrolled = session.mfa?.enrolled ?? false;
  return (
    <main className="join-shell">
      <Brand />
      <section className="join-panel">
        <h1>{enrolled ? 'Enter your code.' : 'Turn on two-step sign-in.'}</h1>
        {enrolled ? (
          recovery ? (
            <CodeForm
              label="Recovery code"
              submit="Sign in with recovery code"
              pattern=".{12,20}"
              inputMode="text"
              action={async (code) => {
                await request('/auth/mfa/recovery', {
                  csrf: session.csrfToken,
                  body: { code },
                });
                await refresh();
              }}
            />
          ) : (
            <>
              <p>Open your authenticator app and enter the six-digit code.</p>
              <CodeForm
                label="Six-digit code"
                submit="Continue"
                action={async (code) => {
                  await request('/auth/mfa/verify', {
                    csrf: session.csrfToken,
                    body: { code },
                  });
                  await refresh();
                }}
              />
            </>
          )
        ) : (
          <>
            <p>
              Your role can change company settings and payroll, so your account
              needs a code from your phone as well as your password.
            </p>
            <TwoStepSetup
              csrf={session.csrfToken}
              done={() => void refresh()}
            />
          </>
        )}
        <div className="two-step-links">
          {enrolled && (
            <button
              type="button"
              className="text-button"
              onClick={() => setRecovery((value) => !value)}
            >
              {recovery ? 'Use my authenticator app' : 'Use a recovery code'}
            </button>
          )}
          <button
            type="button"
            className="text-button"
            onClick={() => {
              void request('/auth/logout', {
                method: 'POST',
                csrf: session.csrfToken,
              }).finally(signOut);
            }}
          >
            Sign out
          </button>
        </div>
      </section>
    </main>
  );
}
