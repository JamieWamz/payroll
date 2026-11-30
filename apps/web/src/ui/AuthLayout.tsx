import type { ReactNode } from 'react';

import { Attribution, Brand } from '../Brand';
import { brand } from '../brand';
import { ThemeToggle, type Theme } from '../ThemeToggle';
import { PhotoSlideshow } from './PhotoSlideshow';
import './auth.css';

/**
 * The frame for every signed-out moment: sign-in, sign-up, invitations,
 * password reset and two-step sign-in. One form column on the left (all a
 * phone shows); from 1024px, the dark green brand panel on the right with
 * a clear path to pay day. Photos appear on sign-in and sign-up only.
 */
export function AuthLayout({
  title,
  lead,
  children,
  photos = false,
  theme,
  toggleTheme,
}: {
  title: string;
  lead?: ReactNode;
  children: ReactNode;
  /** The sign-in photo slideshow (owner decision; see docs/design). */
  photos?: boolean;
  theme?: Theme;
  toggleTheme?: () => void;
}) {
  return (
    <main className="auth">
      <div className="auth-column">
        <header className="auth-top">
          <Brand />
          {theme && toggleTheme && (
            <ThemeToggle theme={theme} toggle={toggleTheme} compact />
          )}
        </header>
        <div className="auth-body">
          {photos && (
            <PhotoSlideshow
              name="access"
              className="auth-band access-band"
              crop={{ ratio: 2.4, widths: [480, 720, 1080] }}
              sizes="(min-width: 432px) 400px, calc(100vw - 32px)"
            />
          )}
          <h1>{title}</h1>
          {lead && <div className="auth-lead">{lead}</div>}
          {children}
        </div>
        <footer className="auth-foot">
          <Attribution />
        </footer>
      </div>
      <aside className="auth-panel" aria-label={`About ${brand.productName}`}>
        <div className="auth-panel-intro">
          <p className="auth-panel-kicker">Made for working life in Zambia</p>
          <h2>Good payroll. Peace of mind.</h2>
          <p>
            From your first employee to your next pay day. Keep every record,
            review and payslip in one place.
          </p>
        </div>
        {photos && (
          <PhotoSlideshow
            name="access"
            className="auth-panel-photo access-story-photo"
            crop={{ ratio: 1.6, widths: [600, 900, 1200] }}
            sizes="40vw"
          />
        )}
        <section className="auth-path" aria-labelledby="auth-path-title">
          <h3 id="auth-path-title">A clear path to pay day</h3>
          <ol>
            <li>
              <span>Bring your people together</span>
              <span className="auth-path-area">People</span>
            </li>
            <li>
              <span>Review the details</span>
              <span className="auth-path-area">Payroll</span>
            </li>
            <li>
              <span>Keep a clear record</span>
              <span className="auth-path-area">Reports</span>
            </li>
          </ol>
        </section>
        <ul className="auth-panel-foot" aria-label="Covered every month">
          <li>PAYE</li>
          <li>NAPSA</li>
          <li>NHIMA</li>
          <li>Payslips</li>
        </ul>
      </aside>
    </main>
  );
}
