import { useState } from 'react';
import { request } from './api';
import { ActionButton, EntryForm, Loading } from './components';
import { useRemote } from './useRemote';
import type { CompanyProps } from './Workspace';
import type { MfaStatus } from './api';
import { RecoveryCodes, TwoStepSetup } from './TwoStep';

interface SessionRow {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

const when = new Intl.DateTimeFormat('en-ZM', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Lusaka',
});

/** The signed-in person's own password and sessions. */
export function AccountSecurity({ csrf }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  const [signedOut, setSignedOut] = useState('');
  const sessions = useRemote<{ sessions: SessionRow[] }>(
    '/auth/sessions',
    revision,
  );
  const others = sessions.data?.sessions.filter((s) => !s.current).length ?? 0;
  return (
    <>
      <TwoStepSection csrf={csrf} />
      <EntryForm
        title="Change your password"
        submit="Change password"
        fields={[
          {
            name: 'currentPassword',
            label: 'Current password',
            type: 'password',
            maxLength: 256,
          },
          {
            name: 'newPassword',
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
          if (values['newPassword'] !== values['confirm'])
            throw new Error('New passwords do not match.');
          const result = await request<{ otherSessionsSignedOut: number }>(
            '/auth/password',
            {
              csrf,
              body: {
                currentPassword: values['currentPassword'],
                newPassword: values['newPassword'],
              },
            },
          );
          setRevision((value) => value + 1);
          return result.otherSessionsSignedOut
            ? `Password changed. ${result.otherSessionsSignedOut} other ${result.otherSessionsSignedOut === 1 ? 'device was' : 'devices were'} signed out.`
            : 'Password changed.';
        }}
      >
        <p className="muted">
          Use a unique passphrase of at least 15 characters. Changing it signs
          you out on your other devices.
        </p>
      </EntryForm>
      <section className="card">
        <h2>Where you’re signed in</h2>
        {sessions.data ? (
          <>
            <ul className="session-list">
              {sessions.data.sessions.map((session) => (
                <li key={session.id}>
                  <strong>
                    {session.current ? 'This device' : 'Another device'}
                  </strong>
                  <small className="muted">
                    Signed in {when.format(new Date(session.createdAt))} · last
                    active {when.format(new Date(session.lastSeenAt))}
                  </small>
                </li>
              ))}
            </ul>
            {signedOut && (
              <p className="notice success" role="status">
                {signedOut}
              </p>
            )}
            {others > 0 && (
              <ActionButton
                action={async () => {
                  const result = await request<{
                    otherSessionsSignedOut: number;
                  }>('/auth/sessions/revoke-others', {
                    csrf,
                    method: 'POST',
                  });
                  setSignedOut(
                    `Signed out ${result.otherSessionsSignedOut} other ${result.otherSessionsSignedOut === 1 ? 'device' : 'devices'}.`,
                  );
                  setRevision((value) => value + 1);
                }}
              >
                Sign out other devices
              </ActionButton>
            )}
          </>
        ) : (
          <Loading error={sessions.error} />
        )}
      </section>
    </>
  );
}

function TwoStepSection({ csrf }: { csrf: string }) {
  const [revision, setRevision] = useState(0);
  const [settingUp, setSettingUp] = useState(false);
  const [codes, setCodes] = useState<string[]>();
  const status = useRemote<MfaStatus>('/auth/mfa', revision);
  const reload = () => setRevision((value) => value + 1);
  if (!status.data)
    return (
      <section className="card">
        <h2>Two-step sign-in</h2>
        <Loading error={status.error} />
      </section>
    );
  const mfa = status.data;
  return (
    <section className="card">
      <h2>Two-step sign-in</h2>
      {codes ? (
        <RecoveryCodes
          codes={codes}
          done={() => {
            setCodes(undefined);
            reload();
          }}
        />
      ) : mfa.enrolled ? (
        <>
          <p>
            On. Each sign-in asks for a code from your authenticator app. You
            have {mfa.recoveryCodesLeft} recovery{' '}
            {mfa.recoveryCodesLeft === 1 ? 'code' : 'codes'} left.
          </p>
          <ActionButton
            action={async () => {
              const result = await request<{ recoveryCodes: string[] }>(
                '/auth/mfa/recovery-codes',
                { csrf, method: 'POST' },
              );
              setCodes(result.recoveryCodes);
            }}
          >
            Make new recovery codes
          </ActionButton>
        </>
      ) : settingUp ? (
        <TwoStepSetup
          csrf={csrf}
          done={() => {
            setSettingUp(false);
            reload();
          }}
        />
      ) : (
        <>
          <p>
            Off. Turn it on so a stolen password alone can’t open your account.
          </p>
          <button type="button" onClick={() => setSettingUp(true)}>
            Turn on two-step sign-in
          </button>
        </>
      )}
    </section>
  );
}
