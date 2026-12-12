import { useId, useState } from 'react';
import { request } from './api';
import { ActionButton, DataTable, EntryForm, Loading } from './components';
import {
  dateRange,
  dayCount,
  leaveStatus,
  type LeaveBalance,
  type LeaveRequest,
} from './leave-format';
import { Button } from './ui/Button';
import { Notice } from './ui/Feedback';
import { Section } from './ui/Layout';
import { useRemote } from './useRemote';
import type { CompanyProps } from './Workspace';

interface LeaveType {
  id: string;
  code: string;
  name: string;
  paid: boolean;
  entitlementDays: string | null;
  accrual: 'yearly' | 'monthly';
  active: boolean;
  version: number;
}

/**
 * Leave for HR and approvers (ADR 0026): requests to decide, everyone's
 * leave, leave types and one person's balances with adjustments.
 */
export function Leave({ base, csrf, permissions }: CompanyProps) {
  const can = (permission: string) =>
    !permissions || permissions.includes(permission);
  const ids = useId();
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<'pending' | 'approved' | 'all'>(
    'pending',
  );
  const [offset, setOffset] = useState(0);
  const pageSize = 50;
  const list = useRemote<{ items: LeaveRequest[]; total: number }>(
    `${base}/leave-requests?status=${status}&limit=${pageSize}&offset=${offset}`,
    revision,
  );
  const types = useRemote<{ items: LeaveType[] }>(
    `${base}/leave-types`,
    revision,
  );
  const changed = () => setRevision((v) => v + 1);

  return (
    <div className="settings-stack">
      <Section title="Leave requests" variant="plain">
        <div className="toolbar">
          <div className="field">
            <label htmlFor={`${ids}-status`}>Show</label>
            <select
              id={`${ids}-status`}
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as typeof status);
                setOffset(0);
              }}
            >
              <option value="pending">Waiting for a decision</option>
              <option value="approved">Approved</option>
              <option value="all">All requests</option>
            </select>
          </div>
        </div>
        {!list.data ? (
          <Loading error={list.error} />
        ) : (
          <>
            <DataTable
              caption="Leave requests"
              empty={
                status === 'pending'
                  ? 'No leave is waiting for a decision.'
                  : 'No leave requests.'
              }
              phoneColumns={[0, 1, 4]}
              columns={['Person', 'When', 'Type', 'Days', '']}
              rows={list.data.items.map((r) => [
                <span className="run-person">
                  <strong>{r.name}</strong>
                  <small>
                    {r.employeeNumber}
                    {r.reason ? ` · ${r.reason}` : ''}
                  </small>
                </span>,
                dateRange(r.startsOn, r.endsOn),
                r.typeName,
                r.days,
                <Decision
                  key={r.id}
                  item={r}
                  base={base}
                  csrf={csrf}
                  canDecide={can('leave.approve')}
                  onChanged={changed}
                />,
              ])}
            />
            {list.data.total > pageSize && (
              <div className="pagination">
                <span>
                  {offset + 1}–{Math.min(offset + pageSize, list.data.total)} of{' '}
                  {list.data.total}
                </span>
                <div className="pagination-buttons">
                  <Button
                    variant="secondary"
                    disabled={offset === 0}
                    onClick={() => setOffset((v) => Math.max(0, v - pageSize))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={offset + pageSize >= list.data.total}
                    onClick={() => setOffset((v) => v + pageSize)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Section>

      <PersonLeave
        base={base}
        csrf={csrf}
        types={types.data?.items ?? []}
        canAdjust={can('employee.edit')}
        revision={revision}
        onChanged={changed}
      />

      <details className="run-more">
        <summary>Leave types</summary>
        <p>
          Your company’s own leave types and yearly entitlements.{' '}
          {/* S11: no statutory defaults until confirmed. */}
          Check them against your contracts and the Employment Code Act; none
          are filled in for you.
        </p>
        {!types.data ? (
          <Loading error={types.error} />
        ) : (
          <DataTable
            caption="Leave types"
            empty="No leave types yet."
            columns={['Type', 'Paid', 'Each year', 'Earned', '']}
            rows={types.data.items.map((t) => [
              `${t.name} (${t.code})${t.active ? '' : ', not offered'}`,
              t.paid ? 'Paid' : 'Unpaid',
              dayCount(t.entitlementDays),
              t.accrual === 'monthly' ? 'Monthly' : 'At the start of the year',
              can('employee.edit') ? (
                <ActionButton
                  action={async () => {
                    await request(`${base}/leave-types/${t.id}`, {
                      csrf,
                      method: 'PATCH',
                      body: { expectedVersion: t.version, active: !t.active },
                    });
                    changed();
                  }}
                >
                  {t.active ? 'Stop offering' : 'Offer again'}
                </ActionButton>
              ) : (
                ''
              ),
            ])}
          />
        )}
        {can('employee.edit') && (
          <EntryForm
            title="Add a leave type"
            submit="Add leave type"
            submitVariant="secondary"
            fields={[
              { name: 'name', label: 'Name, for example Annual leave' },
              { name: 'code', label: 'Short code, for example ANNUAL' },
              {
                name: 'entitlementDays',
                label: 'Days each year (empty for no limit)',
                optional: true,
              },
              {
                name: 'accrual',
                label: 'Days are earned',
                options: [
                  { value: 'yearly', label: 'At the start of the year' },
                  { value: 'monthly', label: 'Month by month' },
                ],
              },
              {
                name: 'paid',
                label: 'Pay',
                options: [
                  { value: 'true', label: 'Paid' },
                  { value: 'false', label: 'Unpaid' },
                ],
              },
            ]}
            action={async (values) => {
              await request(`${base}/leave-types`, {
                csrf,
                body: {
                  name: values.name,
                  code: values.code,
                  entitlementDays: values.entitlementDays?.trim()
                    ? values.entitlementDays.trim()
                    : null,
                  accrual: values.accrual || 'yearly',
                  paid: values.paid !== 'false',
                },
              });
              changed();
              return 'Leave type added.';
            }}
          />
        )}
      </details>
    </div>
  );
}

function Decision({
  item,
  base,
  csrf,
  canDecide,
  onChanged,
}: {
  item: LeaveRequest;
  base: string;
  csrf: string;
  canDecide: boolean;
  onChanged: () => void;
}) {
  const [note, setNote] = useState('');
  const ids = useId();
  if (!canDecide || (item.status !== 'pending' && item.status !== 'approved'))
    return <>{leaveStatus[item.status] ?? item.status}</>;
  const send = async (path: string, body: Record<string, unknown>) => {
    await request(`${base}/leave-requests/${item.id}/${path}`, {
      csrf,
      body: { expectedVersion: item.version, note, ...body },
    });
    onChanged();
  };
  return (
    <span className="leave-decision">
      <label className="visually-hidden" htmlFor={`${ids}-note`}>
        Note for {item.name}
      </label>
      <input
        id={`${ids}-note`}
        placeholder={item.status === 'pending' ? 'Note (optional)' : 'Reason'}
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {item.status === 'pending' ? (
        <>
          <ActionButton
            className="primary"
            action={() => send('decide', { approve: true })}
          >
            Approve
          </ActionButton>
          <ActionButton action={() => send('decide', { approve: false })}>
            Decline
          </ActionButton>
        </>
      ) : (
        <ActionButton action={() => send('cancel', {})}>
          Cancel leave
        </ActionButton>
      )}
    </span>
  );
}

function PersonLeave({
  base,
  csrf,
  types,
  canAdjust,
  revision,
  onChanged,
}: {
  base: string;
  csrf: string;
  types: LeaveType[];
  canAdjust: boolean;
  revision: number;
  onChanged: () => void;
}) {
  const ids = useId();
  const [search, setSearch] = useState('');
  const [personId, setPersonId] = useState('');
  const matches = useRemote<{
    items: {
      id: string;
      employeeNumber: string;
      givenName: string;
      familyName: string;
    }[];
  }>(
    search.trim().length >= 2
      ? `${base}/employees?limit=10&search=${encodeURIComponent(search.trim())}`
      : '',
  );
  const person = useRemote<{
    year: number;
    balances: LeaveBalance[];
    adjustments: {
      id: string;
      leaveTypeId: string;
      days: string;
      reason: string;
    }[];
  }>(personId ? `${base}/employees/${personId}/leave` : '', revision);

  return (
    <Section title="One person’s leave" variant="plain">
      <div className="toolbar">
        <div className="field toolbar-search">
          <label htmlFor={`${ids}-person`}>Find a person</label>
          <input
            id={`${ids}-person`}
            type="search"
            list={`${ids}-people`}
            placeholder="Name or employee number"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              const found = (matches.data?.items ?? []).find(
                (m) =>
                  `${m.employeeNumber} ${m.givenName} ${m.familyName}` ===
                  e.target.value,
              );
              if (found) setPersonId(found.id);
            }}
          />
          <datalist id={`${ids}-people`}>
            {(matches.data?.items ?? []).map((m) => (
              <option
                key={m.id}
                value={`${m.employeeNumber} ${m.givenName} ${m.familyName}`}
              />
            ))}
          </datalist>
        </div>
      </div>
      {personId &&
        (!person.data ? (
          <Loading error={person.error} />
        ) : (
          <>
            <DataTable
              caption={`Balances in ${person.data.year}`}
              columns={[
                'Type',
                'Available',
                'Earned',
                'Adjusted',
                'Taken',
                'Waiting',
              ]}
              rows={person.data.balances.map((b) => [
                b.name,
                dayCount(b.available),
                dayCount(b.accrued),
                b.adjustments,
                b.taken,
                b.pending,
              ])}
            />
            {canAdjust && types.length > 0 && (
              <EntryForm
                title="Adjust a balance"
                submit="Save adjustment"
                submitVariant="secondary"
                description={
                  <Notice>
                    For days carried over, agreed extra days or corrections. Use
                    a minus sign to take days away, for example -1.
                  </Notice>
                }
                fields={[
                  {
                    name: 'leaveTypeId',
                    label: 'Type',
                    options: types.map((t) => ({ value: t.id, label: t.name })),
                  },
                  { name: 'days', label: 'Days, for example 2 or -0.5' },
                  { name: 'reason', label: 'Reason' },
                ]}
                action={async (values) => {
                  await request(
                    `${base}/employees/${personId}/leave-adjustments`,
                    {
                      csrf,
                      body: {
                        leaveTypeId: values.leaveTypeId || types[0]!.id,
                        year: person.data!.year,
                        days: values.days,
                        reason: values.reason,
                      },
                    },
                  );
                  onChanged();
                  return 'Balance adjusted.';
                }}
              />
            )}
          </>
        ))}
    </Section>
  );
}
