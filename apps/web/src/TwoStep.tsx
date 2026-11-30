import { useState } from 'react';
import { request, type Session } from './api';
import { ActionButton } from './components';
import { AuthLayout } from './ui/AuthLayout';
import { Button } from './ui/Button';
import { TextField } from './ui/Field';
import { Form } from './ui/Form';

/** Asks for six digits (or a recovery code); used for setup and sign-in. */
function CodeForm({
  label,
  hint,
  submit,
  action,
  recovery = false,
  block = true,
}: {
  label: string;
  hint?: string;
  submit: string;
  action: (code: string) => Promise<void>;
  recovery?: boolean;
  block?: boolean;
}) {
  const [code, setCode] = useState('');
  return (
    <Form
      block={block}
      submitLabel={submit}
      busyLabel="Checking…"
      action={() => action(code)}
    >
      <TextField
        id="two-step-code"
        className="code-field"
        label={label}
        hint={hint}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        inputMode={recovery ? 'text' : 'numeric'}
        autoComplete="one-time-code"
        autoCapitalize="none"
        spellCheck={false}
        pattern={recovery ? '.{12,20}' : '[0-9 ]{6,7}'}
        patternMessage={
          recovery
            ? 'Enter the whole recovery code, as it was given to you.'
            : 'Enter the six digits your app shows, without letters.'
        }
        required
        maxLength={32}
        {...(recovery ? {} : { size: 8 })}
      />
    </Form>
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
      <ol className="recovery-codes" aria-label="Recovery codes">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ol>
      <div className="button-row">
        <Button onClick={done}>I’ve saved my codes</Button>
        <ActionButton
          action={async () => {
            await navigator.clipboard.writeText(codes.join('\n'));
          }}
        >
          Copy codes
        </ActionButton>
      </div>
    </>
  );
}

/** Sets up an authenticator app: key, code, then recovery codes. */
export function TwoStepSetup({
  csrf,
  done,
  block = true,
}: {
  csrf: string;
  done: () => void;
  /** Full-width buttons (the sign-in column); off inside settings. */
  block?: boolean;
}) {
  const [setup, setSetup] = useState<{
    setupKey: string;
    otpauthUri: string;
  }>();
  const [codes, setCodes] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (codes) return <RecoveryCodes codes={codes} done={done} />;
  if (!setup)
    return (
      <>
        <p>
          You’ll need an authenticator app on your phone, such as Google
          Authenticator or Microsoft Authenticator.
        </p>
        <Button
          block={block}
          busy={busy}
          onClick={() => {
            setBusy(true);
            setError('');
            void request<{ setupKey: string; otpauthUri: string }>(
              '/auth/mfa/enrol',
              { csrf, method: 'POST' },
            )
              .then(setSetup)
              .catch((failure: unknown) =>
                setError(
                  failure instanceof Error
                    ? failure.message
                    : 'Setup didn’t start. Try again.',
                ),
              )
              .finally(() => setBusy(false));
          }}
        >
          Set up my authenticator app
        </Button>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </>
    );
  return (
    <>
      <ol className="steps">
        <li>
          <p>
            On this phone,{' '}
            <a href={setup.otpauthUri}>
              open the link in your authenticator app
            </a>
            . On another device, add an account in the app and type this key:
          </p>
          <p className="setup-key" aria-label="Setup key">
            {setup.setupKey}
          </p>
        </li>
        <li>
          <p>Enter the six-digit code the app shows.</p>
          <CodeForm
            label="Six-digit code"
            submit="Turn on two-step sign-in"
            block={block}
            action={async (code) => {
              const result = await request<{ recoveryCodes: string[] }>(
                '/auth/mfa/enrol/confirm',
                { csrf, body: { code } },
              );
              setCodes(result.recoveryCodes);
            }}
          />
        </li>
      </ol>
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
    <AuthLayout
      title={enrolled ? 'Enter your code.' : 'Turn on two-step sign-in.'}
      lead={
        <p>
          {!enrolled
            ? 'Your role can change company settings and payroll, so your account needs a code from your phone as well as your password.'
            : recovery
              ? 'Enter one of the recovery codes you saved when you set up two-step sign-in.'
              : 'Open your authenticator app and enter the six-digit code.'}
        </p>
      }
    >
      {enrolled ? (
        recovery ? (
          <CodeForm
            key="recovery"
            label="Recovery code"
            submit="Sign in with recovery code"
            recovery
            action={async (code) => {
              await request('/auth/mfa/recovery', {
                csrf: session.csrfToken,
                body: { code },
              });
              await refresh();
            }}
          />
        ) : (
          <CodeForm
            key="code"
            label="Six-digit code"
            hint={`For ${session.user.email}. A new code appears every 30 seconds.`}
            submit="Continue"
            action={async (code) => {
              await request('/auth/mfa/verify', {
                csrf: session.csrfToken,
                body: { code },
              });
              await refresh();
            }}
          />
        )
      ) : (
        <TwoStepSetup csrf={session.csrfToken} done={() => void refresh()} />
      )}
      {enrolled && (
        <button
          type="button"
          className="text-button auth-inline-link auth-inline-link--after"
          onClick={() => setRecovery((value) => !value)}
        >
          {recovery ? 'Use my authenticator app' : 'Use a recovery code'}
        </button>
      )}
      <p className="auth-switch">
        Not you, or finishing later?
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
      </p>
    </AuthLayout>
  );
}
