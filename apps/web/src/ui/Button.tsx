import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

/**
 * One button vocabulary: primary (one per screen), secondary, ghost (a
 * quiet text action) and danger. While busy it stays the same size, is
 * disabled and says what is happening; assistive tech hears aria-busy.
 */
export function Button({
  variant = 'primary',
  busy = false,
  busyLabel = 'Working…',
  block = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  busy?: boolean;
  busyLabel?: ReactNode;
  /** Full width of its container. */
  block?: boolean;
}) {
  const classes = [
    'btn',
    `btn--${variant}`,
    variant === 'secondary' ? 'secondary' : '',
    variant === 'ghost' ? 'text-button' : '',
    variant === 'danger' ? 'danger' : '',
    block ? 'btn--block' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button
      {...rest}
      type={type}
      className={classes}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    >
      {busy ? busyLabel : children}
    </button>
  );
}
