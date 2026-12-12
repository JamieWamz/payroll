import { useId, useState } from 'react';
import { request } from './api';
import { ActionButton, DataTable, Loading } from './components';
import {
  dateRange,
  dayCount,
  leaveStatus,
  type LeaveBalance,
  type LeaveRequest,
} from './leave-format';
import { Notice } from './ui/Feedback';
import { Section } from './ui/Layout';
import { useRemote } from './useRemote';

interface MyLeaveData {
  year: number;
  types: { id: string; name: string; paid: boolean }[];
  balances: LeaveBalance[];
  requests: LeaveRequest[];
}

/** The employee's own leave in My Work (ADR 0026). */
export function MyLeave({ base, csrf }: { base: string; csrf: string }) {
  const ids = useId();
  const [revision, setRevision] = useState(0);
  const { data, error } = useRemote<MyLeaveData>(`${base}/me/leave`, revision);
  const [typeId, setTypeId] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [halfDay, setHalfDay] = useState(false);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<{
    tone: 'success' | 'danger';
    text: string;
  }>();
  if (!data) return <Loading error={error} />;
  const chosen = typeId || data.types[0]?.id || '';

  return (
    <div className="my-leave">
      {data.balances.length > 0 && (
        <DataTable
          caption={`Leave available in ${data.year}`}
          columns={['Type', 'Available', 'Taken', 'Waiting']}
          rows={data.balances.map((b) => [
            b.name,
            dayCount(b.available),
            dayCount(b.taken),
            dayCount(b.pending),
          ])}
        />
      )}
      {data.types.length === 0 ? (
        <p>Leave types haven’t been set up yet. Ask HR.</p>
      ) : (
        <Section title="Ask for leave" variant="plain">
          <form
            className="run-form"
            onSubmit={(event) => {
              event.preventDefault();
              setMessage(undefined);
              void request<{ days: string }>(`${base}/me/leave/requests`, {
                csrf,
                body: {
                  leaveTypeId: chosen,
                  startsOn,
                  endsOn: halfDay ? startsOn : endsOn || startsOn,
                  halfDay,
                  reason,
                },
              })
                .then((created) => {
                  setMessage({
                    tone: 'success',
                    text: `Sent for approval: ${dayCount(created.days)}.`,
                  });
                  setReason('');
                  setRevision((v) => v + 1);
                })
                .catch((e: unknown) =>
                  setMessage({
                    tone: 'danger',
                    text: e instanceof Error ? e.message : String(e),
                  }),
                );
            }}
          >
            <div className="form-field">
              <label htmlFor={`${ids}-type`}>Type of leave</label>
              <select
                id={`${ids}-type`}
                value={chosen}
                onChange={(e) => setTypeId(e.target.value)}
              >
                {data.types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.paid ? '' : ' (unpaid)'}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor={`${ids}-from`}>First day</label>
              <input
                id={`${ids}-from`}
                type="date"
                required
                value={startsOn}
                onChange={(e) => setStartsOn(e.target.value)}
              />
            </div>
            {!halfDay && (
              <div className="form-field">
                <label htmlFor={`${ids}-to`}>Last day</label>
                <input
                  id={`${ids}-to`}
                  type="date"
                  value={endsOn}
                  min={startsOn || undefined}
                  onChange={(e) => setEndsOn(e.target.value)}
                />
              </div>
            )}
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={halfDay}
                onChange={(e) => setHalfDay(e.target.checked)}
              />
              Half a day
            </label>
            <div className="form-field">
              <label htmlFor={`${ids}-reason`}>
                Note for your approver (optional)
              </label>
              <input
                id={`${ids}-reason`}
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            <p className="muted">
              Only Monday to Friday count. Public holidays are not taken off
              automatically.
            </p>
            {message && (
              <Notice
                tone={message.tone}
                role={message.tone === 'danger' ? 'alert' : 'status'}
              >
                {message.text}
              </Notice>
            )}
            <button type="submit" className="secondary">
              Ask for leave
            </button>
          </form>
        </Section>
      )}
      {/* With no leave types and no history, the line above says it all. */}
      {(data.types.length > 0 || data.requests.length > 0) && (
        <DataTable
          caption={`Your leave in ${data.year}`}
          empty="No leave this year yet."
          phoneColumns={[0, 1]}
          columns={['When', 'Status', 'Type', 'Days', '']}
          rows={data.requests.map((r) => [
            dateRange(r.startsOn, r.endsOn),
            `${leaveStatus[r.status] ?? r.status}${r.decisionNote ? `: ${r.decisionNote}` : ''}`,
            r.typeName,
            r.days,
            r.status === 'pending' ? (
              <ActionButton
                action={async () => {
                  await request(`${base}/me/leave/requests/${r.id}/withdraw`, {
                    csrf,
                    body: { expectedVersion: r.version },
                  });
                  setRevision((v) => v + 1);
                }}
              >
                Withdraw
              </ActionButton>
            ) : (
              ''
            ),
          ])}
        />
      )}
    </div>
  );
}
