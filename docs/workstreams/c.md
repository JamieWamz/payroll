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

## Open questions

## Left undone
