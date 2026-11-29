import { useId, useState, type ReactNode } from 'react';
import { message } from './api';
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
}: {
  title: string;
  fields: Field[];
  submit: string;
  action: (values: Record<string, string>) => Promise<string>;
  children?: ReactNode;
}) {
  const formId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  return (
    <section className="card">
      <h2>{title}</h2>
      <form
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
        <fieldset disabled={busy} className="fields">
          {fields.map((field) => (
            <div key={field.name} className="form-field">
              <label htmlFor={`${formId}-${field.name}`}>{field.label}</label>
              {field.options ? (
                <select
                  id={`${formId}-${field.name}`}
                  name={field.name}
                  required={!field.optional}
                  defaultValue={field.defaultValue ?? ''}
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
                  id={`${formId}-${field.name}`}
                  name={field.name}
                  rows={field.rows}
                  required={!field.optional}
                  defaultValue={field.defaultValue}
                  maxLength={field.maxLength ?? 65536}
                  aria-describedby={
                    field.hint ? `${formId}-${field.name}-hint` : undefined
                  }
                />
              ) : (
                <input
                  id={`${formId}-${field.name}`}
                  name={field.name}
                  type={field.type ?? 'text'}
                  defaultValue={field.defaultValue}
                  aria-describedby={
                    field.hint ? `${formId}-${field.name}-hint` : undefined
                  }
                  required={!field.optional}
                  maxLength={field.maxLength ?? 240}
                />
              )}
              {field.hint && (
                <small id={`${formId}-${field.name}-hint`}>{field.hint}</small>
              )}
            </div>
          ))}
          {children}
          <div className="form-actions">
            <button type="submit">{busy ? 'Working…' : submit}</button>
          </div>
        </fieldset>
        {error && (
          <p className="notice error" role="alert">
            {error}
          </p>
        )}
        {result && (
          <p className="notice success" role="status">
            {result}
          </p>
        )}
      </form>
    </section>
  );
}
export function DataTable({
  columns,
  rows,
  empty = 'No records yet.',
  caption,
  phoneColumns,
}: {
  columns: string[];
  rows: ReactNode[][];
  empty?: string;
  caption?: string;
  /** Column indexes kept on phone cards; the rest stay in the table view. */
  phoneColumns?: number[];
}) {
  const phoneOnly = (index: number) =>
    phoneColumns && !phoneColumns.includes(index) ? 'hide-on-phone' : undefined;
  return rows.length === 0 ? (
    <p className="empty">{empty}</p>
  ) : (
    <div
      className="table-wrap cards"
      tabIndex={0}
      role="region"
      aria-label={caption ?? 'Data table'}
    >
      <table>
        {caption && <caption className="visually-hidden">{caption}</caption>}
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (
                // On phones each row becomes a card labelled by its columns.
                <td
                  key={cellIndex}
                  data-label={columns[cellIndex] ?? ''}
                  className={phoneOnly(cellIndex)}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Loading({ error }: { error: string }) {
  return error ? (
    <p className="notice error" role="alert">
      {error}
    </p>
  ) : (
    <p className="empty" role="status">
      Loading company records…
    </p>
  );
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
        className={className}
        disabled={busy || disabled}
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
