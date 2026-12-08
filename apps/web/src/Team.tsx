import { useState } from 'react';
import { request } from './api';
import { ActionButton, Loading } from './components';
import { useRemote } from './useRemote';
import { date } from './payroll-types';
import type { CompanyProps } from './Workspace';
import {
  ownerGrantedRoles,
  roleDescriptions,
  roleLabels,
  staffRoles,
} from './roles';
import { Button } from './ui/Button';
import { DataList } from './ui/DataList';
import { Drawer } from './ui/Drawer';
import { StatusBadge } from './ui/Feedback';
import { Field, TextField } from './ui/Field';
import { Form } from './ui/Form';
import { PageActions, Section } from './ui/Layout';

interface TeamData {
  currentMembershipId: string;
  members: {
    id: string;
    displayName: string;
    email: string;
    status: string;
    version: number;
    roles: string[];
  }[];
  invitations: {
    id: string;
    email: string;
    role: string;
    status: string;
    expiresAt: string;
    version: number;
  }[];
}

const statusTone: Readonly<
  Record<string, 'success' | 'warning' | 'info' | 'neutral'>
> = {
  active: 'success',
  accepted: 'success',
  pending: 'info',
  suspended: 'warning',
};
const capitalised = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1);
function Status({ value }: { value: string }) {
  return (
    <StatusBadge tone={statusTone[value] ?? 'neutral'}>
      {capitalised(value)}
    </StatusBadge>
  );
}

export function Team({ base, csrf, permissions = [] }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  const canGrantAdmins = permissions.includes('users.manage-admins');
  const grantable = (role: string) =>
    canGrantAdmins || !ownerGrantedRoles.includes(role);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState('');
  const { data, error } = useRemote<TeamData>(`${base}/team`, revision);
  const offered = staffRoles.filter(grantable);
  return (
    <>
      <PageActions>
        <Button onClick={() => setInviting(true)}>Invite team member</Button>
      </PageActions>
      <p className="page-lede">
        Give each person the access their work needs. Only an Owner can grant
        Owner or Administrator access.
      </p>
      <Drawer
        title="Invite someone to your company"
        open={inviting}
        onClose={() => setInviting(false)}
      >
        <Form
          submitLabel="Create invitation link"
          block
          action={async (values) => {
            const result = await request<{ token: string }>(
              `${base}/team/invitations`,
              { csrf, body: values },
            );
            setLink(`${window.location.origin}/#invite=${result.token}`);
            setRevision((v) => v + 1);
            setInviting(false);
          }}
        >
          <TextField
            label="Team member email"
            name="email"
            type="email"
            autoComplete="off"
            required
            maxLength={240}
          />
          <Field
            label="Access role"
            hint="They can do only what this role allows. You can change it later."
          >
            {(control) => (
              <select {...control} name="role" required defaultValue="">
                <option value="">Select…</option>
                {offered.map((value) => (
                  <option key={value} value={value}>
                    {roleLabels[value] ?? value}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <dl className="role-descriptions">
            {offered.map((role) => (
              <div key={role}>
                <dt>{roleLabels[role]}</dt>
                <dd>{roleDescriptions[role]}</dd>
              </div>
            ))}
          </dl>
        </Form>
      </Drawer>
      {link && (
        <Section
          title="Invitation link created"
          className="invitation-result"
          region={false}
          description="We’ve emailed this link to the team member. You can also share it with them directly. It expires in 48 hours and can be used once."
        >
          <div className="invitation-link">
            <TextField
              label="Invitation link"
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="form-actions">
              <ActionButton
                action={async () => {
                  await navigator.clipboard.writeText(link);
                }}
              >
                Copy invitation link
              </ActionButton>
              <Button variant="ghost" onClick={() => setLink('')}>
                Dismiss link
              </Button>
            </div>
          </div>
        </Section>
      )}
      {data ? (
        <>
          <Section title="Members" variant="plain">
            <DataList
              caption="Company members"
              rows={data.members}
              rowKey={(m) => m.id}
              columns={[
                {
                  key: 'person',
                  header: 'Person',
                  primary: true,
                  cell: (m) => (
                    <span className="person-cell">
                      <strong>{m.displayName}</strong>
                      <small>{m.email}</small>
                    </span>
                  ),
                },
                {
                  key: 'role',
                  header: 'Role',
                  cell: (m) =>
                    m.id === data.currentMembershipId ||
                    m.roles.length !== 1 ||
                    !m.roles.every(grantable) ? (
                      m.roles.map((r) => roleLabels[r] ?? r).join(', ')
                    ) : (
                      <RolePicker
                        member={m}
                        options={[...staffRoles, 'owner'].filter(grantable)}
                        onChange={async (role) => {
                          await request(`${base}/team/members/${m.id}/role`, {
                            csrf,
                            method: 'PUT',
                            body: { expectedVersion: m.version, role },
                          });
                          setRevision((v) => v + 1);
                        }}
                      />
                    ),
                },
                {
                  key: 'access',
                  header: 'Access',
                  cell: (m) => <Status value={m.status} />,
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  action: true,
                  cell: (m) =>
                    m.roles.includes('owner') ? (
                      <small>Owners can’t be suspended</small>
                    ) : !m.roles.every(grantable) ? (
                      <small>Only an Owner can change this</small>
                    ) : m.id === data.currentMembershipId ? (
                      <small>Your membership</small>
                    ) : (
                      <ActionButton
                        className="text-button"
                        action={async () => {
                          await request(`${base}/team/members/${m.id}`, {
                            csrf,
                            method: 'PATCH',
                            body: {
                              expectedVersion: m.version,
                              status:
                                m.status === 'active' ? 'suspended' : 'active',
                            },
                          });
                          setRevision((v) => v + 1);
                        }}
                      >
                        {m.status === 'active'
                          ? 'Suspend access'
                          : 'Restore access'}
                      </ActionButton>
                    ),
                },
              ]}
            />
          </Section>
          <Section
            title="Invitations"
            variant="plain"
            description="The latest 100. Revoking a pending link stops it from being accepted."
          >
            <DataList
              caption="Invitation history"
              rows={data.invitations}
              rowKey={(i) => i.id}
              empty="No invitations yet. Invite a team member when you are ready to share payroll work."
              columns={[
                {
                  key: 'email',
                  header: 'Email',
                  primary: true,
                  cell: (i) => i.email,
                },
                {
                  key: 'role',
                  header: 'Role',
                  cell: (i) => roleLabels[i.role] ?? i.role,
                },
                {
                  key: 'status',
                  header: 'Status',
                  cell: (i) => <Status value={i.status} />,
                },
                {
                  key: 'expires',
                  header: 'Expires',
                  cell: (i) => date(i.expiresAt),
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  action: true,
                  cell: (i) =>
                    i.status === 'pending' ? (
                      <ActionButton
                        className="text-button"
                        action={async () => {
                          await request(
                            `${base}/team/invitations/${i.id}/revoke`,
                            { csrf, body: { expectedVersion: i.version } },
                          );
                          setRevision((v) => v + 1);
                          setLink('');
                        }}
                      >
                        Revoke invitation
                      </ActionButton>
                    ) : null,
                },
              ]}
            />
          </Section>
        </>
      ) : (
        <Loading error={error} />
      )}
    </>
  );
}

function RolePicker({
  member,
  options,
  onChange,
}: {
  member: TeamData['members'][number];
  options: readonly string[];
  onChange: (role: string) => Promise<void>;
}) {
  const current = member.roles[0] ?? '';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <span className="action-control">
      <label className="visually-hidden" htmlFor={`role-${member.id}`}>
        Role for {member.displayName}
      </label>
      <select
        id={`role-${member.id}`}
        className="inline-select"
        value={current}
        disabled={busy}
        onChange={(event) => {
          const role = event.currentTarget.value;
          setBusy(true);
          setError('');
          void onChange(role)
            .catch((e: unknown) =>
              setError(e instanceof Error ? e.message : 'Role not changed.'),
            )
            .finally(() => setBusy(false));
        }}
      >
        {[current, ...options.filter((o) => o !== current)].map((role) => (
          <option key={role} value={role}>
            {roleLabels[role] ?? role}
          </option>
        ))}
      </select>
      {error && (
        <span role="alert" className="action-error">
          {error}
        </span>
      )}
    </span>
  );
}
