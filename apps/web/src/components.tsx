import { useId, useState, type ReactNode } from 'react';
import { message } from './api';
import { Button } from './ui/Button';
import { DataList, type DataColumn } from './ui/DataList';
import { ErrorState, LoadingState, Notice } from './ui/Feedback';
import { Section } from './ui/Layout';

/*
 * Older screen helpers, now drawn with the design system (ui/): EntryForm is
 * a titled Section with Field markup, DataTable is a DataList, Loading is
 * LoadingState or ErrorState. Their props are unchanged so every screen
 * picks up the same look.
 */

export interface Field {
  name: string;
  label: string;
  type?: string;
  optional?: boolean;
  options?: { value: string; label: string }[];
  hint?: string;
  maxLength?: number;
  defaultValue?: string;
  rows?: number;
}
export function EntryForm({
  title,
  fields,
  submit,
  action,
  children,
  variant = 'card',
  submitVariant = 'primary',
  description,
  columns = false,
}: {
  title: string;
  fields: Field[];
  submit: string;
  action: (values: Record<string, string>) => Promise<string>;
  children?: ReactNode;
  /** "plain" for settings pages: space and a rule instead of a card. */
  variant?: 'card' | 'plain';
  /** One primary action per screen: other forms use "secondary". */
  submitVariant?: 'primary' | 'secondary';
  description?: ReactNode;
  /** Short fields side by side from 768px. */
  columns?: boolean;
}) {
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  return (
    <Section
      title={title}
      variant={variant}
      description={description}
      className="entry-form"
    >
      <form
        className="form"
        onChange={() => {
          setResult('');
          setError('');
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          const values = Object.fromEntries(
            [...new FormData(event.currentTarget)].filter(
              ([, value]) => value !== '',
            ),
          ) as Record<string, string>;
          setBusy(true);
          setError('');
          setResult('');
          void action(values)
            .then(setResult)
            .catch((failure: unknown) => setError(message(failure)))
            .finally(() => setBusy(false));
        }}
      >
        <fieldset
          disabled={busy}
          className={`form-fields${columns ? ' form-fields--columns' : ''}`}
        >
          {fields.map((field) => {
            const id = `${formId}-${field.name}`;
            const hint = field.hint ? `${id}-hint` : undefined;
            return (
              <div key={field.name} className="field">
                <label htmlFor={id}>{field.label}</label>
                {field.hint && (
                  <p id={hint} className="field-hint">
                    {field.hint}
                  </p>
                )}
                {field.options ? (
                  <select
                    id={id}
                    name={field.name}
                    required={!field.optional}
                    defaultValue={field.defaultValue ?? ''}
                    aria-describedby={hint}
                  >
                    <option value="">Select…</option>
                    {field.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : field.rows ? (
                  <textarea
                    id={id}
                    name={field.name}
                    rows={field.rows}
                    required={!field.optional}
                    defaultValue={field.defaultValue}
                    maxLength={field.maxLength ?? 65536}
                    aria-describedby={hint}
                  />
                ) : (
                  <input
                    id={id}
                    name={field.name}
                    type={field.type ?? 'text'}
                    defaultValue={field.defaultValue}
                    aria-describedby={hint}
                    required={!field.optional}
                    maxLength={field.maxLength ?? 240}
                  />
                )}
              </div>
            );
          })}
          {children}
        </fieldset>
        {error && (
          <Notice tone="danger" role="alert">
            {error}
          </Notice>
        )}
        {result && (
          <Notice tone="success" role="status">
            {result}
          </Notice>
        )}
        <div className="form-actions">
          <Button type="submit" variant={submitVariant} busy={busy}>
            {submit}
          </Button>
        </div>
      </form>
    </Section>
  );
}

/** Amounts as the API formats them ("K 1,234.00", "−K 12.00 (refund)"). */
const moneyText = /^[−-]?\s?K\s?[\d,]+\.\d{2}/;

/**
 * A table from 768px that stacks into labelled rows on phones (DataList).
 * The first column names the row; an empty heading marks the actions
 * column; columns whose every cell is an amount are right-aligned.
 */
export function DataTable({
  columns,
  rows,
  empty = 'No records yet.',
  caption,
  phoneColumns,
  numeric,
}: {
  columns: string[];
  rows: ReactNode[][];
  empty?: string;
  /** Names the table for screen readers; it isn't shown. */
  caption: string;
  /** Column indexes kept on phones; the rest stay in the table view. */
  phoneColumns?: number[];
  /** Column indexes holding numbers (amounts are detected). */
  numeric?: number[];
}) {
  const isNumeric = (index: number) =>
    numeric?.includes(index) ||
    (rows.length > 0 &&
      rows.every((row) => {
        const cell = row[index];
        return typeof cell === 'string' && moneyText.test(cell);
      }));
  const definitions: DataColumn<{ key: number; cells: ReactNode[] }>[] =
    columns.map((header, index) => ({
      key: String(index),
      header: header || 'Actions',
      cell: (row) => row.cells[index],
      ...(index === 0 ? { primary: true } : {}),
      ...(header === '' ? { action: true } : {}),
      ...(isNumeric(index) ? { numeric: true } : {}),
      ...(phoneColumns && !phoneColumns.includes(index)
        ? { phoneHidden: true }
        : {}),
    }));
  return (
    <DataList
      caption={caption}
      columns={definitions}
      rows={rows.map((cells, key) => ({ key, cells }))}
      rowKey={(row) => String(row.key)}
      empty={empty}
    />
  );
}

/** Waiting for a screen's records, or why they didn't arrive. */
export function Loading({ error }: { error: string }) {
  return error ? <ErrorState message={error} /> : <LoadingState />;
}

export function ActionButton({
  children,
  action,
  className = 'secondary',
  disabled = false,
}: {
  children: ReactNode;
  action: () => Promise<void>;
  className?: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <span className="action-control">
      <button
        type="button"
        className={className}
        disabled={busy || disabled}
        aria-busy={busy || undefined}
        onClick={() => {
          setBusy(true);
          setError('');
          void action()
            .catch((e: unknown) => setError(message(e)))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? 'Working…' : children}
      </button>
      {error && (
        <span role="alert" className="action-error">
          {error}
        </span>
      )}
    </span>
  );
}
