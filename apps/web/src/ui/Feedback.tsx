import type { ReactNode } from 'react';

type Tone = 'info' | 'success' | 'warning' | 'danger';

/**
 * A message with an icon and words; colour is never the only signal.
 * Pass role="alert" for a blocking error, role="status" for confirmation.
 */
export function Notice({
  tone = 'info',
  title,
  role,
  children,
}: {
  tone?: Tone;
  title?: ReactNode;
  role?: 'alert' | 'status';
  children: ReactNode;
}) {
  const legacy =
    tone === 'danger' ? ' error' : tone === 'info' ? '' : ` ${tone}`;
  return (
    <div className={`notice notice--${tone}${legacy}`} role={role}>
      {title && <p className="notice-title">{title}</p>}
      <div className="notice-body">{children}</div>
    </div>
  );
}

/** A short status label: an icon shape plus words. */
export function StatusBadge({
  tone = 'neutral',
  children,
}: {
  tone?: Tone | 'neutral';
  children: ReactNode;
}) {
  return (
    <span className={`status-badge status-badge--${tone}`}>
      <span className="status-badge-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

/** What goes here, and the one next step. */
export function EmptyState({
  title,
  children,
  action,
  headingLevel = 2,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <div className="empty-state">
      <Heading>{title}</Heading>
      {children && <div className="empty-state-body">{children}</div>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

/** Polite progress text that reserves a little space. */
export function LoadingState({ label = 'Loading…' }: { label?: string }) {
  return (
    <p className="loading-state" role="status">
      <span className="loading-state-bar" aria-hidden="true" />
      {label}
    </p>
  );
}

/** A plain failure message with a way to try again. */
export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="error-state">
      <Notice tone="danger" role="alert">
        {message}
      </Notice>
      {onRetry && (
        <button type="button" className="secondary" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
