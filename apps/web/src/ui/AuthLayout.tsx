import type { ReactNode } from 'react';

import { Attribution, Brand } from '../Brand';
import { ThemeToggle, type Theme } from '../ThemeToggle';
import { PhotoSlideshow } from './PhotoSlideshow';
import './auth.css';

/** Hyphenated words ("two-step", "sign-in") never break across lines. */
function keepHyphenatedWords(title: string): ReactNode[] {
  return title
    .split(/(\S+-\S+)/u)
    .filter((part) => part !== '')
    .map((part, index) =>
      part.includes('-') ? (
        <span key={index} className="auth-word">
          {part}
        </span>
      ) : (
        part
      ),
    );
}

/**
 * The frame for every signed-out moment: sign-in, sign-up, invitations,
 * password reset and two-step sign-in. One frosted card over the sign-in
 * photos, and nothing else (owner, 14 December 2026: minimal, no clutter;
 * keep the ZamPayroll and Telos marks and what every month covers).
 * Portrait screens download a small portrait crop, wide screens a
 * landscape one; the other stays hidden and is never fetched.
 */
export function AuthLayout({
  title,
  lead,
  children,
  theme,
  toggleTheme,
}: {
  title: string;
  lead?: ReactNode;
  children: ReactNode;
  theme?: Theme;
  toggleTheme?: () => void;
}) {
  return (
    <main className="auth">
      <div className="auth-backdrop">
        <PhotoSlideshow
          name="access"
          className="auth-photo auth-photo--tall"
          crop={{ ratio: 0.6, widths: [360, 540, 720] }}
          // Decorative and tinted: half the screen width is plenty, and
          // keeps a phone's download small.
          sizes="50vw"
        />
        <PhotoSlideshow
          name="access"
          className="auth-photo auth-photo--wide"
          crop={{ ratio: 1.6, widths: [800, 1200] }}
          // Tinted and half covered by the card: capped at 1200px so a
          // laptop on mobile data pays about as much as a phone.
          sizes="75vw"
        />
      </div>
      <div className="auth-card">
        <header className="auth-top">
          <Brand />
          {theme && toggleTheme && (
            <ThemeToggle theme={theme} toggle={toggleTheme} compact />
          )}
        </header>
        <h1>{keepHyphenatedWords(title)}</h1>
        {lead && <div className="auth-lead">{lead}</div>}
        {children}
        <footer className="auth-foot">
          <ul className="auth-covers" aria-label="Covered every month">
            <li>PAYE</li>
            <li>NAPSA</li>
            <li>NHIMA</li>
            <li>Payslips</li>
          </ul>
          <Attribution />
        </footer>
      </div>
    </main>
  );
}
