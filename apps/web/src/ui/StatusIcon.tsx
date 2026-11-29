/** Status icons always sit next to words; colour is never the only signal. */
export type StatusKind = 'success' | 'warning' | 'danger' | 'info';

const paths: Record<StatusKind, string> = {
  success: 'M20 6 9 17l-5-5',
  warning:
    'M12 9v4 M12 17h.01 M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  danger: 'M12 8v4 M12 16h.01 M7.9 2h8.2L22 7.9v8.2L16.1 22H7.9L2 16.1V7.9z',
  info: 'M12 16v-4 M12 8h.01 M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z',
};

export function StatusIcon({ kind }: { kind: StatusKind }) {
  return (
    <svg
      className={`status-icon status-icon--${kind}`}
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[kind]} />
    </svg>
  );
}
