import { useState } from 'react';
import { request } from './api';
import { AuthLayout } from './ui/AuthLayout';
import { Button } from './ui/Button';
import { Notice } from './ui/Feedback';
import { PasswordField } from './ui/Field';
import { Form } from './ui/Form';

/** Opened from the emailed #reset= link: choose a new password once. */
export function ResetPassword({
  token,
  done,
}: {
  token: string;
  done: () => void;
}) {
  const [finished, setFinished] = useState(false);
  const [visible, setVisible] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const mismatch = confirm !== '' && password !== confirm;
  return (
    <AuthLayout
      title="Choose a new password."
      lead={
        !finished && (
          <p>This link works once and expires 30 minutes after it was sent.</p>
        )
      }
    >
      {finished ? (
        <>
          <Notice tone="success" role="status">
            Your password is changed and you’ve been signed out everywhere. Sign
            in with your new password.
          </Notice>
          <Button block onClick={done}>
            Go to sign in
          </Button>
        </>
      ) : (
        <>
          <Form
            block
            submitLabel="Save new password"
            action={async () => {
              if (password !== confirm)
                throw new Error('Passwords do not match.');
              await request('/auth/password-reset/complete', {
                body: { token, password },
              });
              setFinished(true);
            }}
          >
            <PasswordField
              label="New password"
              hint="Use a unique passphrase of at least 15 characters."
              autoComplete="new-password"
              visible={visible}
              onVisibleChange={setVisible}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
              maxLength={256}
            />
            <PasswordField
              label="Confirm new password"
              autoComplete="new-password"
              visible={visible}
              onVisibleChange={setVisible}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              {...(mismatch ? { error: 'Passwords do not match.' } : {})}
              required
              maxLength={256}
            />
          </Form>
          <p className="auth-switch">
            <button className="text-button" type="button" onClick={done}>
              Back to sign in
            </button>
          </p>
        </>
      )}
    </AuthLayout>
  );
}
