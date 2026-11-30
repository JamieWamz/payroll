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

## Open questions

## Left undone
