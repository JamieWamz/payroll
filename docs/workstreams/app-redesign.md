# Workstream U: signed-in app redesign

Branch `feature/app-redesign`, 1 December 2026. Presentation only: no API
changes, no permission changes, same data. Continues
`docs/workstreams/c.md` (signed-out account screens).

## Decisions

- **Audit capture** extends the opt-in `tests/e2e/ui-audit.spec.ts` with a
  second test for the signed-in app (`UI_AUDIT_ONLY=app`). The "before"
  capture records screens that scroll sideways instead of failing; the
  "after" capture (`UI_AUDIT_PREFIX=after`) fails on them.

## Before and after

| Screen | Before | After |
| ------ | ------ | ----- |

## Spec label changes

None yet.

## Open questions

## Left undone
