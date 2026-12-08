import { useEffect, useRef, useState } from 'react';

import { message, request } from './api';
import {
  sectionFields,
  sectionNames,
  sectionTitles,
  type EmployeeContactDetails,
  type ProfileSection,
  type QueueItem,
  type RequestDetail,
  type SectionValues,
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
  const outcomeRef = useRef<HTMLDivElement>(null);
  const rejectRef = useRef<HTMLDivElement>(null);
  useEffect(() => heading.current?.focus(), [data?.id]);
  // After a decision the buttons are gone: move focus to what happened.
  useEffect(() => {
    if (outcome) outcomeRef.current?.focus();
  }, [outcome]);
  useEffect(() => {
    if (rejecting)
      rejectRef.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [rejecting]);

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
        <div ref={outcomeRef} tabIndex={-1} className="review-outcome">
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
                : 'The employee withdrew this change, or their access ended.'}
          </Notice>
        </div>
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
                  { csrf, body: { expectedVersion: data.version } },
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
            <Button
              variant="secondary"
              data-reject-start=""
              onClick={() => setRejecting(true)}
            >
              Don’t approve…
            </Button>
          </div>
        </>
      )}
      {!decided && !data.ownRequest && rejecting && (
        <div ref={rejectRef}>
          <Form
            aria-label="Don’t approve this change"
            submitLabel="Don’t approve"
            busyLabel="Saving…"
            secondary={
              <Button
                variant="ghost"
                onClick={() => {
                  setRejecting(false);
                  window.requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLButtonElement>('[data-reject-start]')
                      ?.focus(),
                  );
                }}
              >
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
        </div>
      )}
    </div>
  );
}

function Values({
  section,
  values,
}: {
  section: ProfileSection;
  values: SectionValues;
}) {
  return (
    <dl className="detail-values">
      {sectionFields[section]
        .filter(
          (field) =>
            field.required || values[field.name] || section === 'contact',
        )
        .map((field) => (
          <div key={field.name}>
            <dt>{field.label.replace(' (optional)', '')}</dt>
            <dd className={values[field.name] ? undefined : 'muted'}>
              {values[field.name] || 'Not given'}
            </dd>
          </div>
        ))}
    </dl>
  );
}

/**
 * Contact details and next of kin on a person's profile, for holders of
 * employee.sensitive.view. Shown on request, because each view is recorded
 * in the audit log (ADR 0020). They change only through the employee's
 * reviewed requests.
 */
export function EmployeeContactPanel({
  base,
  employeeId,
}: {
  base: string;
  employeeId: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<EmployeeContactDetails>();
  const first = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (data) first.current?.focus();
  }, [data]);
  return (
    <Section
      title="Contact details and next of kin"
      variant="plain"
      description="Employees keep these up to date from My work, and you review each change. Opening them is recorded."
    >
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
      {data ? (
        <div className="my-details">
          <div className="detail-block">
            <h3 ref={first} tabIndex={-1}>
              {sectionTitles.contact}
            </h3>
            <Values section="contact" values={data.contact} />
          </div>
          <div className="detail-block">
            <h3>{sectionTitles.next_of_kin}</h3>
            <Values section="next_of_kin" values={data.nextOfKin} />
          </div>
        </div>
      ) : (
        <Button
          variant="secondary"
          busy={busy}
          busyLabel="Opening…"
          onClick={() => {
            setBusy(true);
            setError('');
            void request<EmployeeContactDetails>(
              `${base}/employees/${employeeId}/contact-details`,
            )
              .then(setData)
              .catch((problem: unknown) => setError(message(problem)))
              .finally(() => setBusy(false));
          }}
        >
          Show contact details
        </Button>
      )}
    </Section>
  );
}
