import { useState } from 'react';
import { request } from './api';
import { ActionButton, DataTable, EntryForm, Loading } from './components';
import { useRemote } from './useRemote';
import { date } from './payroll-types';
import type { CompanyProps } from './Workspace';
import {
  ownerGrantedRoles,
  roleDescriptions,
  roleLabels,
  staffRoles,
} from './roles';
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
export function Team({ base, csrf, permissions = [] }: CompanyProps) {
  const [revision, setRevision] = useState(0);
  const canGrantAdmins = permissions.includes('users.manage-admins');
  const grantable = (role: string) =>
    canGrantAdmins || !ownerGrantedRoles.includes(role);
  const [inviting, setInviting] = useState(false);
  const [link, setLink] = useState('');
  const { data, error } = useRemote<TeamData>(`${base}/team`, revision);
  return (
    <>
      <div className="page-intro">
        <p>
          Give each person the access their work needs. Only an Owner can grant
          Owner or Administrator access.
        </p>
        <button onClick={() => setInviting(!inviting)}>
          {inviting ? 'Close invitation form' : 'Invite team member'}
        </button>
      </div>
      {inviting && (
        <EntryForm
          title="Invite someone to your company"
          submit="Create invitation link"
          fields={[
            { name: 'email', label: 'Team member email', type: 'email' },
            {
              name: 'role',
              label: 'Access role',
              options: staffRoles.filter(grantable).map((value) => ({
                value,
                label: roleLabels[value] ?? value,
              })),
            },
          ]}
          action={async (values) => {
            const result = await request<{ token: string }>(
              `${base}/team/invitations`,
              { csrf, body: values },
            );
            setLink(`${window.location.origin}/#invite=${result.token}`);
            setRevision((v) => v + 1);
            setInviting(false);
            return '';
          }}
        >
          <dl className="role-descriptions">
            {staffRoles.filter(grantable).map((role) => (
              <div key={role}>
                <dt>{roleLabels[role]}</dt>
                <dd>{roleDescriptions[role]}</dd>
              </div>
            ))}
          </dl>
        </EntryForm>
      )}
      {link && (
        <section className="card invitation-result">
          <h2>Invitation link created</h2>
          <p>
            We’ve emailed this link to the team member. You can also share it
            with them directly. It expires in 48 hours and can be used once.
          </p>
          <label>
            Invitation link
            <input
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
          <div className="import-actions">
            <ActionButton
              action={async () => {
                await navigator.clipboard.writeText(link);
              }}
            >
              Copy invitation link
            </ActionButton>
            <button className="text-button" onClick={() => setLink('')}>
              Dismiss link
            </button>
          </div>
        </section>
      )}
      {data ? (
        <>
          <section className="card">
            <h2>Company members</h2>
            <DataTable
              columns={['Person', 'Email', 'Role', 'Access', '']}
              rows={data.members.map((m) => [
                <strong>{m.displayName}</strong>,
                m.email,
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
                <span className={`badge ${m.status}`}>{m.status}</span>,
                m.roles.includes('owner') ? (
                  <small>Owners can’t be suspended</small>
                ) : !m.roles.every(grantable) ? (
                  <small>Only an Owner can change this</small>
                ) : m.id === data.currentMembershipId ? (
                  <small>Your membership</small>
                ) : (
                  <ActionButton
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
              ])}
            />
          </section>
          <section className="card">
            <h2>Invitation history</h2>
            <p className="muted">
              Latest 100 invitations. Revoking a pending link prevents it from
              being accepted.
            </p>
            <DataTable
              columns={['Email', 'Role', 'Status', 'Expires', '']}
              empty="No invitations yet. Invite a team member when you are ready to share payroll work."
              rows={data.invitations.map((i) => [
                i.email,
                roleLabels[i.role] ?? i.role,
                <span className={`badge ${i.status}`}>{i.status}</span>,
                date(i.expiresAt),
                i.status === 'pending' ? (
                  <ActionButton
                    action={async () => {
                      await request(`${base}/team/invitations/${i.id}/revoke`, {
                        csrf,
                        body: { expectedVersion: i.version },
                      });
                      setRevision((v) => v + 1);
                      setLink('');
                    }}
                  >
                    Revoke invitation
                  </ActionButton>
                ) : null,
              ])}
            />
          </section>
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
