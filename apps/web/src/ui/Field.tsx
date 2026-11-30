import {
  useId,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';

/** Plain-language messages for the browser's own validity checks. */
function problem(input: HTMLInputElement, label: string): string {
  const name = label.charAt(0).toLowerCase() + label.slice(1);
  const v = input.validity;
  if (v.valueMissing) return `Enter ${name}.`;
  if (v.typeMismatch && input.type === 'email')
    return 'Enter an email address like name@company.com.';
  if (v.tooShort)
    return `${label} needs at least ${input.minLength} characters.`;
  if (v.patternMismatch) return `Check the format of ${name}.`;
  return input.validationMessage;
}

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'children'> & {
  label: string;
  hint?: ReactNode;
  /** An error from the server or the screen, shown beside the field. */
  error?: string;
  /** Say what a pattern expects, in words. */
  patternMessage?: string;
  /** Extra control inside the input row (for example Show password). */
  addon?: ReactNode;
};

/**
 * A labelled text input with its hint and error wired to it. The browser's
 * checks (required, type, pattern, length) run as usual, but their messages
 * appear here in plain words: after the person leaves the field, and for
 * every field at once when they submit.
 */
export function TextField({
  label,
  hint,
  error,
  patternMessage,
  addon,
  id: givenId,
  className,
  onBlur,
  onInvalid,
  onChange,
  ...input
}: InputProps) {
  const generated = useId();
  const id = givenId ?? generated;
  const [local, setLocal] = useState('');
  const shown = error || local;
  const describe = (element: HTMLInputElement) =>
    element.validity.patternMismatch && patternMessage
      ? patternMessage
      : problem(element, label);
  const describedBy =
    [hint ? `${id}-hint` : '', shown ? `${id}-error` : '']
      .filter(Boolean)
      .join(' ') || undefined;
  return (
    <div className={`field${className ? ` ${className}` : ''}`}>
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      {shown && (
        <p id={`${id}-error`} className="field-error">
          <span className="visually-hidden">Error: </span>
          {shown}
        </p>
      )}
      <div className={addon ? 'field-row' : undefined}>
        <input
          {...input}
          id={id}
          aria-describedby={describedBy}
          aria-invalid={shown ? true : undefined}
          onInvalid={(event: FormEvent<HTMLInputElement>) => {
            // Show the message here instead of the browser's bubble.
            event.preventDefault();
            setLocal(describe(event.currentTarget));
            onInvalid?.(event);
          }}
          onBlur={(event) => {
            const element = event.currentTarget;
            if (element.value !== '' || local)
              setLocal(element.validity.valid ? '' : describe(element));
            onBlur?.(event);
          }}
          onChange={(event) => {
            if (local && event.currentTarget.validity.valid) setLocal('');
            onChange?.(event);
          }}
        />
        {addon}
      </div>
    </div>
  );
}

/**
 * A password field with a Show/Hide control; paste and autofill work. A
 * confirmation field passes toggle={false} and follows the main field's
 * shared `visible` state, so one control shows or hides both.
 */
export function PasswordField({
  visible: controlledVisible,
  onVisibleChange,
  toggle: showToggle = true,
  ...props
}: Omit<InputProps, 'type' | 'addon'> & {
  /** Share visibility between a password and its confirmation. */
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
  /** Whether this field has its own Show/Hide control. */
  toggle?: boolean;
}) {
  const [ownVisible, setOwnVisible] = useState(false);
  const visible = controlledVisible ?? ownVisible;
  const toggle = () => {
    setOwnVisible(!visible);
    onVisibleChange?.(!visible);
  };
  return (
    <TextField
      {...props}
      className={[showToggle ? 'field--password' : '', props.className ?? '']
        .filter(Boolean)
        .join(' ')}
      type={visible ? 'text' : 'password'}
      autoCapitalize="none"
      spellCheck={false}
      addon={
        showToggle && (
          // The label says what a press will do, so no aria-pressed.
          <button
            type="button"
            className="field-toggle"
            aria-label={visible ? 'Hide password' : 'Show password'}
            onClick={toggle}
          >
            {visible ? 'Hide' : 'Show'}
          </button>
        )
      }
    />
  );
}

/**
 * Label, hint and error around any other control (a select, a textarea).
 * The child receives the ids to wire up.
 */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: (control: {
    id: string;
    'aria-describedby'?: string;
    'aria-invalid'?: true;
  }) => ReactNode;
}) {
  const id = useId();
  const describedBy =
    [hint ? `${id}-hint` : '', error ? `${id}-error` : '']
      .filter(Boolean)
      .join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="field-error">
          <span className="visually-hidden">Error: </span>
          {error}
        </p>
      )}
      {children({
        id,
        ...(describedBy ? { 'aria-describedby': describedBy } : {}),
        ...(error ? { 'aria-invalid': true as const } : {}),
      })}
    </div>
  );
}
