import { useState } from 'react';
import { request } from './api';
import { ActionButton, Loading } from './components';
import { Button } from './ui/Button';
import { Notice, StatusBadge } from './ui/Feedback';
import { PasswordField } from './ui/Field';
import { Form } from './ui/Form';
import { Section } from './ui/Layout';
import { useRemote } from './useRemote';
import type { CompanyProps } from './Workspace';
import type { MfaStatus } from './api';
import { RecoveryCodes, TwoStepSetup } from './TwoStep';
import { passwordHint, passwordMinimumLength } from './password-hint';

interface SessionRow {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
}

interface RememberedDevice {
  id: string;
  label: string;
  rememberedAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  current: boolean;
}

const when = new Intl.DateTimeFormat('en-ZM', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Lusaka',
});
const day = new Intl.DateTimeFormat('en-ZM', {
  dateStyle: 'medium',
  timeZone: 'Africa/Lusaka',
});

/** The signed-in person's own password and sessions. */
export function AccountSecurity({ csrf }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  const [signedOut, setSignedOut] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [visible, setVisible] = useState(false);
  const sessions = useRemote<{ sessions: SessionRow[] }>(
    '/auth/sessions',
    revision,
  );
  const others = sessions.data?.sessions.filter((s) => !s.current).length ?? 0;
  const mismatch =
    confirm !== '' && newPassword !== confirm
      ? 'Passwords do not match.'
      : undefined;
  return (
    <div className="settings-stack">
      <TwoStepSection csrf={csrf} />
      <Section
        title="Change your password"
        variant="plain"
        description="Changing your password signs you out on your other devices."
      >
        <Form
          className="narrow-form"
          submitLabel="Change password"
          busyLabel="Changing…"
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
          <PasswordField
            label="Current password"
            name="currentPassword"
            autoComplete="current-password"
            required
            maxLength={256}
          />
          <PasswordField
            label="New password"
            name="newPassword"
            autoComplete="new-password"
            hint={passwordHint}
            required
            minLength={passwordMinimumLength}
            maxLength={256}
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            visible={visible}
            onVisibleChange={setVisible}
          />
          <PasswordField
            label="Confirm new password"
            name="confirm"
            autoComplete="new-password"
            required
            maxLength={256}
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            visible={visible}
            toggle={false}
            {...(mismatch ? { error: mismatch } : {})}
          />
        </Form>
      </Section>
      <Section title="Where you’re signed in" variant="plain">
        {sessions.data ? (
          <>
            <ul className="session-list">
              {sessions.data.sessions.map((session) => (
                <li key={session.id}>
                  <span className="session-name">
                    <strong>
                      {session.current ? 'This device' : 'Another device'}
                    </strong>
                    {session.current && (
                      <StatusBadge tone="success">You are here</StatusBadge>
                    )}
                  </span>
                  <small className="muted">
                    Signed in {when.format(new Date(session.createdAt))} · last
                    active {when.format(new Date(session.lastSeenAt))}
                  </small>
                </li>
              ))}
            </ul>
            {signedOut && (
              <Notice tone="success" role="status">
                {signedOut}
              </Notice>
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
      </Section>
    </div>
  );
}

function TwoStepSection({ csrf }: { csrf: string }) {
  const [revision, setRevision] = useState(0);
  const [settingUp, setSettingUp] = useState(false);
  const [codes, setCodes] = useState<string[]>();
  const status = useRemote<MfaStatus>('/auth/mfa', revision);
  const reload = () => setRevision((value) => value + 1);
  const mfa = status.data;
  return (
    <Section
      title="Two-step sign-in"
      variant="plain"
      actions={
        mfa && (
          <StatusBadge tone={mfa.enrolled ? 'success' : 'warning'}>
            {mfa.enrolled ? 'On' : 'Off'}
          </StatusBadge>
        )
      }
    >
      {!mfa ? (
        <Loading error={status.error} />
      ) : codes ? (
        <RecoveryCodes
          codes={codes}
          done={() => {
            setCodes(undefined);
            reload();
          }}
        />
      ) : mfa.enrolled ? (
        <div className="section-body">
          <p>
            Sign-ins ask for a code from your authenticator app, except on
            devices you chose to remember. You have {mfa.recoveryCodesLeft}{' '}
            recovery {mfa.recoveryCodesLeft === 1 ? 'code' : 'codes'} left.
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
          <RememberedDevices csrf={csrf} />
        </div>
      ) : settingUp ? (
        <TwoStepSetup
          csrf={csrf}
          done={() => {
            setSettingUp(false);
            reload();
          }}
        />
      ) : (
        <div className="section-body">
          <p>Turn it on so a stolen password alone can’t open your account.</p>
          <Button onClick={() => setSettingUp(true)}>
            Turn on two-step sign-in
          </Button>
        </div>
      )}
    </Section>
  );
}

/**
 * ADR 0037: browsers that skip the code for 30 days. A changed password or
 * a new authenticator app also forgets them.
 */
function RememberedDevices({ csrf }: { csrf: string }) {
  const [revision, setRevision] = useState(0);
  const [forgotten, setForgotten] = useState('');
  const remote = useRemote<{ devices: RememberedDevice[] }>(
    '/auth/mfa/remembered-devices',
    revision,
  );
  if (!remote.data) return <Loading error={remote.error} />;
  const devices = remote.data.devices;
  return (
    <div className="remembered-devices">
      <h3>Remembered devices</h3>
      {devices.length === 0 ? (
        <p className="muted">None. Every sign-in asks for a code.</p>
      ) : (
        <ul className="session-list" aria-label="Remembered devices">
          {devices.map((device) => (
            <li key={device.id}>
              <span className="session-name">
                <strong>{device.label}</strong>
                {device.current && (
                  <StatusBadge tone="success">This device</StatusBadge>
                )}
              </span>
              <small className="muted">
                Remembered {when.format(new Date(device.rememberedAt))}, until{' '}
                {day.format(new Date(device.expiresAt))}
              </small>
            </li>
          ))}
        </ul>
      )}
      {forgotten && (
        <Notice tone="success" role="status">
          {forgotten}
        </Notice>
      )}
      {devices.length > 0 && (
        <ActionButton
          action={async () => {
            const result = await request<{ forgotten: number }>(
              '/auth/mfa/remembered-devices/forget',
              { csrf, method: 'POST' },
            );
            setForgotten(
              `Forgot ${result.forgotten} ${result.forgotten === 1 ? 'device' : 'devices'}. Each will ask for a code at the next sign-in.`,
            );
            setRevision((value) => value + 1);
          }}
        >
          Forget all devices
        </ActionButton>
      )}
    </div>
  );
}
