# Workstream U: signed-in app redesign

Branch `feature/app-redesign`, 1 December 2026. Presentation only: no API
changes, no permission changes, same data. Continues
`docs/workstreams/c.md` (signed-out account screens).

## Decisions

- **Audit capture** extends the opt-in `tests/e2e/ui-audit.spec.ts` with a
  second test for the signed-in app (`UI_AUDIT_ONLY=app`). The "before"
  capture records screens that scroll sideways instead of failing; the
  "after" capture (`UI_AUDIT_PREFIX=after`) fails on them. The fictional
  school it seeds lives in `tests/e2e/helpers/seed-school.ts`, shared with
  the new `app-visual.spec.ts`.
- **Phone navigation: bottom tabs, not a drawer.** The five areas are where
  people go many times a day; a bottom bar keeps them one tap away, shows
  where you are without opening anything, and sits under the thumb. A
  drawer hides all of that behind a menu button. The bar holds at most five
  targets: when a person can reach six areas (an Owner who is also an
  employee), it shows four and "More", which opens a sheet with the rest.
  Company areas come first and My Work last for such people.
- **One DOM for both layouts.** The rail (`.app-rail`) is `display:
contents` on small screens, so its header, navigation and foot become the
  top bar, the bottom bar and the two top-right buttons; from 1024px it is a
  sticky left column. No control is rendered twice, so tests and assistive
  technology see one "Main navigation", one notifications button and one
  "Account and settings" button at every width.
- **One account sheet at every width.** The account menu is a `Drawer`
  (native `<dialog>`): focus moves in and is trapped, Escape and the
  backdrop close it, focus returns to the trigger. On wide screens it opens
  from the left, next to its trigger at the foot of the rail. It holds the
  person's name and email, Edit profile (inline form), Password and
  sign-in, Notifications (with the unread count), the theme switch, About,
  then Sign out under a rule. The "More" sheet uses the same component.
- **The page's primary action sits beside the page title.** Screens render
  `<PageActions>` (ui/Layout.tsx), which portals into the shell's page
  header; outside the shell (unit tests) it renders in place.
- **Section tabs wrap on phones** as pill buttons instead of scrolling off
  the edge; from 768px they are the underlined row.
- **Legacy helpers redrawn, not rewritten.** `EntryForm`, `DataTable`,
  `Loading` and `ActionButton` in `components.tsx` keep their props but now
  render `Section`, `Field` markup, `Button`, `DataList`, `LoadingState` and
  `ErrorState`. Every screen that still uses them (Gratuity, Industry
  checks, Pay schedule, Reports) gets the same tables, forms and states.
  `DataTable` right-aligns any column whose cells are all amounts in the
  `K 1,234.00` format, or the columns named in `numeric`. `EntryForm` gained
  `variant` (card or plain), `submitVariant` (so a screen keeps one
  primary) and `columns` (short fields side by side from 768px).
- **Status words are capitalised in the markup** ("Active", "Pending",
  "Revoked", "Draft", "Verified") instead of by CSS, so what is announced
  matches what is shown.
- **MyWork.test.tsx waits on the real fetches, not on time.** The cause of
  its failures under load was Testing Library's 1-second default for
  `findBy*`: My Work fetches `/me`, renders, then fetches `/me/payslips`, and
  on a busy machine that chain took just over a second. The test server now
  records every response, and `settle()` waits until each one has been
  answered and rendered (looping, because a render can start the next
  request); assertions after it are plain `getBy*` queries. The global
  `asyncUtilTimeout` change in `src/test/setup.ts` belongs to the
  dependency-upgrades branch (lead's instruction), so it is not made here.
- **`ProrationSetting.tsx` is left to the payroll-reports workstream**,
  which adds the "rules under review" note there tonight; it picks up the
  new form style through `EntryForm` without edits here.

## Before and after

| Screen | Before | After |
| ------ | ------ | ----- |

## Spec label changes

None yet.

## Open questions

## Left undone
