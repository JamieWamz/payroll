export type Theme = 'dark' | 'light';

const icons: Record<Theme, string> = {
  // Shown in light mode: a moon (switch to dark).
  light: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  // Shown in dark mode: a sun (switch to light).
  dark: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M12 1v2 M12 21v2 M4.2 4.2l1.4 1.4 M18.4 18.4l1.4 1.4 M1 12h2 M21 12h2 M4.2 19.8l1.4-1.4 M18.4 5.6l1.4-1.4',
};

export function ThemeToggle({
  theme,
  toggle,
  compact = false,
  className = 'theme-toggle secondary',
}: {
  theme: Theme;
  toggle: () => void;
  /** Icon only; the accessible name still says what it does. */
  compact?: boolean;
  className?: string;
}) {
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      className={compact ? 'theme-toggle theme-toggle--compact' : className}
      aria-label={`Switch to ${nextTheme} mode`}
      title={compact ? `Switch to ${nextTheme} mode` : undefined}
      onClick={toggle}
    >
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
        <path d={icons[theme]} />
      </svg>
      {!compact && (theme === 'dark' ? 'Light mode' : 'Dark mode')}
    </button>
  );
}
