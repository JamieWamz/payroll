import { useId, useState } from 'react';
import { download, request, uploadDocument } from './api';
import { ActionButton, DataTable, Loading } from './components';
import { longDate } from './readiness';
import { EmptyState, Notice } from './ui/Feedback';
import { Section } from './ui/Layout';
import { useRemote } from './useRemote';

interface EmployeeDocument {
  id: string;
  title: string;
  category: string;
  fileName: string;
  byteSize: number;
  sharedWithEmployee: boolean;
  acknowledgementRequired: boolean;
  acknowledgedAt: string | null;
  uploadedAt: string;
  removedAt: string | null;
  version: number;
}

const categoryNames: Record<string, string> = {
  contract: 'Contract',
  letter: 'Letter',
  certificate: 'Certificate',
  policy: 'Policy',
  identity: 'Identity document',
  other: 'Other',
};
const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const day = (iso: string) => longDate(iso.slice(0, 10));

/** HR's view of one employee's documents (ADR 0027). */
export function EmployeeDocuments({
  base,
  csrf,
  employeeId,
  canUpload,
}: {
  base: string;
  csrf: string;
  employeeId: string;
  canUpload: boolean;
}) {
  const ids = useId();
  const root = `${base}/employees/${employeeId}/documents`;
  const [revision, setRevision] = useState(0);
  const { data, error } = useRemote<{ items: EmployeeDocument[] }>(
    root,
    revision,
  );
  const [file, setFile] = useState<File>();
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('contract');
  const [share, setShare] = useState(false);
  const [acknowledge, setAcknowledge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{
    tone: 'success' | 'danger';
    text: string;
  }>();

  return (
    <section aria-labelledby={`${ids}-title`}>
      <h3 id={`${ids}-title`}>Documents</h3>
      <p className="muted">
        Contracts, letters and certificates kept with this person’s record. PDF,
        PNG or JPEG, up to 5 MB. Only documents you share are visible to the
        employee.
      </p>
      {!data ? (
        <Loading error={error} />
      ) : (
        <DataTable
          caption="Documents"
          empty="No documents yet."
          phoneColumns={[0, 2]}
          columns={['Document', 'Shared', '']}
          rows={data.items.map((d) => [
            <span className="run-person">
              <strong>{d.title}</strong>
              <small>
                {categoryNames[d.category] ?? d.category}, {size(d.byteSize)},{' '}
                {day(d.uploadedAt)}
                {d.removedAt ? `, removed ${day(d.removedAt)}` : ''}
              </small>
            </span>,
            !d.sharedWithEmployee
              ? 'Not shared'
              : d.acknowledgementRequired
                ? d.acknowledgedAt
                  ? `Acknowledged ${day(d.acknowledgedAt)}`
                  : 'Waiting for acknowledgement'
                : 'Shared',
            d.removedAt ? (
              ''
            ) : (
              <span className="run-documents">
                <ActionButton
                  action={() => download(`${root}/${d.id}/file`, d.fileName)}
                >
                  Download
                </ActionButton>
                {canUpload && (
                  <ActionButton
                    action={async () => {
                      await request(`${root}/${d.id}/remove`, {
                        csrf,
                        body: { expectedVersion: d.version },
                      });
                      setRevision((v) => v + 1);
                    }}
                  >
                    Remove
                  </ActionButton>
                )}
              </span>
            ),
          ])}
        />
      )}
      {canUpload && (
        <form
          className="run-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!file || busy) return;
            setBusy(true);
            setMessage(undefined);
            void uploadDocument(root, file, csrf, {
              title: title || file.name,
              category,
              share,
              acknowledge,
            })
              .then(() => {
                setMessage({ tone: 'success', text: 'Document added.' });
                setTitle('');
                setFile(undefined);
                setRevision((v) => v + 1);
              })
              .catch((e: unknown) =>
                setMessage({
                  tone: 'danger',
                  text: e instanceof Error ? e.message : String(e),
                }),
              )
              .finally(() => setBusy(false));
          }}
        >
          <div className="form-field">
            <label htmlFor={`${ids}-file`}>File</label>
            <input
              id={`${ids}-file`}
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
              onChange={(e) => setFile(e.target.files?.[0])}
            />
          </div>
          <div className="form-field">
            <label htmlFor={`${ids}-name`}>Title</label>
            <input
              id={`${ids}-name`}
              maxLength={120}
              placeholder="For example Employment contract 2026"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="form-field">
            <label htmlFor={`${ids}-category`}>Kind</label>
            <select
              id={`${ids}-category`}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {Object.entries(categoryNames).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={share}
              onChange={(e) => setShare(e.target.checked)}
            />
            Share with the employee in My Work
          </label>
          {share && (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={acknowledge}
                onChange={(e) => setAcknowledge(e.target.checked)}
              />
              Ask them to confirm they have read it
            </label>
          )}
          {message && (
            <Notice
              tone={message.tone}
              role={message.tone === 'danger' ? 'alert' : 'status'}
            >
              {message.text}
            </Notice>
          )}
          <button type="submit" className="secondary" disabled={!file || busy}>
            Add document
          </button>
        </form>
      )}
    </section>
  );
}

/** The employee's shared documents in My Work (ADR 0027). */
export function MyDocuments({ base, csrf }: { base: string; csrf: string }) {
  const [revision, setRevision] = useState(0);
  const { data, error } = useRemote<{ items: EmployeeDocument[] }>(
    `${base}/me/documents`,
    revision,
  );
  if (!data) return <Loading error={error} />;
  if (!data.items.length)
    return (
      <EmptyState title="No documents yet">
        <p>Contracts, letters and policies HR shares with you appear here.</p>
      </EmptyState>
    );
  return (
    <Section title="Documents from HR" variant="plain">
      <DataTable
        caption="Documents from HR"
        phoneColumns={[0, 1]}
        columns={['Document', '']}
        rows={data.items.map((d) => [
          <span className="run-person">
            <strong>{d.title}</strong>
            <small>
              {categoryNames[d.category] ?? d.category}, {day(d.uploadedAt)}
              {d.acknowledgedAt
                ? `, you confirmed it ${day(d.acknowledgedAt)}`
                : ''}
            </small>
          </span>,
          <span className="run-documents">
            <ActionButton
              action={() =>
                download(`${base}/me/documents/${d.id}/file`, d.fileName)
              }
            >
              Download
            </ActionButton>
            {d.acknowledgementRequired && !d.acknowledgedAt && (
              <ActionButton
                className="primary"
                action={async () => {
                  await request(`${base}/me/documents/${d.id}/acknowledge`, {
                    csrf,
                    body: { expectedVersion: d.version },
                  });
                  setRevision((v) => v + 1);
                }}
              >
                I have read it
              </ActionButton>
            )}
          </span>,
        ])}
      />
    </Section>
  );
}
