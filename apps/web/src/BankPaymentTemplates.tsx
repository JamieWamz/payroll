import { useId, useState } from 'react';
import { message, request, saveFile } from './api';
import {
  canonicalFields,
  dateFormats,
  mandatoryFields,
  shapeLabels,
  statusLabels,
  statusTones,
  type Analysis,
  type BankPaymentLibrary,
  type CanonicalField,
  type ColumnSource,
  type Configuration,
  type Definition,
  type Issue,
  type LibraryFormat,
  type PaymentFilePreview,
} from './bank-payment-types';
import { DataTable, Loading } from './components';
import { currency, type Run } from './payroll-types';
import { Button } from './ui/Button';
import { Notice, StatusBadge } from './ui/Feedback';
import { Section } from './ui/Layout';
import { useRemote } from './useRemote';
import './ui/bank-payments.css';
import type { CompanyProps } from './Workspace';

const money = (amount: string) =>
  currency({ amount, currency: 'ZMW', scale: 2 });
const upload = 'upload';

function Status({ status }: { status: Configuration['status'] }) {
  return (
    <StatusBadge tone={statusTones[status]}>{statusLabels[status]}</StatusBadge>
  );
}

/**
 * Bank payment templates (ADR 0036): set up a bank's CSV layout once, then
 * download each finalized payroll in it. Needs payments.export.
 */
export function BankPaymentTemplates({
  base,
  csrf,
  permissions,
  setupOnly = false,
}: CompanyProps & { setupOnly?: boolean }) {
  const allowed = !permissions || permissions.includes('payments.export');
  const [revision, setRevision] = useState(0);
  const [setup, setSetup] = useState<{ replacing?: Configuration } | null>(
    null,
  );
  const library = useRemote<BankPaymentLibrary>(
    allowed ? `${base}/bank-payments` : '',
    revision,
  );
  if (!allowed) return null;
  if (!library.data) return <Loading error={library.error} />;
  const data = library.data;
  const current = data.configurations.filter((c) => c.status !== 'deprecated');
  const earlier = data.configurations.filter((c) => c.status === 'deprecated');
  const refresh = () => setRevision((v) => v + 1);
  return (
    <>
      <Section
        title="Bank payment templates"
        description="Save your bank’s CSV layout once. Each finalized payroll then downloads as a file your bank accepts. Nothing is sent to a bank."
        actions={
          !setup && (
            <Button variant="secondary" onClick={() => setSetup({})}>
              Set up a template
            </Button>
          )
        }
      >
        {setup ? (
          <TemplateSetup
            base={base}
            csrf={csrf}
            library={data}
            {...(setup.replacing ? { replacing: setup.replacing } : {})}
            onDone={(saved) => {
              setSetup(null);
              if (saved) refresh();
            }}
          />
        ) : (
          <TemplateList
            base={base}
            csrf={csrf}
            current={current}
            earlier={earlier}
            library={data}
            onChange={refresh}
            onNewVersion={(replacing) => setSetup({ replacing })}
          />
        )}
      </Section>
      {!setupOnly && current.length > 0 && (
        <PaymentFileExport
          base={base}
          csrf={csrf}
          templates={current}
          revision={revision}
          onDownloaded={refresh}
        />
      )}
    </>
  );
}

function TemplateList({
  base,
  csrf,
  current,
  earlier,
  library,
  onChange,
  onNewVersion,
}: {
  base: string;
  csrf: string;
  current: Configuration[];
  earlier: Configuration[];
  library: BankPaymentLibrary;
  onChange: () => void;
  onNewVersion: (configuration: Configuration) => void;
}) {
  const [testing, setTesting] = useState<string>();
  const [error, setError] = useState('');
  const formatName = (c: Configuration) => {
    const format = library.formats.find((f) => f.id === c.formatId);
    return format
      ? `${format.productName} v${format.version}`
      : c.formatId
        ? 'Library format (retired)'
        : 'Your uploaded layout';
  };
  const act = async (path: string, body: object) => {
    setError('');
    try {
      await request(`${base}/bank-payments/configurations/${path}`, {
        csrf,
        body,
      });
      setTesting(undefined);
      onChange();
    } catch (failure) {
      setError(message(failure));
    }
  };
  const pending = library.submissions.filter(
    (s) => s.reviewStatus !== 'approved',
  );
  return (
    <>
      <DataTable
        caption="Saved bank payment templates"
        columns={['Template', 'Layout', 'Version', 'Status', '']}
        empty="No bank templates yet. Set one up to download payroll in your bank’s layout."
        rows={current.map((c) => [
          `${c.name} · ${c.bankName}`,
          formatName(c),
          `v${c.version}`,
          <Status status={c.status} />,
          <span className="button-row compact">
            {c.status === 'structurally_validated' && c.exports > 0 && (
              <Button variant="ghost" onClick={() => setTesting(c.id)}>
                Record bank acceptance
              </Button>
            )}
            <Button variant="ghost" onClick={() => onNewVersion(c)}>
              New version
            </Button>
            <Button
              variant="ghost"
              onClick={() => void act(`${c.id}/retire`, {})}
            >
              Retire
            </Button>
          </span>,
        ])}
      />
      {testing && (
        <form
          className="fields inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            const reference = String(
              new FormData(event.currentTarget).get('reference'),
            );
            void act(`${testing}/bank-tested`, { reference });
          }}
        >
          <label>
            Bank’s acceptance reference
            <input name="reference" required minLength={3} maxLength={120} />
            <small className="muted">
              The reference your bank gave when it accepted a file made with
              this template.
            </small>
          </label>
          <div className="form-actions button-row">
            <Button type="submit">Record bank acceptance</Button>
            <Button variant="ghost" onClick={() => setTesting(undefined)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
      {pending.length > 0 && (
        <p className="muted">
          Offered to the shared library:{' '}
          {pending
            .map(
              (s) =>
                `${s.productName} (${s.reviewStatus === 'pending' ? 'awaiting review' : `not accepted: ${s.reviewNote ?? ''}`})`,
            )
            .join('; ')}
        </p>
      )}
      {earlier.length > 0 && (
        <details className="spaced-heading">
          <summary>Earlier versions ({earlier.length})</summary>
          <DataTable
            caption="Retired bank payment template versions"
            columns={['Template', 'Version', 'Files downloaded']}
            rows={earlier.map((c) => [
              `${c.name} · ${c.bankName}`,
              `v${c.version}`,
              String(c.exports),
            ])}
          />
        </details>
      )}
    </>
  );
}

const sourceValue = (source: ColumnSource) =>
  source.kind === 'field' ? `field:${source.field}` : source.kind;

function TemplateSetup({
  base,
  csrf,
  library,
  replacing,
  onDone,
}: {
  base: string;
  csrf: string;
  library: BankPaymentLibrary;
  replacing?: Configuration;
  onDone: (saved: boolean) => void;
}) {
  const ids = useId();
  const [bankName, setBankName] = useState(
    replacing?.bankName ?? library.banks[0] ?? '',
  );
  const [choice, setChoice] = useState(
    replacing ? (replacing.formatId ?? upload) : '',
  );
  const [analysis, setAnalysis] = useState<Analysis>();
  const [definition, setDefinition] = useState<Definition | undefined>(
    replacing && !replacing.formatId ? replacing.definition : undefined,
  );
  const [values, setValues] = useState<Record<string, string>>(
    replacing?.companyValues ?? {},
  );
  const [name, setName] = useState(replacing?.name ?? '');
  const [share, setShare] = useState(false);
  const [productName, setProductName] = useState('');
  const [checked, setChecked] = useState<Issue[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const formats = library.formats.filter(
    (f) => f.bankName === bankName || f.bankName === library.libraryBank,
  );
  const format: LibraryFormat | undefined = formats.find(
    (f) => f.id === choice,
  );
  const layout = format?.definition ?? definition;
  const slots =
    layout?.columns.flatMap((c) =>
      c.source.kind === 'company' ? [c.source] : [],
    ) ?? [];
  const edit = (next: Definition) => {
    setDefinition(next);
    setChecked(undefined);
  };
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  };
  const companyValues = Object.fromEntries(
    slots.map((slot) => [slot.key, values[slot.key] ?? '']),
  );
  const validated =
    !!checked && !checked.some((issue) => issue.severity === 'error');
  const canSave =
    !!layout && name.trim() !== '' && (format ? true : validated) && !busy;
  return (
    <div className="bank-template-setup">
      <div className="fields">
        <div className="field">
          <label htmlFor={`${ids}-bank`}>Bank</label>
          <select
            id={`${ids}-bank`}
            value={bankName}
            disabled={!!replacing}
            onChange={(event) => {
              setBankName(event.target.value);
              setChoice('');
            }}
          >
            {library.banks.map((bank) => (
              <option key={bank}>{bank}</option>
            ))}
          </select>
        </div>
        <label>
          Template name
          <input
            value={name}
            maxLength={80}
            required
            placeholder="Monthly salaries"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      </div>
      <fieldset className="format-choice">
        <legend>Payment format</legend>
        {formats.map((f) => (
          <label key={f.id} className="choice-row">
            <input
              type="radio"
              name={`${ids}-format`}
              checked={choice === f.id}
              onChange={() => {
                setChoice(f.id);
                setChecked(undefined);
              }}
            />
            <span>
              <strong>
                {f.productName} · v{f.version}
              </strong>{' '}
              <Status status={f.status} />
              <small className="muted">
                {f.bankName === library.libraryBank
                  ? 'Works with any bank that accepts a custom CSV upload.'
                  : f.origin === 'customer_submission'
                    ? 'Shared by another company and approved by ZamPayroll.'
                    : 'Provided by ZamPayroll.'}
              </small>
            </span>
          </label>
        ))}
        <label className="choice-row">
          <input
            type="radio"
            name={`${ids}-format`}
            checked={choice === upload}
            onChange={() => setChoice(upload)}
          />
          <span>
            <strong>Upload my bank’s CSV template</strong>
            <small className="muted">
              A blank template or a few sample rows. It is read once and not
              stored.
            </small>
          </span>
        </label>
      </fieldset>
      {choice === upload && (
        <label className="file-field">
          Bank CSV template
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (file.size > 256 * 1024) {
                setError('The template must be at most 256 KB.');
                return;
              }
              void run(async () => {
                const bytes = new Uint8Array(await file.arrayBuffer());
                let binary = '';
                for (const byte of bytes) binary += String.fromCharCode(byte);
                const result = await request<Analysis>(
                  `${base}/bank-payments/analyse`,
                  {
                    csrf,
                    body: { fileName: file.name, contentBase64: btoa(binary) },
                  },
                );
                setAnalysis(result);
                edit(result.definition);
              });
            }}
          />
        </label>
      )}
      {choice === upload && analysis && (
        <>
          <p className="muted" role="status">
            {analysis.delimiter === ';' ? 'Semicolon' : 'Comma'}-separated ·{' '}
            {analysis.encoding === 'utf-8-bom' ? 'UTF-8 with BOM' : 'UTF-8'} ·{' '}
            {analysis.headerRow ? 'heading row' : 'no heading row'} ·{' '}
            {analysis.columns.length} columns · {analysis.sampleRows} sample
            rows
          </p>
          {analysis.issues.map((issue) => (
            <Notice
              key={issue.message}
              tone={issue.severity === 'error' ? 'danger' : 'warning'}
            >
              {issue.message}
            </Notice>
          ))}
        </>
      )}
      {choice === upload && definition && (
        <MappingEditor
          definition={definition}
          analysis={analysis}
          values={values}
          onValues={setValues}
          onChange={edit}
        />
      )}
      {format && (
        <>
          <DataTable
            caption="Columns in this format"
            columns={['Column', 'Filled with']}
            rows={format.definition.columns.map((c, i) => [
              c.header || `Column ${i + 1}`,
              c.source.kind === 'field'
                ? canonicalFields[c.source.field]
                : c.source.kind === 'fixed'
                  ? `“${c.source.value}” on every row`
                  : c.source.kind === 'company'
                    ? `Your ${c.source.label}`
                    : 'Left empty',
            ])}
          />
          {slots.length > 0 && (
            <div className="fields">
              {slots.map((slot) => (
                <label key={slot.key}>
                  Your {slot.label}
                  <input
                    value={values[slot.key] ?? ''}
                    maxLength={100}
                    required
                    onChange={(event) =>
                      setValues({ ...values, [slot.key]: event.target.value })
                    }
                  />
                </label>
              ))}
            </div>
          )}
        </>
      )}
      {choice === upload && definition && !replacing && (
        <label className="review-confirmation">
          <input
            type="checkbox"
            checked={share}
            onChange={(event) => setShare(event.target.checked)}
          />
          <span>
            Offer this layout to other companies using {bankName}. Only the
            column structure is shared, never your company values. ZamPayroll
            reviews it first.
          </span>
        </label>
      )}
      {share && choice === upload && (
        <label>
          Bank product or file name
          <input
            value={productName}
            maxLength={100}
            placeholder="Bulk salary upload CSV"
            onChange={(event) => setProductName(event.target.value)}
          />
        </label>
      )}
      {checked && (
        <div className="issue-list" role="status">
          {checked.length === 0 ? (
            <Notice tone="success">
              The layout is complete, and a test file read back exactly.
            </Notice>
          ) : (
            checked.map((issue) => (
              <Notice
                key={issue.message}
                tone={issue.severity === 'error' ? 'danger' : 'warning'}
              >
                {issue.message}
              </Notice>
            ))
          )}
        </div>
      )}
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
      <div className="button-row">
        {choice === upload && definition && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await request<{ issues: Issue[] }>(
                  `${base}/bank-payments/validate`,
                  { csrf, body: { definition, companyValues } },
                );
                setChecked(result.issues);
              })
            }
          >
            Check template
          </Button>
        )}
        <Button
          disabled={!canSave || (share && productName.trim().length < 2)}
          busy={busy}
          onClick={() =>
            void run(async () => {
              await request(`${base}/bank-payments/configurations`, {
                csrf,
                body: {
                  name: name.trim(),
                  bankName,
                  source: format
                    ? { kind: 'library', formatId: format.id }
                    : {
                        kind: 'custom',
                        definition,
                        ...(share
                          ? {
                              submitToLibrary: {
                                productName: productName.trim(),
                              },
                            }
                          : {}),
                      },
                  companyValues,
                  ...(replacing ? { supersedesId: replacing.id } : {}),
                },
              });
              onDone(true);
            })
          }
        >
          {replacing ? 'Save new version' : 'Save template'}
        </Button>
        <Button variant="ghost" onClick={() => onDone(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function MappingEditor({
  definition,
  analysis,
  values,
  onValues,
  onChange,
}: {
  definition: Definition;
  analysis: Analysis | undefined;
  values: Record<string, string>;
  onValues: (values: Record<string, string>) => void;
  onChange: (definition: Definition) => void;
}) {
  const ids = useId();
  const setColumn = (
    index: number,
    patch: Partial<Definition['columns'][number]>,
  ) =>
    onChange({
      ...definition,
      columns: definition.columns.map((c, i) =>
        i === index ? { ...c, ...patch } : c,
      ),
    });
  const mapped = new Set(
    definition.columns.flatMap((c) =>
      c.source.kind === 'field' ? [c.source.field] : [],
    ),
  );
  const missing = mandatoryFields.filter((f) => !mapped.has(f));
  const amountStyle =
    definition.amount.style === 'minor_units'
      ? 'minor'
      : definition.amount.decimalSeparator;
  return (
    <div className="column-editor">
      <h3>Match each column</h3>
      {missing.length > 0 && (
        <p className="muted">
          Still to match: {missing.map((f) => canonicalFields[f]).join(', ')}.
        </p>
      )}
      <div className="table-wrap">
        <table className="mapping-table">
          <thead>
            <tr>
              <th scope="col">Bank column</th>
              <th scope="col">Sample values</th>
              <th scope="col">Fill with</th>
              <th scope="col">Details</th>
              <th scope="col">Required</th>
            </tr>
          </thead>
          <tbody>
            {definition.columns.map((column, index) => {
              const found = analysis?.columns[index];
              const label = column.header || `Column ${index + 1}`;
              const source = column.source;
              return (
                <tr key={index}>
                  <th scope="row">
                    {label}
                    {found?.duplicateHeader && (
                      <small className="muted"> (repeated heading)</small>
                    )}
                  </th>
                  <td>
                    {found ? (shapeLabels[found.shape] ?? found.shape) : '—'}
                  </td>
                  <td>
                    <select
                      aria-label={`${label}: fill with`}
                      value={sourceValue(source)}
                      onChange={(event) => {
                        const value = event.target.value;
                        const next: ColumnSource = value.startsWith('field:')
                          ? {
                              kind: 'field',
                              field: value.slice(6) as CanonicalField,
                            }
                          : value === 'fixed'
                            ? { kind: 'fixed', value: '' }
                            : value === 'company'
                              ? {
                                  kind: 'company',
                                  key: `col${index + 1}`,
                                  label: column.header || 'company value',
                                }
                              : { kind: 'blank' };
                        setColumn(index, { source: next });
                      }}
                    >
                      <optgroup label="From payroll">
                        {Object.entries(canonicalFields).map(([key, text]) => (
                          <option key={key} value={`field:${key}`}>
                            {text}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Other">
                        <option value="company">Your company’s value</option>
                        <option value="fixed">Same text on every row</option>
                        <option value="blank">Leave empty</option>
                      </optgroup>
                    </select>
                  </td>
                  <td>
                    {source.kind === 'fixed' && (
                      <input
                        aria-label={`${label}: text`}
                        value={source.value}
                        maxLength={60}
                        onChange={(event) =>
                          setColumn(index, {
                            source: { ...source, value: event.target.value },
                          })
                        }
                      />
                    )}
                    {source.kind === 'company' && (
                      <input
                        aria-label={`${label}: your value`}
                        value={values[source.key] ?? ''}
                        maxLength={100}
                        onChange={(event) =>
                          onValues({
                            ...values,
                            [source.key]: event.target.value,
                          })
                        }
                      />
                    )}
                    {source.kind === 'field' && (
                      <input
                        aria-label={`${label}: maximum length`}
                        type="number"
                        min={1}
                        max={500}
                        placeholder="Max length"
                        value={column.maxLength ?? ''}
                        onChange={(event) => {
                          const rest = { ...column };
                          delete rest.maxLength;
                          const n = Number(event.target.value);
                          onChange({
                            ...definition,
                            columns: definition.columns.map((c, i) =>
                              i === index
                                ? event.target.value && n > 0
                                  ? { ...rest, maxLength: n }
                                  : rest
                                : c,
                            ),
                          });
                        }}
                      />
                    )}
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${label}: required by the bank`}
                      checked={column.required}
                      onChange={(event) =>
                        setColumn(index, { required: event.target.checked })
                      }
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="fields">
        <div className="field">
          <label htmlFor={`${ids}-amounts`}>Amounts</label>
          <select
            id={`${ids}-amounts`}
            value={amountStyle}
            onChange={(event) =>
              onChange({
                ...definition,
                amount:
                  event.target.value === 'minor'
                    ? { style: 'minor_units', decimalSeparator: '.' }
                    : {
                        style: 'decimal',
                        decimalSeparator: event.target.value as '.' | ',',
                      },
              })
            }
          >
            <option value=".">2500.00</option>
            <option value=",">2500,00</option>
            <option value="minor">250000 (whole ngwee)</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-dates`}>Dates</label>
          <select
            id={`${ids}-dates`}
            value={definition.dateFormat}
            onChange={(event) =>
              onChange({ ...definition, dateFormat: event.target.value })
            }
          >
            {dateFormats.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}

function PaymentFileExport({
  base,
  csrf,
  templates,
  revision: parentRevision,
  onDownloaded,
}: {
  base: string;
  csrf: string;
  templates: Configuration[];
  revision: number;
  onDownloaded: () => void;
}) {
  const ids = useId();
  const runs = useRemote<{ items: Run[] }>(`${base}/payroll-runs?limit=100`);
  const finalized = (runs.data?.items ?? []).filter(
    (r) => r.status === 'finalized' && !r.reversedAt,
  );
  const [runId, setRunId] = useState('');
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [revision, setRevision] = useState(0);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    tone: 'success' | 'danger';
    text: string;
  }>();
  const selectedRun = runId || finalized[0]?.id || '';
  const preview = useRemote<PaymentFilePreview>(
    selectedRun && templateId
      ? `${base}/payroll-runs/${selectedRun}/bank-payment-preview?configurationId=${templateId}`
      : '',
    revision + parentRevision,
  );
  const p = preview.data;
  const reset = () => {
    setAcknowledged(false);
    setResult(undefined);
  };
  return (
    <Section
      title="Bank file from finalized payroll"
      description="Amounts come only from approved net pay. Download the file, upload it in your bank’s channel and authorise payment there."
    >
      <div className="fields">
        <label htmlFor={`${ids}-run`}>
          Finalized payroll
          <select
            id={`${ids}-run`}
            value={selectedRun}
            onChange={(event) => {
              setRunId(event.target.value);
              reset();
            }}
          >
            {finalized.length === 0 && <option value="">None yet</option>}
            {finalized.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={`${ids}-template`}>
          Bank template
          <select
            id={`${ids}-template`}
            value={templateId}
            onChange={(event) => {
              setTemplateId(event.target.value);
              reset();
            }}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.bankName} · v{t.version}
              </option>
            ))}
          </select>
        </label>
      </div>
      {runs.data && finalized.length === 0 && (
        <p className="empty">Finalize a payroll to make its bank file.</p>
      )}
      {selectedRun && templateId && !p && <Loading error={preview.error} />}
      {p && (
        <div className="payment-file-review">
          <dl className="summary-list">
            <div>
              <dt>Employees paid</dt>
              <dd>
                {p.paymentCount} of {p.employees}
              </dd>
            </div>
            <div>
              <dt>File total</dt>
              <dd>
                {money(p.total)} {p.currency}
              </dd>
            </div>
            <div>
              <dt>Template</dt>
              <dd>
                {p.configuration.name} v{p.configuration.version}{' '}
                <Status status={p.configuration.status} />
              </dd>
            </div>
            {p.format && (
              <div>
                <dt>Bank format</dt>
                <dd>
                  {p.format.productName} v{p.format.version}
                </dd>
              </div>
            )}
          </dl>
          {p.reconciliation.status === 'failed' ? (
            <Notice
              tone="danger"
              title="Does not reconcile. No file can be made."
              role="alert"
            >
              {p.reconciliation.problems.join(' ')}
            </Notice>
          ) : p.reconciliation.status !== 'not_run' ? (
            <Notice tone="success" title="Reconciled with approved net pay">
              File {money(p.reconciliation.fileTotal)} + excluded{' '}
              {money(p.reconciliation.excludedTotal)} = approved net pay{' '}
              {money(p.reconciliation.approvedNetPay)}.
            </Notice>
          ) : null}
          {p.errors.length > 0 && (
            <Notice tone="danger" title="Fix before downloading" role="alert">
              <ul>
                {p.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </Notice>
          )}
          {p.warnings.length > 0 && (
            <Notice tone="warning" title="Check">
              <ul>
                {p.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Notice>
          )}
          {p.excluded.length > 0 && (
            <>
              <h3 className="spaced-heading">
                Not in this file ({p.excludedCount})
              </h3>
              <DataTable
                caption="Employees excluded from the bank file"
                columns={['Employee', 'Net pay', 'Reason']}
                rows={p.excluded.map((e) => [
                  `${e.employeeNumber} · ${e.employeeName}`,
                  money(e.amount),
                  e.reasons.join(' '),
                ])}
              />
            </>
          )}
          {p.canDownload && p.requiresAcknowledgement && (
            <label className="review-confirmation">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              <span>
                I have reviewed the{' '}
                {p.excluded.length ? 'excluded employees' : ''}
                {p.excluded.length && p.warnings.length ? ' and ' : ''}
                {p.warnings.length ? 'warnings' : ''}, and will pay anyone
                excluded another way.
              </span>
            </label>
          )}
          <div className="button-row">
            <Button
              disabled={
                !p.canDownload || (p.requiresAcknowledgement && !acknowledged)
              }
              busy={busy}
              onClick={() => {
                setBusy(true);
                setResult(undefined);
                void request<Blob>(
                  `${base}/payroll-runs/${selectedRun}/bank-payment-file`,
                  {
                    csrf,
                    blob: true,
                    body: { configurationId: templateId, acknowledged },
                  },
                )
                  .then((file) => {
                    saveFile(file, `bank-payments-${p.run.code}.csv`);
                    setResult({
                      tone: 'success',
                      text: `Downloaded ${p.paymentCount} payments totalling ${money(p.total)}. No payment was sent; authorise it in your bank’s channel.`,
                    });
                    setRevision((v) => v + 1);
                    onDownloaded();
                  })
                  .catch((failure: unknown) =>
                    setResult({ tone: 'danger', text: message(failure) }),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              Download bank file
            </Button>
          </div>
          {result && (
            <Notice
              tone={result.tone}
              role={result.tone === 'danger' ? 'alert' : 'status'}
            >
              {result.text}
            </Notice>
          )}
        </div>
      )}
    </Section>
  );
}
