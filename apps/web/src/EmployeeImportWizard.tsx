import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { download, message, request, uploadFile } from './api';
import {
  columnBlockers,
  dateLabel,
  firstBlockedStep,
  listLabels,
  monthLabel,
  noteText,
  codeFromHeader,
  hasPayrollAmounts,
  payItemKindLabel,
  payItemFixKey,
  payrollNumberFields,
  reasonText,
  reviewFields,
  rowFieldLabel,
  rowName,
  ruleText,
  rulesCoverMonth,
  skipText,
  statusText,
  thisMonth,
  wizardSteps,
  type CommitResult,
  type Draft,
  type DraftPatch,
  type FieldDefinition,
  type ImportBatch,
  type ImportField,
  type DecisionField,
  type PayItemColumn,
  type PreviewRow,
  type RowField,
  type RulesPeriod,
  type WizardStep,
} from './import-wizard';
import type { CompanyProps } from './Workspace';
import { Notice } from './ui/Feedback';
import { useRemote } from './useRemote';

const maxBytes = 5 * 1024 * 1024;
const groupLabels: Record<FieldDefinition['group'], string> = {
  person: 'Person',
  job: 'Job and pay',
  statutory: 'Tax and statutory numbers',
  bank: 'Bank details',
  opening: 'Tax paid so far this year',
};

export function EmployeeImportWizard({
  base,
  csrf,
  permissions,
  done,
}: CompanyProps & { done: (count: number) => void }) {
  const [step, setStep] = useState<WizardStep>('upload');
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<CommitResult>();
  const [undone, setUndone] = useState(false);

  async function attempt(action: () => Promise<void>): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      await action();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const update = (patch: DraftPatch) =>
    attempt(async () => {
      if (!draft) return;
      setDraft(
        await request<Draft>(`${base}/employee-imports/${draft.draftId}`, {
          method: 'PATCH',
          csrf,
          body: { expectedRevision: draft.revision, ...patch },
        }),
      );
    });

  const start = (file: File) => {
    if (/\.(xls|xlsm|xlsb)$/i.test(file.name)) {
      setError(
        'This is an older or macro-enabled Excel file. In Excel choose File → Save As → Excel Workbook (.xlsx), then upload that file.',
      );
      return;
    }
    if (/\.(doc|docm|dot|dotm)$/i.test(file.name)) {
      setError(
        'This is an older or macro-enabled Word file. In Word choose File → Save As → Word Document (.docx), then upload that file.',
      );
      return;
    }
    if (!/\.(xlsx|csv|docx|pdf)$/i.test(file.name)) {
      setError(
        'Choose an Excel workbook (.xlsx), a CSV file, a Word document (.docx) or a PDF.',
      );
      return;
    }
    if (file.size > maxBytes) {
      setError('Choose a file smaller than 5 MB.');
      return;
    }
    void attempt(async () => {
      const created = await uploadFile<Draft>(
        `${base}/employee-imports`,
        file,
        csrf,
      );
      setDraft(created);
      setResult(undefined);
      setUndone(false);
      setStep('sheet');
    });
  };

  const cancel = () => {
    if (draft)
      void request(`${base}/employee-imports/${draft.draftId}/cancel`, {
        csrf,
        body: {},
      }).catch(() => undefined);
    setDraft(undefined);
    setError('');
    setStep('upload');
  };

  const commit = (saveLayout: boolean) =>
    attempt(async () => {
      if (!draft) return;
      const committed = await request<CommitResult>(
        `${base}/employee-imports/${draft.draftId}/commit`,
        {
          csrf,
          body: {
            expectedRevision: draft.revision,
            previewDigest: draft.previewDigest,
            confirmed: true,
            // ADR 0038: keep the sheet's columns for payroll downloads.
            ...(saveLayout ? { saveLayout: true } : {}),
          },
        },
      );
      setResult(committed);
      setDraft(undefined);
      setStep('done');
    });

  const undo = (batchId: string, version: number) =>
    attempt(async () => {
      await request(`${base}/employee-import-batches/${batchId}/undo`, {
        csrf,
        body: { expectedVersion: version },
      });
      setUndone(true);
    });

  const stepIndex = wizardSteps.findIndex((s) => s.key === step);

  return (
    <section className="import-wizard" aria-labelledby="import-wizard-title">
      <div className="section-heading">
        <div>
          <h2 id="import-wizard-title">Import employees</h2>
          <p>
            Bring your staff list across from Excel, CSV, a Word table or a PDF.
            Nothing is saved until the last step.
          </p>
        </div>
      </div>
      {step !== 'done' && (
        <ol className="wizard-steps" aria-label="Import steps">
          {wizardSteps.map((s, index) => (
            <li
              key={s.key}
              aria-current={s.key === step ? 'step' : undefined}
              className={index < stepIndex ? 'complete' : ''}
            >
              <span>{index + 1}</span> {s.label}
            </li>
          ))}
        </ol>
      )}
      {step !== 'done' && stepIndex >= 0 && (
        <p className="wizard-step-label muted">
          Step {stepIndex + 1} of {wizardSteps.length}:{' '}
          {wizardSteps[stepIndex]!.label}
        </p>
      )}

      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}

      {step === 'upload' && (
        <UploadStep base={base} busy={busy} onFile={start} onUndo={undo} />
      )}
      {draft && step === 'sheet' && (
        <SheetStep
          draft={draft}
          busy={busy}
          update={update}
          next={() => setStep('columns')}
          back={cancel}
        />
      )}
      {draft && step === 'columns' && (
        <ColumnsStep
          draft={draft}
          busy={busy}
          update={update}
          next={() => setStep('setup')}
          back={() => setStep('sheet')}
        />
      )}
      {draft && step === 'setup' && (
        <SetupStep
          // Without the list of permissions (tests), ask anyway: a refusal
          // only means no notice about statutory rules.
          rulesPath={
            !permissions || permissions.includes('statutory.view')
              ? `${base}/statutory-configurations`
              : ''
          }
          draft={draft}
          busy={busy}
          update={update}
          next={() => setStep('review')}
          back={() => setStep('columns')}
        />
      )}
      {draft && step === 'review' && (
        <ReviewStep
          draft={draft}
          busy={busy}
          update={update}
          goTo={setStep}
          next={() => setStep('confirm')}
          back={() => setStep('setup')}
        />
      )}
      {draft && step === 'confirm' && (
        <ConfirmStep
          draft={draft}
          busy={busy}
          commit={commit}
          back={() => setStep('review')}
        />
      )}
      {step === 'done' && result && (
        <DoneStep
          base={base}
          result={result}
          undone={undone}
          busy={busy}
          undo={() => void undo(result.batchId, result.version)}
          finish={() => done(undone ? 0 : result.created + result.updated)}
          again={() => {
            setResult(undefined);
            setStep('upload');
          }}
        />
      )}
      {draft && step !== 'upload' && step !== 'done' && (
        <p className="wizard-cancel">
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={cancel}
          >
            Cancel this import
          </button>
        </p>
      )}
    </section>
  );
}

/** A PDF has no real table: its rows are rebuilt from text positions. */
function PdfNotice() {
  return (
    <Notice tone="warning" title="Read from a PDF">
      A PDF has no real table, so we rebuilt the rows from where the text sits.
      Check every row against the PDF before importing.
    </Notice>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="wizard-actions">{children}</div>;
}

function UploadStep({
  base,
  busy,
  onFile,
  onUndo,
}: {
  base: string;
  busy: boolean;
  onFile: (file: File) => void;
  onUndo: (batchId: string, version: number) => Promise<boolean>;
}) {
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    request<{ batches: ImportBatch[] }>(`${base}/employee-import-batches`)
      .then((r) => active && setBatches(r.batches))
      .catch(() => active && setBatches([]));
    return () => {
      active = false;
    };
  }, [base, reload]);
  return (
    <div className="wizard-panel">
      <label className="import-drop">
        <strong>Choose your staff list</strong>
        <span className="muted">
          Excel (.xlsx), CSV, Word (.docx) or PDF, up to 5 MB and 300 employees.
          Use the list you already keep for payroll; we will find the columns.
        </span>
        <input
          type="file"
          accept=".xlsx,.csv,.docx,.pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/pdf"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) onFile(file);
          }}
        />
        {busy && <span role="status">Reading your file…</span>}
      </label>
      <ul className="wizard-tips">
        <li>
          Formulas are read as the values Excel last saved. Nothing in the file
          is run.
        </li>
        <li>
          From Word we read the tables; from a PDF, the text laid out as a
          table. A scanned PDF has no text to read.
        </li>
        <li>
          Amounts like K 12,500.00 and dates like 01/03/2024 or 1 Mar 2024 are
          fine. We list every change we make for you to check.
        </li>
        <li>
          Existing employees are never changed unless you tick exactly what to
          update.
        </li>
      </ul>
      {batches.length > 0 && (
        <div className="import-history">
          <h3>Recent imports</h3>
          <ul>
            {batches.slice(0, 5).map((batch) => (
              <li key={batch.id}>
                <div>
                  <strong>{batch.fileName}</strong>
                  <span className="muted">
                    {new Date(batch.committedAt).toLocaleString('en-GB')} ·{' '}
                    {batch.created} added · {batch.updated} updated
                    {batch.status === 'reverted' ? ' · Undone' : ''}
                  </span>
                </div>
                <div className="import-history-actions">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() =>
                      void download(
                        `${base}/employee-import-batches/${batch.id}/report`,
                        'employee-import-report.csv',
                      )
                    }
                  >
                    Report
                  </button>
                  {batch.status === 'committed' && batch.undoAvailable && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => {
                        if (
                          window.confirm(
                            `Undo the import of ${batch.fileName}? Added employees are removed and updated details restored.`,
                          )
                        )
                          void onUndo(batch.id, batch.version).then(() =>
                            setReload((n) => n + 1),
                          );
                      }}
                    >
                      Undo
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

interface StepProps {
  draft: Draft;
  busy: boolean;
  update: (patch: DraftPatch) => Promise<boolean>;
  next: () => void;
  back: () => void;
}

function SheetStep({ draft, busy, update, next, back }: StepProps) {
  const { state, sheets, sheetPreview } = draft;
  return (
    <div className="wizard-panel">
      <h3>
        {draft.kind === 'docx'
          ? 'Which table has your employees?'
          : 'Which sheet has your employees?'}
      </h3>
      {draft.kind === 'pdf' && <PdfNotice />}
      <p className="muted">
        We chose <strong>{sheets[state.sheet]?.name}</strong> in{' '}
        {draft.fileName}.
      </p>
      {sheets.length > 1 && (
        <fieldset className="choice-list">
          <legend>Sheet</legend>
          {sheets.map((sheet) => (
            <label key={sheet.index}>
              <input
                type="radio"
                name="sheet"
                checked={sheet.index === state.sheet}
                disabled={busy}
                onChange={() => void update({ sheet: sheet.index })}
              />
              {sheet.name}{' '}
              <span className="muted">
                · {sheet.rows} rows{sheet.hidden ? ' · hidden in Excel' : ''}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <h3>Which row has the column headings?</h3>
      <div className="sheet-rows" role="radiogroup" aria-label="Heading row">
        {sheetPreview.map((cells, index) => (
          <label
            key={index}
            className={index === state.headerRow ? 'selected' : ''}
          >
            <input
              type="radio"
              name="header-row"
              checked={index === state.headerRow}
              disabled={busy || cells.every((c) => !c)}
              onChange={() => void update({ headerRow: index })}
            />
            <span className="row-number">Row {index + 1}</span>
            <span className="row-cells">
              {cells.filter(Boolean).join(' · ') || '(empty)'}
            </span>
          </label>
        ))}
      </div>
      <Actions>
        <button
          type="button"
          className="secondary"
          onClick={back}
          disabled={busy}
        >
          Choose another file
        </button>
        <button type="button" onClick={next} disabled={busy}>
          Continue
        </button>
      </Actions>
    </div>
  );
}

function ColumnsStep({ draft, busy, update, next, back }: StepProps) {
  const [mapping, setMapping] = useState<(ImportField | null)[]>(
    draft.state.mapping,
  );
  const [payItems, setPayItems] = useState<(PayItemColumn | null)[]>(
    draft.state.payItems ?? [],
  );
  const [numberSource, setNumberSource] = useState(
    draft.state.employeeNumberSource,
  );
  const [nameOrder, setNameOrder] = useState(draft.state.nameOrder);
  const [dateOrder, setDateOrder] = useState(draft.state.dateOrder);
  const columns = draft.preview.columns.filter(
    (c) => c.header || c.samples.length,
  );
  const grouped = useMemo(() => {
    const groups = new Map<FieldDefinition['group'], FieldDefinition[]>();
    for (const field of draft.fields)
      groups.set(field.group, [...(groups.get(field.group) ?? []), field]);
    return [...groups.entries()];
  }, [draft.fields]);
  const used = new Set(mapping.filter(Boolean));
  const hasNumber = used.has('employeeNumber');
  const blockers = draft.preview.blockers.filter((b) =>
    columnBlockers.includes(b.code),
  );

  const setColumn = (
    index: number,
    field: ImportField | null,
    item: PayItemColumn | null,
  ) => {
    const length = Math.max(mapping.length, payItems.length, index + 1);
    setMapping((current) =>
      Array.from({ length }, (_, i) =>
        i === index
          ? field
          : current[i] === field && field
            ? null
            : (current[i] ?? null),
      ),
    );
    setPayItems((current) =>
      Array.from({ length }, (_, i) =>
        i === index ? item : (current[i] ?? null),
      ),
    );
  };
  const editPayItem = (index: number, change: Partial<PayItemColumn>) =>
    setPayItems((current) =>
      current.map((item, i) =>
        i === index && item ? { ...item, ...change } : item,
      ),
    );

  const save = () =>
    update({
      mapping,
      payItems,
      employeeNumberSource: hasNumber ? 'column' : numberSource,
      nameOrder,
      ...(dateOrder ? { dateOrder } : {}),
    });

  return (
    <div className="wizard-panel">
      <h3>Match your columns</h3>
      <p className="muted">
        We matched what we could. Check each one against the example values, and
        choose "Not imported" for anything ZamPayroll should ignore. Allowances
        and deductions that are the same every month become each person's
        monthly pay items.
      </p>
      {blockers.map((b) => (
        <p key={b.code} className="notice" role="status">
          {b.message}
        </p>
      ))}
      <div className="column-list">
        {columns.map((column) => {
          const field = mapping[column.index] ?? null;
          const item = field ? null : (payItems[column.index] ?? null);
          return (
            <div
              key={column.index}
              className={`column-card${field || item ? ' mapped' : ''}`}
            >
              <div className="column-card-head">
                <span className="column-letter">{column.letter}</span>
                <strong>{column.header || '(no heading)'}</strong>
                {column.suggestion && field === column.suggestion.field && (
                  <span
                    className={`badge confidence-${column.suggestion.confidence}`}
                  >
                    {reasonText[column.suggestion.reason]}
                  </span>
                )}
              </div>
              <label>
                <span className="visually-hidden">
                  Field for column {column.letter}
                </span>
                <select
                  value={field ?? (item ? `payItem:${item.kind}` : '')}
                  disabled={busy}
                  aria-label={`Field for column ${column.letter} (${column.header})`}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (
                      value === 'payItem:allowance' ||
                      value === 'payItem:deduction'
                    ) {
                      const kind =
                        value === 'payItem:allowance'
                          ? 'allowance'
                          : 'deduction';
                      const known = payItems[column.index] ?? column.payItem;
                      setColumn(column.index, null, {
                        kind,
                        code: known?.code ?? codeFromHeader(column.header),
                        name:
                          known?.name ??
                          (column.header.trim().slice(0, 80) || 'Pay item'),
                      });
                    } else
                      setColumn(
                        column.index,
                        (value || null) as ImportField | null,
                        null,
                      );
                  }}
                >
                  <option value="">Not imported</option>
                  <optgroup label="Pay items (same every month)">
                    <option value="payItem:allowance">
                      {payItemKindLabel.allowance}
                    </option>
                    <option value="payItem:deduction">
                      {payItemKindLabel.deduction}
                    </option>
                  </optgroup>
                  {grouped.map(([group, fields]) => (
                    <optgroup key={group} label={groupLabels[group]}>
                      {fields.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                          {used.has(f.key) && f.key !== field
                            ? ' (in use)'
                            : ''}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              {column.samples.length > 0 && (
                <p className="samples">
                  <span className="muted">For example:</span>{' '}
                  {column.samples.join(' · ')}
                </p>
              )}
              {item && (
                <div className="pay-item-fields">
                  <label>
                    Name on payslips
                    <input
                      value={item.name}
                      maxLength={80}
                      disabled={busy}
                      onChange={(e) =>
                        editPayItem(column.index, { name: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Code
                    <input
                      value={item.code}
                      maxLength={32}
                      disabled={busy}
                      autoCapitalize="characters"
                      spellCheck={false}
                      onChange={(e) =>
                        editPayItem(column.index, {
                          code: e.target.value.toUpperCase(),
                        })
                      }
                    />
                  </label>
                  <p className="muted">
                    Each person's amount is paid
                    {item.kind === 'deduction' ? ' (as a deduction)' : ''} every
                    month from your first payroll month. Blank or 0 means they
                    don't get it.
                  </p>
                </div>
              )}
              {column.note && !field && !item && (
                <p className="muted">{noteText[column.note]}</p>
              )}
            </div>
          );
        })}
      </div>

      {!hasNumber && (
        <fieldset className="choice-list">
          <legend>
            There is no employee number column. How should we number employees?
          </legend>
          <label>
            <input
              type="radio"
              name="number-source"
              checked={numberSource === 'generate'}
              onChange={() => setNumberSource('generate')}
            />
            Number them automatically (EMP-001, EMP-002…)
          </label>
          <label>
            <input
              type="radio"
              name="number-source"
              checked={numberSource === 'nrc'}
              disabled={!used.has('nrc')}
              onChange={() => setNumberSource('nrc')}
            />
            Use each person's NRC number
            {!used.has('nrc') ? ' (choose the NRC column first)' : ''}
          </label>
          <label>
            <input
              type="radio"
              name="number-source"
              checked={numberSource === 'column'}
              onChange={() => setNumberSource('column')}
            />
            I'll choose a column above
          </label>
        </fieldset>
      )}
      {used.has('fullName') && (
        <label className="inline-field">
          In the full name column, the surname is
          <select
            value={nameOrder}
            onChange={(e) => setNameOrder(e.target.value as typeof nameOrder)}
          >
            <option value="auto">
              worked out for me (e.g. BANDA, John or John BANDA)
            </option>
            <option value="surname-first">the first word</option>
            <option value="surname-last">the last word</option>
          </select>
        </label>
      )}
      {(draft.preview.dateOrderEvidence.monthFirst ||
        draft.state.dateOrder) && (
        <fieldset className="choice-list">
          <legend>How are dates written in this file?</legend>
          <label>
            <input
              type="radio"
              name="date-order"
              checked={dateOrder === 'dmy'}
              onChange={() => setDateOrder('dmy')}
            />
            Day first (31/01/2024)
          </label>
          <label>
            <input
              type="radio"
              name="date-order"
              checked={dateOrder === 'mdy'}
              onChange={() => setDateOrder('mdy')}
            />
            Month first (01/31/2024)
          </label>
        </fieldset>
      )}
      <Actions>
        <button
          type="button"
          className="secondary"
          onClick={back}
          disabled={busy}
        >
          Back
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void save().then((ok) => {
              if (ok) next();
            })
          }
        >
          Save and continue
        </button>
      </Actions>
    </div>
  );
}

function SetupStep({
  draft,
  busy,
  update,
  next,
  back,
  rulesPath,
}: StepProps & { rulesPath: string }) {
  const [month, setMonth] = useState(
    draft.state.firstPayrollMonth ?? thisMonth(),
  );
  const [opening, setOpening] = useState(draft.state.opening);
  const mapped = (field: ImportField) => draft.state.mapping.includes(field);
  const columnFor = (field: ImportField) =>
    draft.preview.columns.find((c) => c.field === field)?.header;
  // Payroll can only run in a month that verified rules cover. The built-in
  // starting rates show how far ZamPayroll's own rates go.
  const verified = useRemote<{ items: (RulesPeriod & { status: string })[] }>(
    rulesPath && `${rulesPath}?limit=100`,
  );
  const starting = useRemote<RulesPeriod>(
    rulesPath && `${rulesPath}/references/zambia-2026`,
  );
  const known = [
    ...(verified.data?.items.filter((c) => c.status === 'verified') ?? []),
    ...(starting.data ? [starting.data] : []),
  ];
  const ratesEnd = starting.data?.effectiveTo;
  const uncovered =
    /^\d{4}-(0[1-9]|1[0-2])$/.test(month) &&
    known.length > 0 &&
    !rulesCoverMonth(month, known);
  return (
    <div className="wizard-panel">
      <h3>When is your first payroll in ZamPayroll?</h3>
      <label className="inline-field">
        First payroll month
        <input
          type="month"
          value={month}
          required
          onChange={(e) => setMonth(e.target.value)}
        />
      </label>
      <p className="muted">
        Salaries start on 1 {month ? monthLabel(month) : 'that month'}, or on
        the employee's start date if it is later. Earlier salary history stays
        in your old system.
      </p>
      {uncovered && (
        <Notice
          tone="warning"
          title={`No statutory rules cover ${monthLabel(month)} yet`}
        >
          {ratesEnd && ratesEnd < `${month}-01`
            ? `The rates in ZamPayroll end on ${dateLabel(ratesEnd)}. `
            : ''}
          {monthLabel(month)} payroll can't be calculated until rules covering
          it are added and verified. You can still import now.
        </Notice>
      )}

      <h3>Tax paid so far this year</h3>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={opening.enabled}
          onChange={(e) =>
            setOpening({ ...opening, enabled: e.target.checked })
          }
        />
        Include each person's taxable income and PAYE paid so far this year
      </label>
      <p className="muted">
        Turn this on if you have already paid people this tax year in another
        system. PAYE is worked out on the year's totals, so payroll will ask for
        these before it can calculate.
      </p>
      {opening.enabled && (
        <div className="opening-options">
          <p>
            Taxable income:{' '}
            <strong>
              {columnFor('openingTaxableIncome') ?? 'no column chosen'}
            </strong>
            <br />
            PAYE paid:{' '}
            <strong>{columnFor('openingPaye') ?? 'no column chosen'}</strong>
          </p>
          {(!mapped('openingTaxableIncome') || !mapped('openingPaye')) && (
            <p className="notice">
              Go back to Columns and choose both columns, or turn this off.
            </p>
          )}
          {month && (
            <p className="muted">
              Recorded as totals up to the end of the month before{' '}
              {monthLabel(month)}.
            </p>
          )}
          <fieldset className="choice-list">
            <legend>Blank cells</legend>
            <label>
              <input
                type="checkbox"
                checked={opening.blanksAsZero.openingTaxableIncome}
                onChange={(e) =>
                  setOpening({
                    ...opening,
                    blanksAsZero: {
                      ...opening.blanksAsZero,
                      openingTaxableIncome: e.target.checked,
                    },
                  })
                }
              />
              Treat blank taxable income as K 0.00
            </label>
            <label>
              <input
                type="checkbox"
                checked={opening.blanksAsZero.openingPaye}
                onChange={(e) =>
                  setOpening({
                    ...opening,
                    blanksAsZero: {
                      ...opening.blanksAsZero,
                      openingPaye: e.target.checked,
                    },
                  })
                }
              />
              Treat blank PAYE as K 0.00
            </label>
            <p className="muted">
              Tick these only if the people with blanks had no pay this year. A
              zero for someone paid this year makes their PAYE too low.
              Otherwise each blank must be filled in.
            </p>
          </fieldset>
        </div>
      )}
      <Actions>
        <button
          type="button"
          className="secondary"
          onClick={back}
          disabled={busy}
        >
          Back
        </button>
        <button
          type="button"
          disabled={busy || !month}
          onClick={() =>
            void update({ firstPayrollMonth: month, opening }).then((ok) => {
              if (ok) next();
            })
          }
        >
          Review employees
        </button>
      </Actions>
    </div>
  );
}

type ReviewTab = 'fix' | 'changes' | 'existing' | 'ready';

function ReviewStep({
  draft,
  busy,
  update,
  next,
  back,
  goTo,
}: StepProps & { goTo: (step: WizardStep) => void }) {
  const { rows, counts, blockers } = draft.preview;
  const needsFixing = rows.filter((r) => r.status === 'needs-fixing');
  const changed = rows.filter((r) => r.changes.length > 0);
  const existing = rows.filter((r) => r.match);
  const readyRows = rows.filter(
    (r) => r.status === 'create' || r.status === 'update',
  );
  const [tab, setTab] = useState<ReviewTab>(
    needsFixing.length ? 'fix' : 'ready',
  );
  const lists: Record<ReviewTab, PreviewRow[]> = {
    fix: needsFixing,
    changes: changed,
    existing,
    ready: [
      ...readyRows,
      ...rows.filter((r) => r.status === 'skip' && !r.match),
    ],
  };
  const tabs: { key: ReviewTab; label: string; count: number }[] = [
    { key: 'fix', label: 'Needs fixing', count: needsFixing.length },
    { key: 'changes', label: 'Changes we made', count: changed.length },
    { key: 'existing', label: 'Already in ZamPayroll', count: existing.length },
    { key: 'ready', label: 'Ready', count: readyRows.length },
  ];
  const otherBlockers = blockers.filter((b) => b.code !== 'nothing-to-import');
  // Rows warn about blank numbers; a column that isn't there at all is said
  // once here, since payroll approval needs these for everyone.
  const noColumn = payrollNumberFields
    .filter(([field]) => !draft.state.mapping.includes(field))
    .map(([, label]) => label);
  return (
    <div className="wizard-panel">
      <h3>Review employees</h3>
      {draft.kind === 'pdf' && <PdfNotice />}
      <p className="import-summary" role="status">
        {counts.create} to add · {counts.update} to update · {counts.skip}{' '}
        skipped · {counts.needsFixing} need fixing
      </p>
      {counts.create > 0 && noColumn.length > 0 && (
        <Notice tone="warning" title="Payroll needs more numbers">
          Your file has no column for {listLabels(noColumn, 'or')}. You can
          import now, but payroll can't be approved until each new person's{' '}
          {listLabels(noColumn)} {noColumn.length > 1 ? 'are' : 'is'} added in
          their profile.
        </Notice>
      )}
      {otherBlockers.map((b) => (
        <p key={b.code} className="notice error">
          {b.message}{' '}
          <button
            type="button"
            className="text-button"
            onClick={() => goTo(firstBlockedStep(draft) ?? 'columns')}
          >
            Fix this
          </button>
        </p>
      ))}
      <div className="review-tabs" role="tablist" aria-label="Review">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={tab === t.key ? 'active' : 'secondary'}
            onClick={() => setTab(t.key)}
          >
            {t.label} <span className="count">{t.count}</span>
          </button>
        ))}
      </div>
      {tab === 'fix' && needsFixing.length > 1 && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() =>
            void update({
              skips: [
                ...new Set([
                  ...draft.state.skips,
                  ...needsFixing.map((r) => r.row),
                ]),
              ],
            })
          }
        >
          Skip all {needsFixing.length} rows with problems
        </button>
      )}
      {tab === 'changes' && (
        <ul className="change-list">
          {changed.map((row) => (
            <li key={row.row}>
              <strong>
                Row {row.row} · {rowName(row)}
              </strong>
              <ul>
                {row.changes.map((c, i) => (
                  <li key={i}>
                    {ruleText[c.rule] ?? c.rule}:{' '}
                    <span className="from">{c.from}</span> →{' '}
                    <span className="to">{c.to}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
          {!changed.length && (
            <li className="muted">We didn't need to change anything.</li>
          )}
        </ul>
      )}
      {tab !== 'changes' && (
        <div className="row-list">
          {lists[tab].map((row) => (
            <RowCard
              key={`${row.row}-${draft.revision}`}
              row={row}
              draft={draft}
              busy={busy}
              update={update}
            />
          ))}
          {!lists[tab].length && <p className="muted">Nothing here.</p>}
        </div>
      )}
      <Actions>
        <button
          type="button"
          className="secondary"
          onClick={back}
          disabled={busy}
        >
          Back
        </button>
        <button
          type="button"
          disabled={busy || blockers.length > 0 || counts.needsFixing > 0}
          onClick={next}
        >
          Continue to import
        </button>
      </Actions>
    </div>
  );
}

function RowCard({
  row,
  draft,
  busy,
  update,
}: {
  row: PreviewRow;
  draft: Draft;
  busy: boolean;
  update: (patch: DraftPatch) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Partial<Record<RowField, string>>>(
    row.values,
  );
  const [action, setAction] = useState(row.match?.action ?? 'skip');
  const [selected, setSelected] = useState<DecisionField[]>(
    row.match?.fields.filter((f) => f.selected).map((f) => f.field) ?? [],
  );
  // Monthly pay item columns (ADR 0038) and this person's amounts.
  const payColumns = draft.preview.columns.filter((c) => c.payItem);
  const payAmount = (column: number) =>
    row.payItems.find((p) => p.column === column)?.amount ?? '';
  const [payValues, setPayValues] = useState<Record<number, string>>(() =>
    Object.fromEntries(payColumns.map((c) => [c.index, payAmount(c.index)])),
  );
  const label = (field: RowField) => rowFieldLabel(draft.fields, field);
  const columnLabel = (column: number) =>
    draft.preview.columns[column]?.payItem?.name ??
    draft.preview.columns[column]?.header ??
    `Column ${column + 1}`;
  const payErrorColumns = new Set(
    row.issues
      .filter((i) => i.severity === 'error' && i.column !== undefined)
      .map((i) => i.column!),
  );
  const errorFields = new Set(
    row.issues
      .filter((i) => i.severity === 'error' && i.field)
      .map((i) => i.field!),
  );
  const editable = reviewFields.filter(
    (f) =>
      row.values[f] !== undefined ||
      errorFields.has(f) ||
      [
        'employeeNumber',
        'givenName',
        'familyName',
        'positionTitle',
        'startsOn',
        'salary',
      ].includes(f) ||
      (draft.state.opening.enabled && f.startsWith('opening')),
  );
  const skippedByUser = draft.state.skips.includes(row.row);

  const saveFixes = () => {
    const fixes = [
      ...editable.flatMap((field) =>
        (values[field] ?? '') !== (row.values[field] ?? '')
          ? [
              {
                row: row.row,
                field: field as string,
                value: values[field] ?? '',
              },
            ]
          : [],
      ),
      ...payColumns.flatMap((c) =>
        (payValues[c.index] ?? '') !== payAmount(c.index) ||
        payErrorColumns.has(c.index)
          ? [
              {
                row: row.row,
                field: payItemFixKey(c.index),
                value: payValues[c.index] ?? '',
              },
            ]
          : [],
      ),
    ];
    if (!fixes.length) {
      setEditing(false);
      return;
    }
    void update({ fixes }).then((ok) => ok && setEditing(false));
  };

  return (
    <article
      className={`row-card status-${row.status}`}
      aria-label={`Row ${row.row}: ${rowName(row)}`}
    >
      <header>
        <div>
          <strong>{rowName(row)}</strong>
          <span className="muted">
            Row {row.row}
            {row.values.employeeNumber ? ` · ${row.values.employeeNumber}` : ''}
          </span>
        </div>
        <span className={`badge row-status ${row.status}`}>
          {row.status === 'skip' && row.skipReason
            ? skipText[row.skipReason]
            : statusText[row.status]}
        </span>
      </header>
      {!editing && (
        <dl className="row-values">
          {(['positionTitle', 'startsOn', 'salary'] as const).map((f) =>
            row.display[f] ? (
              <div key={f}>
                <dt>{label(f)}</dt>
                <dd>
                  {f === 'startsOn'
                    ? dateLabel(row.values.startsOn!)
                    : row.display[f]}
                  {row.edited.includes(f) && (
                    <span className="edited"> · edited by you</span>
                  )}
                </dd>
              </div>
            ) : null,
          )}
          {row.payItems.map((p) => (
            <div key={p.column}>
              <dt>
                {p.name}
                {p.kind === 'deduction' ? ' (deduction)' : ''}
              </dt>
              <dd>
                {p.display}
                {row.edited.includes(payItemFixKey(p.column)) && (
                  <span className="edited"> · edited by you</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {row.issues.length > 0 && (
        <ul className="row-issues">
          {row.issues.map((issue, i) => (
            <li key={i} className={issue.severity}>
              {issue.field ? (
                <strong>{label(issue.field)}: </strong>
              ) : issue.column !== undefined ? (
                <strong>{columnLabel(issue.column)}: </strong>
              ) : null}
              {issue.message}
            </li>
          ))}
        </ul>
      )}
      {row.changes.length > 0 && !editing && (
        <details className="row-changes">
          <summary>
            {row.changes.length} automatic{' '}
            {row.changes.length === 1 ? 'change' : 'changes'}
          </summary>
          <ul>
            {row.changes.map((c, i) => (
              <li key={i}>
                {ruleText[c.rule] ?? c.rule}: {c.from} → {c.to}
              </li>
            ))}
          </ul>
        </details>
      )}

      {row.match && (
        <div className="match-panel">
          <p>
            Already in ZamPayroll as <strong>{row.match.employeeNumber}</strong>{' '}
            · {row.match.name} (matched by{' '}
            {row.match.matchedBy
              .map((m) =>
                m === 'employeeNumber' ? 'employee number' : m.toUpperCase(),
              )
              .join(' and ')}
            )
          </p>
          <fieldset className="choice-list">
            <legend className="visually-hidden">
              What to do with row {row.row}
            </legend>
            <label>
              <input
                type="radio"
                name={`match-${row.row}`}
                checked={action === 'skip'}
                onChange={() => setAction('skip')}
              />
              Skip this row, keep what is in ZamPayroll
            </label>
            <label>
              <input
                type="radio"
                name={`match-${row.row}`}
                checked={action === 'update'}
                disabled={!row.match.fields.some((f) => f.updatable)}
                onChange={() => setAction('update')}
              />
              Update only the fields I tick
            </label>
          </fieldset>
          {action === 'update' && (
            <ul className="diff-list">
              {row.match.fields.map((diff) => (
                <li key={diff.field}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.includes(diff.field)}
                      disabled={!diff.updatable}
                      onChange={(e) =>
                        setSelected((s) =>
                          e.target.checked
                            ? [...s, diff.field]
                            : s.filter((f) => f !== diff.field),
                        )
                      }
                    />
                    <span>
                      <strong>{diff.label}</strong>:{' '}
                      <span className="from">{diff.current}</span> →{' '}
                      <span className="to">{diff.incoming}</span>
                      {diff.reason && (
                        <span className="muted"> ({diff.reason})</span>
                      )}
                    </span>
                  </label>
                </li>
              ))}
              {!row.match.fields.length && (
                <li className="muted">
                  Nothing in this row differs from ZamPayroll.
                </li>
              )}
            </ul>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void update({
                decisions: [
                  {
                    row: row.row,
                    action,
                    fields: action === 'update' ? selected : [],
                  },
                ],
              })
            }
          >
            Save choice
          </button>
        </div>
      )}

      {editing && (
        <div className="row-edit">
          {editable.map((field) => (
            <label
              key={field}
              className={errorFields.has(field) ? 'has-error' : ''}
            >
              {label(field)}
              <input
                value={values[field] ?? ''}
                inputMode={
                  field === 'salary' || field.startsWith('opening')
                    ? 'decimal'
                    : undefined
                }
                placeholder={
                  field === 'startsOn'
                    ? 'e.g. 01/03/2024'
                    : field === 'salary'
                      ? 'e.g. 12500.00'
                      : undefined
                }
                onChange={(e) =>
                  setValues({ ...values, [field]: e.target.value })
                }
              />
            </label>
          ))}
          {payColumns.map((c) => (
            <label
              key={`pay-${c.index}`}
              className={payErrorColumns.has(c.index) ? 'has-error' : ''}
            >
              {c.payItem!.name}
              {c.payItem!.kind === 'deduction' ? ' (deduction)' : ''}
              <input
                value={payValues[c.index] ?? ''}
                inputMode="decimal"
                placeholder="Blank if none"
                onChange={(e) =>
                  setPayValues({ ...payValues, [c.index]: e.target.value })
                }
              />
            </label>
          ))}
        </div>
      )}
      {!row.match && row.skipReason !== 'total-row' && (
        <div className="row-actions">
          {editing ? (
            <>
              <button
                type="button"
                className="secondary"
                onClick={() => setEditing(false)}
                disabled={busy}
              >
                Cancel
              </button>
              <button type="button" onClick={saveFixes} disabled={busy}>
                Save fixes
              </button>
            </>
          ) : (
            <>
              {!skippedByUser && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setEditing(true)}
                  disabled={busy}
                >
                  {row.status === 'needs-fixing' ? 'Fix' : 'Edit'}
                </button>
              )}
              {row.edited.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    void update({
                      fixes: row.edited.map((field) => ({
                        row: row.row,
                        field,
                        value: null,
                      })),
                    })
                  }
                >
                  Use file values
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void update({
                    skips: skippedByUser
                      ? draft.state.skips.filter((r) => r !== row.row)
                      : [...draft.state.skips, row.row],
                  })
                }
              >
                {skippedByUser ? 'Include this row' : 'Skip this row'}
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}

function ConfirmStep({
  draft,
  busy,
  commit,
  back,
}: {
  draft: Draft;
  busy: boolean;
  commit: (saveLayout: boolean) => Promise<boolean>;
  back: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  // Worth keeping when the sheet has amounts ZamPayroll works out each month.
  const amountColumns = hasPayrollAmounts(draft);
  const [keepLayout, setKeepLayout] = useState(amountColumns);
  const { counts, openingAsOf, rows } = draft.preview;
  const warnings = rows.reduce(
    (n, r) =>
      n +
      (r.status === 'skip'
        ? 0
        : r.issues.filter((i) => i.severity === 'warning').length),
    0,
  );
  // People getting each monthly pay item (ADR 0038).
  const payItems = draft.preview.columns.flatMap((c) =>
    c.payItem
      ? [
          {
            ...c.payItem,
            people: rows.filter(
              (r) =>
                r.status === 'create' &&
                r.payItems.some((p) => p.column === c.index),
            ).length,
          },
        ]
      : [],
  );
  const hasAllowances = payItems.some(
    (p) => p.kind === 'allowance' && p.people > 0,
  );
  return (
    <div className="wizard-panel">
      <h3>Ready to import</h3>
      <ul className="confirm-summary">
        <li>
          <strong>{counts.create}</strong> employees will be added with their
          monthly basic salaries from 1{' '}
          {monthLabel(draft.state.firstPayrollMonth!)}.
        </li>
        {payItems.some((p) => p.people > 0) && (
          <li>
            Monthly pay items from the same date:{' '}
            {payItems
              .filter((p) => p.people > 0)
              .map(
                (p) =>
                  `${p.name}${p.kind === 'deduction' ? ' (deduction)' : ''} for ${p.people} ${p.people === 1 ? 'person' : 'people'}`,
              )
              .join('; ')}
            .
          </li>
        )}
        {counts.update > 0 && (
          <li>
            <strong>{counts.update}</strong> existing employees will have only
            the fields you ticked updated.
          </li>
        )}
        <li>
          <strong>{counts.skip}</strong> rows will be skipped.
        </li>
        {counts.changes > 0 && (
          <li>
            We made <strong>{counts.changes}</strong> automatic changes. Each
            one is in the report.
          </li>
        )}
        {warnings > 0 && (
          <li>
            <strong>{warnings}</strong> warnings to keep in mind (shown on the
            review cards).
          </li>
        )}
        {openingAsOf && (
          <li>
            Tax paid so far is recorded as totals up to {dateLabel(openingAsOf)}
            .
          </li>
        )}
      </ul>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(e) => setConfirmed(e.target.checked)}
        />
        I reviewed these employees and salary amounts.
      </label>
      {amountColumns && (
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={keepLayout}
            disabled={busy}
            onChange={(e) => setKeepLayout(e.target.checked)}
          />
          Use this sheet's layout for payroll downloads
        </label>
      )}
      {amountColumns && (
        <p className="muted">
          Each payroll can then be downloaded with the same columns and headings
          as {draft.fileName}, filled with ZamPayroll's figures.
        </p>
      )}
      {hasAllowances && (
        <Notice tone="info" title="Next: how each allowance is taxed">
          Before the first payroll, choose each allowance's PAYE, NAPSA and
          NHIMA treatment in Statutory rules. ZamPayroll doesn't decide how
          allowances are taxed.
        </Notice>
      )}
      <p className="muted">
        Everything is saved together, or nothing is. You can undo this import
        until a payroll run includes any of these employees.
      </p>
      <Actions>
        <button
          type="button"
          className="secondary"
          onClick={back}
          disabled={busy}
        >
          Back
        </button>
        <button
          type="button"
          disabled={!confirmed || busy}
          onClick={() => void commit(amountColumns && keepLayout)}
        >
          {busy
            ? 'Importing…'
            : `Import ${counts.create + counts.update} employees`}
        </button>
      </Actions>
    </div>
  );
}

function DoneStep({
  base,
  result,
  undone,
  busy,
  undo,
  finish,
  again,
}: {
  base: string;
  result: CommitResult;
  undone: boolean;
  busy: boolean;
  undo: () => void;
  finish: () => void;
  again: () => void;
}) {
  return (
    <div className="wizard-panel">
      {undone ? (
        <p className="notice success" role="status">
          The import was undone. Added employees were removed and updated
          details were restored.
        </p>
      ) : (
        <p className="notice success" role="status">
          Imported: {result.created} added, {result.updated} updated,{' '}
          {result.skipped} skipped.
        </p>
      )}
      <Actions>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            void download(
              `${base}/employee-import-batches/${result.batchId}/report`,
              'employee-import-report.csv',
            )
          }
        >
          Download import report
        </button>
        {!undone && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  'Undo this import? Added employees are removed and updated details restored.',
                )
              )
                undo();
            }}
          >
            Undo import
          </button>
        )}
        {undone ? (
          <button type="button" onClick={again}>
            Import a corrected file
          </button>
        ) : (
          <button type="button" onClick={finish}>
            Go to employees
          </button>
        )}
      </Actions>
    </div>
  );
}
