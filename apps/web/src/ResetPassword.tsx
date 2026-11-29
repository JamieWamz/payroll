import { useState } from 'react';
import { Brand } from './Brand';
import { request } from './api';
import { EntryForm } from './components';

/** Opened from the emailed #reset= link: choose a new password once. */
export function ResetPassword({
  token,
  done,
}: {
  token: string;
  done: () => void;
}) {
  const [finished, setFinished] = useState(false);
  return (
    <main className="join-shell">
      <Brand />
      <section className="join-panel">
        <h1>Choose a new password.</h1>
        {finished ? (
          <>
            <p className="notice success" role="status">
              Your password is changed and you’ve been signed out everywhere.
              Sign in with your new password.
            </p>
            <button type="button" onClick={done}>
              Go to sign in
            </button>
          </>
        ) : (
          <>
            <p>
              Use a unique passphrase of at least 15 characters. This link works
              once and expires 30 minutes after it was sent.
            </p>
            <EntryForm
              title="New password"
              submit="Save new password"
              fields={[
                {
                  name: 'password',
                  label: 'New password',
                  type: 'password',
                  maxLength: 256,
                },
                {
                  name: 'confirm',
                  label: 'Confirm new password',
                  type: 'password',
                  maxLength: 256,
                },
              ]}
              action={async (values) => {
                if (values['password'] !== values['confirm'])
                  throw new Error('Passwords do not match.');
                await request('/auth/password-reset/complete', {
                  body: { token, password: values['password'] },
                });
                setFinished(true);
                return '';
              }}
            />
            <button className="text-button" type="button" onClick={done}>
              Back to sign in
            </button>
          </>
        )}
      </section>
    </main>
  );
}
