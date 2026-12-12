import { useEffect, useState } from 'react';
import { message, request, type Session } from './api';
import { brand } from './brand';
import { roleLabels } from './roles';
import { AuthLayout } from './ui/AuthLayout';
import { ErrorState, LoadingState } from './ui/Feedback';
import { PasswordField, TextField } from './ui/Field';
import { Form } from './ui/Form';
import { passwordHint } from './password-hint';

export function JoinCompany({
  token,
  done,
  cancel,
}: {
  token: string;
  done: (session: Session) => void;
  cancel: () => void;
}) {
  const [invitation, setInvitation] = useState<{
    companyName: string;
    email: string;
    role: string;
  }>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void request<{ companyName: string; email: string; role: string }>(
      '/auth/invitation',
      { body: { token }, signal: controller.signal },
    )
      .then((value) => {
        if (!controller.signal.aborted) setInvitation(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(message(e));
      });
    return () => controller.abort();
  }, [token]);
  const role = invitation
    ? (roleLabels[invitation.role] ?? invitation.role.replaceAll('-', ' '))
    : '';
  const employee = invitation?.role === 'employee';
  return (
    <AuthLayout
      title="Join your company."
      lead={
        invitation && (
          <p>
            {employee
              ? 'See your payslips and keep your details up to date. '
              : 'Your team has invited you to work with them. '}
            This invitation is for {invitation.email}.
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
              <dt>Your access</dt>
              <dd>{role}</dd>
            </div>
          </dl>
          <Form
            block
            submitLabel="Accept invitation & sign in"
            action={async (values) => {
              const session = await request<Session>('/auth/join-company', {
                body: { ...values, token },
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
            {employee && (
              <TextField
                label="Your employee number"
                name="employeeNumber"
                hint="Your employer gives you this. It’s on your payslip or contract."
                autoCapitalize="characters"
                spellCheck={false}
                required
                maxLength={64}
              />
            )}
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
