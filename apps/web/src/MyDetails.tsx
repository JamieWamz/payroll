import { useEffect, useId, useRef, useState } from 'react';

import { message, request } from './api';
import {
  sectionFields,
  sectionNames,
  sectionTitles,
  statusText,
  type OwnProfile,
  type OwnRequest,
  type ProfileSection,
  type SectionValues,
} from './profile-types';
import { Button } from './ui/Button';
import { ErrorState, LoadingState, Notice, StatusBadge } from './ui/Feedback';
import { TextField } from './ui/Field';
import { Form } from './ui/Form';
import { Section } from './ui/Layout';
import { useRemote } from './useRemote';
import './ui/profile.css';

const sections: readonly ProfileSection[] = ['contact', 'next_of_kin', 'bank'];

function valuesOf(
  profile: OwnProfile & { linked: true },
  section: ProfileSection,
) {
  return section === 'contact'
    ? profile.contact
    : section === 'next_of_kin'
      ? profile.nextOfKin
      : profile.bank;
}

/** The values as label and value rows; empty optional rows are left out. */
function ValueList({
  section,
  values,
}: {
  section: ProfileSection;
  values: SectionValues;
}) {
  const shown = sectionFields[section].filter(
    (field) => field.required || values[field.name] || section === 'contact',
  );
  return (
    <dl className="detail-values">
      {shown.map((field) => (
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
 * "Your details" in My Work: contact details, next of kin and the bank
 * account pay goes to. A change is a suggestion HR reviews (ADR 0020);
 * nothing typed here changes a record until it is approved.
 */
export function MyDetails({ base, csrf }: { base: string; csrf: string }) {
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<ProfileSection | null>(null);
  const [sent, setSent] = useState<ProfileSection | null>(null);
  const { data, error } = useRemote<OwnProfile>(`${base}/me/profile`, revision);
  if (error)
    return (
      <Section title="Your details" variant="plain">
        <ErrorState
          message={error}
          onRetry={() => setRevision((value) => value + 1)}
        />
      </Section>
    );
  if (!data)
    return (
      <Section title="Your details" variant="plain">
        <LoadingState label="Loading your details…" />
      </Section>
    );
  if (!data.linked) return null;

  const close = (section: ProfileSection) => {
    setEditing(null);
    window.requestAnimationFrame(() =>
      document
        .querySelector<HTMLButtonElement>(`[data-suggest="${section}"]`)
        ?.focus(),
    );
  };

  return (
    <Section
      title="Your details"
      variant="plain"
      description={
        data.canSuggest
          ? 'Keep these up to date. HR reviews every change before it is saved.'
          : 'Ask HR if any of these need to change.'
      }
    >
      <div className="my-details">
        {sections.map((section) => {
          const latest = data.requests.find((item) => item.section === section);
          const pending = latest?.status === 'pending' ? latest : undefined;
          return (
            <DetailBlock
              key={section}
              base={base}
              csrf={csrf}
              section={section}
              values={valuesOf(data, section)}
              latest={latest}
              pending={pending}
              canSuggest={data.canSuggest}
              editing={editing === section}
              sent={sent === section}
              onEdit={() => {
                setSent(null);
                setEditing(section);
              }}
              onCancel={() => close(section)}
              onChanged={(justSent) => {
                setSent(justSent ? section : null);
                setEditing(null);
                setRevision((value) => value + 1);
              }}
            />
          );
        })}
      </div>
    </Section>
  );
}

function DetailBlock({
  base,
  csrf,
  section,
  values,
  latest,
  pending,
  canSuggest,
  editing,
  sent,
  onEdit,
  onCancel,
  onChanged,
}: {
  base: string;
  csrf: string;
  section: ProfileSection;
  values: SectionValues;
  latest: OwnRequest | undefined;
  pending: OwnRequest | undefined;
  canSuggest: boolean;
  editing: boolean;
  sent: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onChanged: (sent: boolean) => void;
}) {
  const headingId = useId();
  const blockRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Opening the form moves focus to its first field.
  useEffect(() => {
    if (editing)
      blockRef.current?.querySelector<HTMLInputElement>('form input')?.focus();
  }, [editing]);
  // Sending or withdrawing removes the button that was used: the section
  // heading takes focus, so the confirmation that follows is read next.
  const changed = (justSent: boolean) => {
    onChanged(justSent);
    window.requestAnimationFrame(() => headingRef.current?.focus());
  };
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawError, setWithdrawError] = useState('');
  const title = sectionTitles[section];
  return (
    <div
      ref={blockRef}
      className="detail-block"
      role="group"
      aria-labelledby={headingId}
    >
      <div className="detail-block-head">
        <h3 id={headingId} ref={headingRef} tabIndex={-1}>
          {title}
        </h3>
        {pending && (
          <StatusBadge tone="warning">{statusText.pending}</StatusBadge>
        )}
      </div>
      {section === 'bank' && (
        <p className="field-hint">
          Only the last four digits of your account number are shown.
        </p>
      )}
      <ValueList section={section} values={values} />
      {sent && pending && (
        <Notice tone="success" role="status">
          Sent to HR. You’ll get a notification when they decide.
          {section === 'bank' &&
            ' We’ve also emailed your sign-in address, so you know about every bank change.'}
        </Notice>
      )}
      {pending && (
        <div className="detail-pending">
          <p>You asked to change your {sectionNames[section]} to:</p>
          <ValueList section={section} values={pending.proposed} />
          {withdrawError && (
            <Notice tone="danger" role="alert">
              {withdrawError}
            </Notice>
          )}
          <Button
            variant="secondary"
            busy={withdrawing}
            busyLabel="Withdrawing…"
            onClick={() => {
              setWithdrawing(true);
              setWithdrawError('');
              void request(
                `${base}/me/profile/requests/${pending.id}/withdraw`,
                {
                  csrf,
                  body: {},
                },
              )
                .then(() => changed(false))
                .catch((failure: unknown) => setWithdrawError(message(failure)))
                .finally(() => setWithdrawing(false));
            }}
          >
            Withdraw this change
          </Button>
        </div>
      )}
      {!pending && latest?.status === 'rejected' && (
        <Notice tone="warning" title="Your last change was not approved">
          {latest.reviewNote}
        </Notice>
      )}
      {!pending && canSuggest && !editing && (
        <Button
          variant="secondary"
          data-suggest={section}
          aria-label={`Suggest a change to your ${sectionNames[section]}`}
          onClick={onEdit}
        >
          Suggest a change
        </Button>
      )}
      {editing && (
        <Form
          aria-label={`Change your ${sectionNames[section]}`}
          submitLabel="Send to HR for review"
          busyLabel="Sending…"
          secondary={
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          }
          action={async (entered) => {
            await request(`${base}/me/profile/requests`, {
              csrf,
              body: { section, proposed: entered },
            });
            changed(true);
          }}
        >
          {section === 'bank' && (
            <Notice tone="info">
              Your pay goes to the new account only after HR approves it. If a
              payroll is already being prepared, HR recalculates it first.
            </Notice>
          )}
          {sectionFields[section].map(({ name, type, ...field }) => (
            <TextField
              key={name}
              name={name}
              type={type ?? 'text'}
              {...field}
              defaultValue={
                section === 'bank' && name === 'accountNumber'
                  ? ''
                  : (values[name] ?? '')
              }
            />
          ))}
        </Form>
      )}
    </div>
  );
}
