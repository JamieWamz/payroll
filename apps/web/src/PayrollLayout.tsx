// The customer's own payroll layout (ADR 0038): kept from an employee
// import, so each payroll downloads in the old sheet's columns and headings.
import { useState } from 'react';
import { download, request } from './api';
import { ActionButton } from './components';
import { useRemote } from './useRemote';
import { Notice } from './ui/Feedback';
import { Section } from './ui/Layout';

export interface PayrollLayoutSummary {
  sourceFileName: string;
  savedAt: string;
  version: number;
  inUse: boolean;
  columns: number;
  unfilled: string[];
}

const savedOn = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Africa/Lusaka',
  }).format(new Date(iso));

/** On a calculated, approved or finalized payroll: the sheet in their layout. */
export function PayrollLayoutDownload({
  base,
  runId,
}: {
  base: string;
  runId: string;
}) {
  const { data } = useRemote<{ layout: PayrollLayoutSummary | null }>(
    `${base}/payroll-layout`,
  );
  const layout = data?.layout;
  if (!layout?.inUse) return null;
  return (
    <div className="layout-download">
      <ActionButton
        action={() =>
          download(
            `${base}/payroll-runs/${runId}/documents/layout-sheet?format=xlsx`,
            'payroll-sheet.xlsx',
          )
        }
      >
        Payroll sheet in your layout
      </ActionButton>
      <p className="muted">
        The same columns and headings as {layout.sourceFileName}, filled with
        this payroll's figures.
        {layout.unfilled.length > 0 &&
          ` Left empty: ${layout.unfilled.join(', ')}.`}
      </p>
    </div>
  );
}

/** In Settings: which layout payroll downloads use, and a way to stop. */
export function PayrollLayoutSetting({
  base,
  csrf,
  canEdit,
}: {
  base: string;
  csrf: string;
  canEdit: boolean;
}) {
  const [revision, setRevision] = useState(0);
  const { data } = useRemote<{ layout: PayrollLayoutSummary | null }>(
    `${base}/payroll-layout`,
    revision,
  );
  const layout = data?.layout;
  if (!layout) return null;
  return (
    <Section
      title="Payroll sheet layout"
      description="Each payroll can be downloaded in the columns of your old payroll sheet."
    >
      {layout.inUse ? (
        <>
          <p>
            From <strong>{layout.sourceFileName}</strong>, saved{' '}
            {savedOn(layout.savedAt)}: {layout.columns} columns.
            {layout.unfilled.length > 0 &&
              ` ZamPayroll leaves these empty: ${layout.unfilled.join(', ')}.`}
          </p>
          {canEdit && (
            <ActionButton
              action={async () => {
                await request(`${base}/payroll-layout/stop`, {
                  csrf,
                  body: { expectedVersion: layout.version },
                });
                setRevision((v) => v + 1);
              }}
            >
              Stop using it
            </ActionButton>
          )}
        </>
      ) : (
        <Notice>
          Not in use. Import a payroll sheet again and keep its layout to use
          one.
        </Notice>
      )}
    </Section>
  );
}
