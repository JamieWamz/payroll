import { useEffect, useState } from 'react';
import { message, request, type Session } from './api';
import { brand } from './brand';
import { AuthLayout } from './ui/AuthLayout';
import { ErrorState, LoadingState } from './ui/Feedback';
import { PasswordField, TextField } from './ui/Field';
import { Form } from './ui/Form';
import { passwordHint } from './password-hint';

interface WorkspaceInvitation {
  email: string;
  companyCode: string;
  companyName: string;
}

export function ActivateWorkspace({
  token,
  done,
  cancel,
}: {
  token: string;
  done: (session: Session) => void;
  cancel: () => void;
}) {
  const [invitation, setInvitation] = useState<WorkspaceInvitation>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void request<WorkspaceInvitation>('/auth/workspace-invitation', {
      body: { token },
      signal: controller.signal,
    })
      .then((value) => {
        if (!controller.signal.aborted) setInvitation(value);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(message(failure));
      });
    return () => controller.abort();
  }, [token]);
  return (
    <AuthLayout
      title="Welcome to your workspace."
      lead={
        invitation && (
          <p>
            Activate <strong>{invitation.companyName}</strong> and set up your
            payroll. This invitation is for {invitation.email}.
          </p>
        )
      }
    >
      {invitation ? (
        <>
          <dl className="auth-facts">
            <div>
              <dt>Company</dt>
              <dd>{invitation.companyName}</dd>
            </div>
            <div>
              <dt>Company code</dt>
              <dd>{invitation.companyCode}</dd>
            </div>
            <div>
              <dt>Your email</dt>
              <dd>{invitation.email}</dd>
            </div>
          </dl>
          <Form
            block
            submitLabel="Accept invitation & set up payroll"
            action={async (values) => {
              const session = await request<Session>('/auth/register', {
                body: { ...values, ...invitation, inviteToken: token },
              });
              done(session);
            }}
          >
            <TextField
              label="Your name"
              name="displayName"
              autoComplete="name"
              required
              maxLength={120}
            />
            <PasswordField
              label="Password"
              name="password"
              hint={`Already use ${brand.productName}? Enter your existing password. Otherwise choose a new one. ${passwordHint}`}
              required
              maxLength={256}
            />
          </Form>
        </>
      ) : error ? (
        <ErrorState message={error} />
      ) : (
        <LoadingState label="Checking your invitation…" />
      )}
      <p className="auth-switch">
        <button className="text-button" type="button" onClick={cancel}>
          Back to sign in
        </button>
      </p>
    </AuthLayout>
  );
}
