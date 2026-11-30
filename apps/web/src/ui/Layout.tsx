import { useId, type ReactNode } from 'react';

/**
 * A page or panel heading with one line of context and at most one primary
 * action, placed where the eye ends the line.
 */
export function PageHeader({
  title,
  description,
  action,
  level = 1,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  level?: 1 | 2;
}) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <header className="page-head">
      <div className="page-head-text">
        <Heading>{title}</Heading>
        {description && <p className="page-head-description">{description}</p>}
      </div>
      {action && <div className="page-head-action">{action}</div>}
    </header>
  );
}

/**
 * A titled group of content. "card" sits on a white surface; "plain" is
 * separated only by space and a rule, for content that is already a list.
 */
export function Section({
  title,
  description,
  actions,
  variant = 'card',
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  variant?: 'card' | 'plain';
  children?: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      className={`section section--${variant}${className ? ` ${className}` : ''}`}
      aria-labelledby={id}
    >
      <div className="section-head">
        <div>
          <h2 id={id}>{title}</h2>
          {description && <p className="section-description">{description}</p>}
        </div>
        {actions && <div className="section-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
