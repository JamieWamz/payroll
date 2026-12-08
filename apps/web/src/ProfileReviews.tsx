import { useEffect, useRef, useState } from 'react';

import { message, request } from './api';
import {
  sectionFields,
  sectionNames,
  sectionTitles,
  type QueueItem,
  type RequestDetail,
} from './profile-types';
import { BackButton } from './ui/BackButton';
import { Button } from './ui/Button';
import { ErrorState, LoadingState, Notice } from './ui/Feedback';
import { TextField } from './ui/Field';
import { Form } from './ui/Form';
import { PageActions, Section } from './ui/Layout';
import { useRemote } from './useRemote';
import './ui/profile.css';

const dateFormat = new Intl.DateTimeFormat('en-ZM', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const shortDate = (instant: string) => dateFormat.format(new Date(instant));

/**
 * Changes employees asked for, waiting for review (ADR 0020). Shown on
 * People to members who can edit employees; hidden when there are none.
 */
export function ProfileReviewQueue({
  base,
  revision,
  onOpen,
}: {
  base: string;
  revision: number;
  onOpen: (id: string) => void;
}) {
  const { data, error } = useRemote<{ items: QueueItem[] }>(
    `${base}/profile-requests?status=pending`,
    revision,
  );
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data?.items.length) return null;
  return (
    <Section
      title={`Changes to review (${data.items.length})`}
      variant="plain"
      description="Employees asked to change their details. Nothing changes until you approve."
    >
      <ul className="review-list">
        {data.items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              data-review={item.id}
              onClick={() => onOpen(item.id)}
            >
              <span>
                {item.employee.name}
                <small>
                  {item.employee.employeeNumber} · asked on{' '}
                  {shortDate(item.createdAt)}
                </small>
              </span>
              <span>{sectionTitles[item.section]}</span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** One request: current and proposed values, then approve or reject. */
export function ProfileReview({
  base,
  csrf,
  requestId,
  back,
}: {
  base: string;
  csrf: string;
  requestId: string;
  back: (changed: boolean) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [rejecting, setRejecting] = useState(false);
  const [approving, setApproving] = useState(false);
  const [failure, setFailure] = useState('');
  const [outcome, setOutcome] = useState<{
    status: 'approved' | 'rejected';
    openRuns: number;
  }>();
  const heading = useRef<HTMLHeadingElement>(null);
  const { data, error } = useRemote<RequestDetail>(
    `${base}/profile-requests/${requestId}`,
    revision,
  );
  useEffect(() => heading.current?.focus(), [data?.id]);

  if (error)
    return (
      <>
        <BackButton onClick={() => back(false)}>Back to People</BackButton>
        <ErrorState
          message={error}
          onRetry={() => setRevision((value) => value + 1)}
        />
      </>
    );
  if (!data) return <LoadingState label="Loading the change…" />;

  const section = data.section;
  const fields = sectionFields[section].filter(
    (field) =>
      field.required ||
      data.current[field.name] ||
      data.proposed[field.name] ||
      section === 'contact',
  );
  const decided =
    outcome?.status ?? (data.status === 'pending' ? null : data.status);

  return (
    <div className="profile-review">
      <BackButton onClick={() => back(outcome !== undefined)}>
        Back to People
      </BackButton>
      <h2 ref={heading} tabIndex={-1}>
        {data.employee.name}: {sectionNames[section]}
      </h2>
      <p className="muted">
        Employee number {data.employee.employeeNumber} · asked on{' '}
        {shortDate(data.createdAt)}
      </p>
      <table className="review-compare">
        <caption className="visually-hidden">
          Current and proposed {sectionNames[section]}
        </caption>
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Now</th>
            <th scope="col">Proposed</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => {
            const now = data.current[field.name] ?? '';
            const next = data.proposed[field.name] ?? '';
            const changed = now !== next;
            return (
              <tr key={field.name}>
                <th scope="row">{field.label.replace(' (optional)', '')}</th>
                <td>{now || '—'}</td>
                <td className={changed ? 'changed' : undefined}>
                  {next || '—'}
                  {changed && (
                    <span className="visually-hidden"> (changed)</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {section === 'bank' && data.status === 'pending' && (
        <Notice tone="warning" title="Check this change with the employee">
          Pay goes to the new account from the next payroll. Confirm it with the
          employee in person or by phone before approving; they have also been
          emailed about it.
          {data.openRuns > 0 &&
            ` ${data.openRuns === 1 ? 'A payroll that includes them is' : `${data.openRuns} payrolls that include them are`} calculated but not finalized: approving means recalculating ${data.openRuns === 1 ? 'it' : 'them'} before finalizing.`}
        </Notice>
      )}
      {decided && (
        <Notice
          tone={decided === 'approved' ? 'success' : 'info'}
          role="status"
        >
          {decided === 'approved'
            ? `Approved. The ${sectionNames[section]} is updated${
                outcome && outcome.openRuns > 0
                  ? '. Recalculate the open payroll before finalizing it.'
                  : '.'
              }`
            : decided === 'rejected'
              ? 'Not approved. The employee can see your reason.'
              : 'The employee withdrew this change.'}
        </Notice>
      )}
      {!decided && data.ownRequest && (
        <Notice tone="info">
          This change is to your own details. Another reviewer has to decide it.
        </Notice>
      )}
      {!decided && !data.ownRequest && !rejecting && (
        <>
          {failure && (
            <Notice tone="danger" role="alert">
              {failure}
            </Notice>
          )}
          <PageActions>
            <Button
              busy={approving}
              busyLabel="Approving…"
              onClick={() => {
                setApproving(true);
                setFailure('');
                void request<{ status: 'approved'; openRuns: number }>(
                  `${base}/profile-requests/${requestId}/approve`,
                  { csrf, body: {} },
                )
                  .then((result) => setOutcome(result))
                  .catch((problem: unknown) => setFailure(message(problem)))
                  .finally(() => setApproving(false));
              }}
            >
              Approve change
            </Button>
          </PageActions>
          <div className="review-actions">
            <Button variant="secondary" onClick={() => setRejecting(true)}>
              Don’t approve…
            </Button>
          </div>
        </>
      )}
      {!decided && !data.ownRequest && rejecting && (
        <Form
          aria-label="Don’t approve this change"
          submitLabel="Don’t approve"
          busyLabel="Saving…"
          secondary={
            <Button variant="ghost" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
          }
          action={async ({ note }) => {
            const result = await request<{
              status: 'rejected';
              openRuns: number;
            }>(`${base}/profile-requests/${requestId}/reject`, {
              csrf,
              body: { note: note ?? '' },
            });
            setRejecting(false);
            setOutcome(result);
          }}
        >
          <TextField
            name="note"
            label="Reason the employee will see"
            hint="For example: the account name doesn’t match your name on record."
            required
            maxLength={500}
          />
        </Form>
      )}
    </div>
  );
}
