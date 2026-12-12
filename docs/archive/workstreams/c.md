# Workstream C: account screens redesign

Branch `feat/ui-account-redesign`. Presentation-only change to the web app;
no API changes.

## Decisions

- **Audit spec is opt-in** (`UI_AUDIT=1`, `tests/e2e/ui-audit.spec.ts`) so it
  never slows the normal e2e run. `UI_AUDIT_PREFIX=after` reuses it for the
  after-screenshots. CDN photos are blocked in captures for determinism.
- The spec issues a workspace invitation directly with
  `issueWorkspaceInvitation` over the migration connection (the operator
  path), and deletes it afterwards, because no HTTP route creates one.

- **Fonts**: Fraunces (headings) and Inter (text) are self-hosted from
  exact-pinned `@fontsource-variable/*` packages. `ui/fonts.css` declares
  only the latin subset and the weight axis (Inter ~48 KB, Fraunces ~37 KB
  woff2), `font-display: swap`, system fallbacks kept. Space Grotesk removed.
  CSP already had `font-src 'self'`, so no CSP change was needed.
- **Accent**: `brand.config.json` (outside the brief's file list; one-line
  change) now sets the accent to the owner's `#0F5C46` (dark mode
  `#7FD1AE`), because the web app reads its accent from there. The API does
  not read the accent. Logos and email templates keep their existing colours.
- **Contrast** is unit-tested from the token file itself
  (`ui/tokens.test.ts`); vitest now processes `ui/tokens.css` as text for that.
- **Component library** in `apps/web/src/ui/`: Button, TextField /
  PasswordField / Field (labels, hints and errors wired with
  aria-describedby; browser validity messages replaced by plain words, shown
  on blur and on submit), Form (locked while busy, error focused, values
  kept), PageHeader, Section, Notice, StatusBadge, EmptyState, LoadingState,
  ErrorState, DataList (one column definition: table from 768px, stacked
  label/value rows below).

- **Signed-out screens** share `ui/AuthLayout.tsx`. Button names that specs
  rely on were kept, including "Accept invitation & sign in" and "& set up
  payroll" (the audit flags the ampersand; renaming touches payroll.spec.ts,
  which another workstream also edits). The photo hooks `.access-band` and
  `.access-story-photo` are kept as extra classes so external-requests.spec
  keeps working; its panel heading assertion now reads "Good payroll. Peace
  of mind." (the login concept's headline).
- **Scope cut by the lead** (30 November): stop after the foundation and the
  signed-out account screens.

- **Review fixes** (30 November): the confirmation password field has no
  toggle of its own and follows the main field; the toggle uses a changing
  Show/Hide label without aria-pressed. The brand panel is as tall as its
  content (no empty block without a photo; the photo frame is a fixed
  1.6 landscape crop). Inline links line up with the fields. The contrast
  test now resolves `color-mix()` tokens and checks the hover, subtle and
  sunken accent pairs in both themes.

## Open questions

- P-new: the "Where you're signed in" list can only say "This device" /
  "Another device"; the sessions API returns no device or browser hint.
- P-new: rename "Accept invitation & …" buttons to "and" (needs a
  coordinated spec change).

## Left undone

Audited (see docs/archive/ui-audit.md) but not redesigned, by the lead's scope cut:

- Shell and account menu (Workspace.tsx): one account menu at all widths,
  Notifications and Password and sign-in moved out of the My Work area. A
  draft patch and CSS exist only in this agent's scratchpad, not committed.
- Password and sign-in (AccountSecurity.tsx), Team (Team.tsx),
  Notifications, My Work / payslips (MyWork.tsx, MyPayslips.tsx,
  PayslipView.tsx), People (Employees.tsx). They pick up the new palette and
  type but keep their old layout.
- Follow-up (review item 7, deferred by the lead): the legacy `access-*` /
  `join-*` rules in styles.css and product.css are no longer used by the
  redesigned screens and can be deleted (about 2 KB of CSS).
- The two-step "Turn on" and the employee join e2e paths were checked; no
  visual snapshot exists for join or two-step, because their pages carry
  per-run emails and tokens.
