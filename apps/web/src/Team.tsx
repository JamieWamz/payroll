import { useId, useState } from 'react';
import { request } from './api';
import { ActionButton, Loading } from './components';
import { useRemote } from './useRemote';
import { date } from './payroll-types';
import type { CompanyProps } from './Workspace';
import {
  ownerGrantedRoles,
  roleDescriptions,
  twoStepRoles,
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
    /** ADR 0032: temporary access ends at this time. */
    accessExpiresAt?: string | null;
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
  // ISO time the page opened, to tell ended temporary access apart.
  const [openedAt] = useState(() => new Date().toISOString());
  const canGrantAdmins = permissions.includes('users.manage-admins');
  const grantable = (role: string) =>
    canGrantAdmins || !ownerGrantedRoles.includes(role);
  const [inviting, setInviting] = useState(false);
  /** The member whose role is being changed; nothing saves until submit. */
  const [changing, setChanging] = useState<TeamData['members'][number]>();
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
          <RoleDescriptions roles={offered} />
        </Form>
      </Drawer>
      <Drawer
        title={
          changing ? `Change ${changing.displayName}’s role` : 'Change role'
        }
        open={changing !== undefined}
        onClose={() => setChanging(undefined)}
      >
        {changing && (
          <ChangeRole
            member={changing}
            options={[...staffRoles, 'owner'].filter(grantable)}
            onSave={async (role) => {
              await request(`${base}/team/members/${changing.id}/role`, {
                csrf,
                method: 'PUT',
                body: { expectedVersion: changing.version, role },
              });
              setRevision((v) => v + 1);
              setChanging(undefined);
            }}
          />
        )}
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
                      <span className="role-cell">
                        {roleLabels[m.roles[0]!] ?? m.roles[0]}
                        <Button
                          variant="ghost"
                          aria-label={`Change role for ${m.displayName}`}
                          onClick={() => setChanging(m)}
                        >
                          Change role
                        </Button>
                      </span>
                    ),
                },
                {
                  key: 'access',
                  header: 'Access',
                  cell: (m) => (
                    <>
                      <Status value={m.status} />
                      {m.accessExpiresAt && (
                        <small>
                          {' '}
                          {m.accessExpiresAt > openedAt
                            ? `until ${date(m.accessExpiresAt.slice(0, 10))}`
                            : 'temporary access ended'}
                        </small>
                      )}
                    </>
                  ),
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
                      <span className="run-documents">
                        <ActionButton
                          className="text-button"
                          action={async () => {
                            await request(`${base}/team/members/${m.id}`, {
                              csrf,
                              method: 'PATCH',
                              body: {
                                expectedVersion: m.version,
                                status:
                                  m.status === 'active'
                                    ? 'suspended'
                                    : 'active',
                              },
                            });
                            setRevision((v) => v + 1);
                          }}
                        >
                          {m.status === 'active'
                            ? 'Suspend access'
                            : 'Restore access'}
                        </ActionButton>
                        <TemporaryAccess
                          member={m}
                          onSave={async (accessEndsOn) => {
                            await request(`${base}/team/members/${m.id}`, {
                              csrf,
                              method: 'PATCH',
                              body: {
                                expectedVersion: m.version,
                                accessEndsOn,
                              },
                            });
                            setRevision((v) => v + 1);
                          }}
                        />
                      </span>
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

/** What each role can do, under a role choice. */
function RoleDescriptions({ roles }: { roles: readonly string[] }) {
  return (
    <dl className="role-descriptions">
      {roles.map((role) => (
        <div key={role}>
          <dt>{roleLabels[role] ?? role}</dt>
          <dd>
            {roleDescriptions[role]}
            {twoStepRoles.includes(role) &&
              ' Needs an authenticator app to sign in.'}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Choose a new role, read what it allows, then save it. */
function ChangeRole({
  member,
  options,
  onSave,
}: {
  member: TeamData['members'][number];
  options: readonly string[];
  onSave: (role: string) => Promise<void>;
}) {
  const current = member.roles[0] ?? '';
  const others = options.filter((role) => role !== current);
  return (
    <Form
      submitLabel="Change role"
      block
      action={(values) => onSave(values['role'] ?? '')}
    >
      <Field
        label="New role"
        hint={`${member.displayName}’s role is ${roleLabels[current] ?? current}. Nothing changes until you press Change role.`}
      >
        {(control) => (
          <select {...control} name="role" required defaultValue="">
            <option value="">Select…</option>
            {others.map((role) => (
              <option key={role} value={role}>
                {roleLabels[role] ?? role}
              </option>
            ))}
          </select>
        )}
      </Field>
      <RoleDescriptions roles={others} />
    </Form>
  );
}

/**
 * Time-limited access for an implementation partner (ADR 0032): ends by
 * itself on the chosen day, at most 30 days ahead.
 */
function TemporaryAccess({
  member,
  onSave,
}: {
  member: TeamData['members'][number];
  onSave: (accessEndsOn: string | null) => Promise<void>;
}) {
  const ids = useId();
  const [endsOn, setEndsOn] = useState('');
  // Read the clock once, not on every render.
  const [range] = useState(() => {
    const now = Date.now();
    return {
      min: new Date(now + 86_400_000).toISOString().slice(0, 10),
      max: new Date(now + 30 * 86_400_000).toISOString().slice(0, 10),
    };
  });
  const { min, max } = range;
  return (
    <details>
      <summary>Temporary access</summary>
      <label htmlFor={`${ids}-ends`}>Access ends on</label>
      <input
        id={`${ids}-ends`}
        type="date"
        min={min}
        max={max}
        value={endsOn}
        onChange={(e) => setEndsOn(e.target.value)}
      />
      <ActionButton
        className="text-button"
        disabled={!endsOn}
        action={() => onSave(endsOn)}
      >
        Limit access
      </ActionButton>
      {member.accessExpiresAt && (
        <ActionButton className="text-button" action={() => onSave(null)}>
          Remove the limit
        </ActionButton>
      )}
    </details>
  );
}
