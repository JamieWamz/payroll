import { useRef, useState, type FormEvent, type ReactNode } from 'react';

import { message } from '../api';
import { Button } from './Button';
import { Notice } from './Feedback';

/**
 * A form with one submit action. While the action runs the fields are
 * locked and the button says so; a failure appears beside the button and
 * takes focus so it is heard; entered values are never cleared on error.
 * The action may return a confirmation to show. Field checks happen in the
 * fields themselves (see TextField); the first field with a problem gets
 * focus when the person submits.
 */
export function Form({
  action,
  submitLabel,
  busyLabel = 'Working…',
  block = false,
  secondary,
  className,
  children,
  'aria-label': ariaLabel,
}: {
  action: (values: Record<string, string>) => Promise<string | void>;
  submitLabel: ReactNode;
  busyLabel?: ReactNode;
  /** Full-width submit (account screens and phones). */
  block?: boolean;
  /** A quieter action beside the submit button, such as Cancel. */
  secondary?: ReactNode;
  className?: string;
  children: ReactNode;
  'aria-label'?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const values = Object.fromEntries(
      [...new FormData(event.currentTarget)].filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === 'string' && entry[1] !== '',
      ),
    );
    setBusy(true);
    setError('');
    setDone('');
    void action(values)
      .then((result) => setDone(result ?? ''))
      .catch((failure: unknown) => {
        setError(message(failure));
        window.requestAnimationFrame(() => errorRef.current?.focus());
      })
      .finally(() => setBusy(false));
  };
  return (
    <form
      className={`form${className ? ` ${className}` : ''}`}
      aria-label={ariaLabel}
      onSubmit={submit}
      onInvalidCapture={(event) => {
        // Browsers stop at the first invalid field; move focus there once.
        if (focused.current) return;
        focused.current = true;
        (event.target as HTMLElement).focus();
        window.setTimeout(() => (focused.current = false), 0);
      }}
      onChange={() => {
        if (done) setDone('');
      }}
    >
      <fieldset disabled={busy} className="form-fields">
        {children}
      </fieldset>
      {error && (
        <div ref={errorRef} tabIndex={-1} className="form-message">
          <Notice tone="danger" role="alert">
            {error}
          </Notice>
        </div>
      )}
      {done && (
        <Notice tone="success" role="status">
          {done}
        </Notice>
      )}
      <div className="form-actions">
        <Button type="submit" block={block} busy={busy} busyLabel={busyLabel}>
          {submitLabel}
        </Button>
        {secondary}
      </div>
    </form>
  );
}
