import { useId, useState } from 'react';
import { download, request, uploadFile } from './api';
import { ActionButton, DataTable, Loading } from './components';
import { currency } from './payroll-types';
import { Button } from './ui/Button';
import { Notice } from './ui/Feedback';
import { useRemote } from './useRemote';

type Status =
  'same' | 'different' | 'only-in-file' | 'only-in-zampayroll' | 'unreadable';
type Amounts = {
  previous: string | null;
  current: string | null;
  difference: string | null;
};
interface Comparison {
  id: string;
  fileName: string;
  revision: number;
  expired: boolean;
  expiresAt: string;
  state: { sheet: number; headerRow: number; columns: Record<string, number> };
  sheets: { index: number; name: string; hidden: boolean }[];
  headers: string[];
  fields: { key: string; label: string }[];
  counts: Partial<Record<Status, number>>;
  compared: string[];
  totals: Record<string, Amounts>;
  page: { matching: number; offset: number; limit: number };
  lines: {
    status: Status;
    rowNumber: number | null;
    employeeNumber: string | null;
    name: string | null;
    problems: string[];
    amounts: Record<string, Amounts>;
  }[];
}

const statusLabels: Record<Status, string> = {
  same: 'Same',
  different: 'Different',
  'only-in-file': 'Only in your file',
  'only-in-zampayroll': 'Only in ZamPayroll',
  unreadable: "Couldn't read",
};

const money = (amount: string | null) =>
  amount === null ? '—' : currency({ amount, currency: 'ZMW', scale: 2 });

/**
 * Previous-payroll comparison (ADR 0023): upload what the old system paid for
 * this month and see, person by person, where ZamPayroll differs.
 */
export function PayrollComparison({
  base,
  csrf,
  runId,
  canPrepare,
}: {
  base: string;
  csrf: string;
  runId: string;
  canPrepare: boolean;
}) {
  const ids = useId();
  const root = `${base}/payroll-runs/${runId}/comparisons`;
  const [revision, setRevision] = useState(0);
  const [openId, setOpenId] = useState('');
  const [filter, setFilter] = useState<'needs-attention' | 'all'>(
    'needs-attention',
  );
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRemote<{ items: { id: string; fileName: string }[] }>(
    root,
    revision,
  );
  const current = openId || list.data?.items[0]?.id || '';
  const pageSize = 100;
  const opened = useRemote<Comparison>(
    current
      ? `${root}/${current}?status=${filter}&offset=${offset}&limit=${pageSize}`
      : '',
    revision,
  );
  const data = opened.data;

  return (
    <details className="run-more" open={!!current || undefined}>
      <summary id={`${ids}-title`}>Compare with your previous payroll</summary>
      <p>
        Upload the payroll your old system produced for this month (Excel, CSV,
        Word or PDF). We match each person by employee number, or by name, and
        show every amount that differs, to the ngwee.
      </p>
      {canPrepare && (
        <div className="field">
          <label htmlFor={`${ids}-file`}>Previous payroll file</label>
          <input
            id={`${ids}-file`}
            type="file"
            accept=".xlsx,.csv,.docx,.pdf"
            disabled={busy}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              setBusy(true);
              setError('');
              try {
                const created = await uploadFile<Comparison>(root, file, csrf);
                setOpenId(created.id);
                setOffset(0);
                setRevision((v) => v + 1);
              } catch (caught) {
                setError(
                  caught instanceof Error ? caught.message : String(caught),
                );
              } finally {
                setBusy(false);
              }
            }}
          />
        </div>
      )}
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
      {!current ? null : !data ? (
        <Loading error={opened.error} />
      ) : (
        <ComparisonResult
          key={`${data.id}-${data.revision}`}
          data={data}
          root={root}
          csrf={csrf}
          canPrepare={canPrepare}
          filter={filter}
          pageSize={pageSize}
          onFilter={(value) => {
            setFilter(value);
            setOffset(0);
          }}
          onPage={setOffset}
          onChanged={() => setRevision((v) => v + 1)}
        />
      )}
    </details>
  );
}

function ComparisonResult({
  data,
  root,
  csrf,
  canPrepare,
  filter,
  pageSize,
  onFilter,
  onPage,
  onChanged,
}: {
  data: Comparison;
  root: string;
  csrf: string;
  canPrepare: boolean;
  filter: 'needs-attention' | 'all';
  pageSize: number;
  onFilter: (value: 'needs-attention' | 'all') => void;
  onPage: (offset: number) => void;
  onChanged: () => void;
}) {
  const ids = useId();
  const [columns, setColumns] = useState<Record<string, number>>(
    data.state.columns,
  );
  const label = (key: string) =>
    data.fields.find((f) => f.key === key)?.label ?? key;
  if (data.expired)
    return (
      <Notice>
        The file "{data.fileName}" was cleared after 30 days. Upload it again to
        compare.
      </Notice>
    );
  const counts = (Object.keys(statusLabels) as Status[]).map(
    (status) => `${statusLabels[status]}: ${data.counts[status] ?? 0}`,
  );
  const shownTo = Math.min(data.page.offset + pageSize, data.page.matching);
  return (
    <>
      <p className="run-meta">
        {data.fileName}. {counts.join(' · ')}.
      </p>
      {data.compared.length === 0 && (
        <Notice tone="warning">
          No amount columns were recognised. Choose the columns below.
        </Notice>
      )}
      {data.compared.length > 0 && (
        <DataTable
          caption="Totals"
          columns={['', 'Your file', 'ZamPayroll', 'Difference']}
          numeric={[1, 2, 3]}
          rows={data.compared.map((field) => [
            label(field),
            money(data.totals[field]?.previous ?? null),
            money(data.totals[field]?.current ?? null),
            money(data.totals[field]?.difference ?? null),
          ])}
        />
      )}
      <div className="toolbar">
        <div className="field">
          <label htmlFor={`${ids}-filter`}>Show</label>
          <select
            id={`${ids}-filter`}
            value={filter}
            onChange={(e) =>
              onFilter(e.target.value as 'needs-attention' | 'all')
            }
          >
            <option value="needs-attention">Only people to check</option>
            <option value="all">Everyone</option>
          </select>
        </div>
        <ActionButton
          action={() =>
            download(
              `${root}/${data.id}/report`,
              'previous-payroll-comparison.xlsx',
            )
          }
        >
          Download Excel report
        </ActionButton>
        <ActionButton
          action={() =>
            download(
              `${root}/${data.id}/report?format=csv`,
              'previous-payroll-comparison.csv',
            )
          }
        >
          Download CSV
        </ActionButton>
      </div>
      <DataTable
        caption="People compared"
        empty="Everyone matches."
        phoneColumns={[0, 1]}
        columns={[
          'Person',
          'Result',
          ...data.compared.flatMap((field) => [
            `${label(field)}, your file`,
            `${label(field)}, ZamPayroll`,
            `${label(field)}, difference`,
          ]),
          'Notes',
        ]}
        numeric={data.compared.flatMap((_, i) => [
          2 + i * 3,
          3 + i * 3,
          4 + i * 3,
        ])}
        rows={data.lines.map((line) => [
          <span className="run-person">
            <strong>{line.name ?? 'No name'}</strong>
            <small>
              {line.employeeNumber ?? 'No number'}
              {line.rowNumber ? `, row ${line.rowNumber}` : ''}
            </small>
          </span>,
          statusLabels[line.status],
          ...data.compared.flatMap((field) => {
            const amounts = line.amounts[field];
            return [
              money(amounts?.previous ?? null),
              money(amounts?.current ?? null),
              money(amounts?.difference ?? null),
            ];
          }),
          line.problems.join(' '),
        ])}
      />
      {data.page.matching > pageSize && (
        <div className="pagination">
          <span>
            {data.page.offset + 1}–{shownTo} of {data.page.matching}
          </span>
          <div className="pagination-buttons">
            <Button
              variant="secondary"
              disabled={data.page.offset === 0}
              onClick={() => onPage(Math.max(0, data.page.offset - pageSize))}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              disabled={shownTo >= data.page.matching}
              onClick={() => onPage(data.page.offset + pageSize)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
      {canPrepare && (
        <details>
          <summary>Change which columns are compared</summary>
          {data.fields.map((field) => (
            <div className="field" key={field.key}>
              <label htmlFor={`${ids}-${field.key}`}>{field.label}</label>
              <select
                id={`${ids}-${field.key}`}
                value={columns[field.key] ?? ''}
                onChange={(e) => {
                  const next = { ...columns };
                  if (e.target.value === '') delete next[field.key];
                  else next[field.key] = Number(e.target.value);
                  setColumns(next);
                }}
              >
                <option value="">Not in the file</option>
                {data.headers.map((header, index) => (
                  <option key={index} value={index}>
                    {header || `Column ${index + 1}`}
                  </option>
                ))}
              </select>
            </div>
          ))}
          <ActionButton
            action={async () => {
              await request(`${root}/${data.id}`, {
                csrf,
                method: 'PATCH',
                body: { expectedRevision: data.revision, columns },
              });
              onChanged();
            }}
          >
            Compare these columns
          </ActionButton>
        </details>
      )}
    </>
  );
}
