import { useState } from 'react';
import { request } from './api';
import { EntryForm } from './components';
import { useRemote } from './useRemote';

const labels = {
  'calendar-days': 'Pay by calendar days (for example 12 of 31 days)',
  'working-days': 'Pay by working days, Monday to Friday',
} as const;

const explanation =
  'Monthly amounts are multiplied by the days covered and divided by the days in the month. Public holidays are not taken into account. Payroll already calculated must be recalculated before approval.';

/**
 * Owner decision on S13 and S14: keep the current method, and say plainly
 * that it is under review. Changes no calculation.
 */
const reviewNote = (
  <p className="notice" role="note">
    Partial-month rules are under review with an accountant. Until the review is
    finished, NAPSA ceilings and PAYE for new starters follow the current
    method: the full monthly NAPSA ceiling applies to part-month pay, and a new
    starter&apos;s PAYE is worked out from January using the opening balances
    you record. Open questions S13 and S14.
  </p>
);

/**
 * The company's partial-month pay method (ADR 0018). Editable with
 * compensation.edit; read-only otherwise. Not shown without company.view.
 */
export function ProrationSetting({
  base,
  csrf,
  canView,
  canEdit,
}: {
  base: string;
  csrf: string;
  /** company.view: without it the policy is not requested at all. */
  canView: boolean;
  canEdit: boolean;
}) {
  const [revision, setRevision] = useState(0);
  const policy = useRemote<{
    prorationMethod: keyof typeof labels;
    version: number;
  }>(canView ? `${base}/payroll-policy` : '', revision);
  if (!policy.data) return null;
  if (!canEdit)
    return (
      <section className="section section--plain">
        <h2>Partial-month pay</h2>
        <p>
          When someone starts, leaves or changes pay mid-month:{' '}
          <strong>{labels[policy.data.prorationMethod]}</strong>.
        </p>
        <p className="muted">{explanation}</p>
        {reviewNote}
      </section>
    );
  return (
    <EntryForm
      key={`policy:${revision}`}
      variant="plain"
      submitVariant="secondary"
      title="Partial-month pay"
      submit="Save proration method"
      fields={[
        {
          name: 'prorationMethod',
          label: 'When someone starts, leaves or changes pay mid-month',
          defaultValue: policy.data.prorationMethod,
          options: Object.entries(labels).map(([value, label]) => ({
            value,
            label,
          })),
        },
      ]}
      action={async (values) => {
        await request(`${base}/payroll-policy`, {
          csrf,
          method: 'PUT',
          body: {
            prorationMethod: values.prorationMethod,
            expectedVersion: policy.data!.version,
          },
        });
        setRevision((v) => v + 1);
        return 'Proration method saved. Recalculate any payroll under review.';
      }}
    >
      <p className="muted">{explanation}</p>
      {reviewNote}
    </EntryForm>
  );
}
