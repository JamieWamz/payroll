import type { ReactNode } from 'react';

/**
 * Returns from a detail view to its list. A drawn chevron instead of an
 * arrow character, so screen readers hear only the words.
 */
export function BackButton({
  onClick,
  children,
}: {
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className="text-button back-link" onClick={onClick}>
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m15 18-6-6 6-6" />
      </svg>
      {children}
    </button>
  );
}
