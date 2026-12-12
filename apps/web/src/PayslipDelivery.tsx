import { useState } from 'react';
import { request } from './api';
import { ActionButton, DataTable, Loading } from './components';
import { Notice } from './ui/Feedback';
import { useRemote } from './useRemote';

interface Deliveries {
  counts: Record<string, number>;
  total: number;
  items: {
    employeeId: string;
    employeeNumber: string;
    name: string;
    emailStatus: string;
    attempts: number;
    lastErrorCode: string | null;
  }[];
}

const labels: Record<string, string> = {
  sent: 'Email sent',
  pending: 'Email waiting to send',
  sending: 'Email sending',
  failed: 'Email failed',
  'no-login': 'No login yet',
  'no-email': 'No email address',
};

/**
 * Who was told their payslip is ready (ADR 0028). Emails carry no pay
 * figures; people sign in to see their payslip.
 */
export function PayslipDelivery({
  path,
  csrf,
  canResend,
}: {
  path: string;
  csrf: string;
  canResend: boolean;
}) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const { data, error } = useRemote<Deliveries>(
    `${path}/payslip-deliveries`,
    revision,
  );
  if (!data) return <Loading error={error} />;
  if (!data.total) return null;
  const summary = Object.entries(data.counts)
    .map(([status, count]) => `${labels[status] ?? status}: ${count}`)
    .join(' · ');
  const needsAttention = data.items.filter((i) =>
    ['failed', 'no-login', 'no-email'].includes(i.emailStatus),
  );
  return (
    <details className="run-more" open={(data.counts.failed ?? 0) > 0}>
      <summary>Payslip notices</summary>
      <p>
        Everyone with a login was told in the app and by email that their
        payslip is ready. The email has no pay figures. {summary}.
      </p>
      {needsAttention.length > 0 && (
        <DataTable
          caption="People to follow up"
          columns={['Person', 'Status']}
          rows={needsAttention.map((i) => [
            `${i.name} (${i.employeeNumber})`,
            i.emailStatus === 'failed' && i.lastErrorCode
              ? `${labels.failed} after ${i.attempts} tries`
              : (labels[i.emailStatus] ?? i.emailStatus),
          ])}
        />
      )}
      {(data.counts['no-login'] ?? 0) > 0 && (
        <p className="muted">
          People without a login can be invited from their profile in People.
          Send again once they have joined.
        </p>
      )}
      {notice && <Notice role="status">{notice}</Notice>}
      {canResend && (
        <ActionButton
          action={async () => {
            const result = await request<{ queued: number }>(
              `${path}/payslip-deliveries/resend`,
              { csrf, body: {} },
            );
            setNotice(
              result.queued
                ? `Sent again to ${result.queued} ${result.queued === 1 ? 'person' : 'people'}.`
                : 'Nobody needed it sent again.',
            );
            setRevision((v) => v + 1);
          }}
        >
          Send again where it failed
        </ActionButton>
      )}
    </details>
  );
}
