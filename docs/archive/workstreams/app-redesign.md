# Workstream U: signed-in app redesign

Branch `feature/app-redesign`, 1 December 2026. Presentation only: no API
changes, no permission changes, same data. Continues
`docs/archive/workstreams/c.md` (signed-out account screens).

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
  backdrop close it and focus returns to the trigger; choosing a page in
  the sheet leaves focus on that page's heading (review fix, 8 December:
  the sheet's close event used to pull focus back to the trigger after
  navigation had moved it). On wide screens it opens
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
- **App.test.tsx loads the lazy screens once up front** (`beforeAll`), so a
  test's first `findBy*` no longer includes compiling the screen's module.
- **The per-employee run table is sorted by name**, so people are easy to
  find and the order is the same each time (the API order is by id, which
  is random).
- **Merged `feature/workforce-platform-next`** (8 December): the reports
  workstream (payment buttons need `payments.export`, the proration "under
  review" note, employer-cost report) and the dependency upgrade (vite
  8.4.0, the 5-second Testing Library timeout in `src/test/setup.ts`). No
  conflicts; the redesign keeps both: the Payment instructions button stays
  behind `payments.export` in the restyled run view, and the proration note
  shows inside the payroll page's settings region.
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

- **Account pages have their own area.** Password and sign-in and
  Notifications are no longer tabs of My Work: they form an "Account" area
  that is not in the main navigation, reached from the account sheet and the
  notifications button, with its own two section tabs. My Work is now one
  page with no tabs.

## Before and after

Screenshots: `docs/screenshots/audit-app-*` (before) and
`docs/screenshots/after-app-*` (after), listed in `docs/archive/ui-audit.md`. The
after set was captured again on 8 December from the merged branch (it
shows, for example, the employer-cost and payment-schedule rows on
Reports).

- **Shell** (`Workspace.tsx`, `ui/shell.css`): left rail from 1024px with
  logo, company, areas, then Notifications and the account button at its
  foot; on phones a top bar (logo mark, company, bell, account) and a
  bottom bar of at most five tabs with "More". Skip link, focus moves to the
  page heading after navigation, both sheets trap focus and close on
  Escape. The page title and the screen's one primary action share a row.
- **Team**: Invite team member in the header; the invitation form opens in
  a sheet with role descriptions; Members and Invitations are plain ruled
  tables (person and email together, compact role select, status badges in
  words, Suspend and Revoke as quiet text actions); on phones each person is
  a block with the name first.
- **Password and sign-in**: two-step status as an On/Off badge beside the
  heading; the change-password form is one column with Show/Hide shared by
  the new and confirmation fields and "Passwords do not match" as you type;
  sessions list marks "You are here".
- **Notifications**: ruled list with an unread dot, Mark all as read in the
  header, an empty state when there is nothing.
- **Company settings and Statutory rules**: plain sections; one primary
  save (registrations), business name saved with a secondary button;
  "Add statutory rules" in the header; rule statuses as badges.
- **People**: Import (secondary) and Add employee (primary) in the header;
  search, status and sort as a plain toolbar; the name is the row's link,
  with the job title under it; pagination on one line. Profile: "All
  people" back link, avatar, name, number and job, status badge; the
  employee-login panel as a ruled strip (No login / Invited / Can sign in /
  Login disabled); underlined tabs that wrap on phones; forms as plain
  sections with short fields side by side. Tax and bank details stay behind
  the existing tab, which records the view in the activity log; the notice
  says so.
- **Payroll**: Run payroll in the header; month as the row link; the
  stepper says "Step 3 of 5: Review and approve" on phones; totals with net
  pay first in ink (not green); per-employee amounts right-aligned in
  tabular figures and never split; on phones each person shows name, net
  pay, change and Explain. One primary action per state (Calculate draft,
  Approve payroll, Finalize payroll, then Download payslips).
- **My Work**: greeting line instead of a card, one statement panel for the
  latest pay with View payslip as the primary action, ruled payslip list,
  the payslip as a narrow statement (40rem) with a back link.
- **Pay schedule, Gratuity, Industry checks, Overview**: shell, tokens,
  shared tables, notices and forms; "Add <month>" moves to the header.

## Spec label changes

- `payroll.spec.ts`: statutory rule rows now read "Draft" and "Verified",
  the revoked invitation cell "Revoked" (capitalised in the markup); the
  profile back button is "All people" (was "← Employee directory").
- `employee-payslip.spec.ts` and `MyWork.test.tsx`: "Back to payslips" (was
  "← Back to payslips").
- `App.test.tsx`: sign-out now opens the account sheet first ("Account and
  settings", then "Sign out"), as the e2e specs already did on phones.
- `ui-audit.spec.ts`: the finalized run is found by its "Payroll finalized"
  notice title.

## Legacy CSS

`styles.css` and `product.css` went from 54.7 KB to 27.8 KB (source, before
gzip). Removed: every rule for classes no screen uses any more (the old
sidebar, dashboard, `access-*` and `join-*` sign-in rules flagged in last
night's review, account panel, page intros, tabs, toolbar, pagination,
profile heading, a 580 px table minimum that made People scroll sideways
on phones, the old company switcher, avatar, skip link and row hover).
What remains is used by screens not yet redesigned: the import wizard
(`wizard-*`, `row-card`, `column-card`, `sheet-rows`, `choice-list` and
friends), Get set up (`setup-*`), Reports and Banking (`bank-*`,
`resource-row`, `table-wrap`, `card`), the statutory rules editor
(`mapping-row`, `treatment-row`, `rule-parameters`) and element defaults
those screens rely on. They can go once those screens move over.

Three classes still in use lost their rules with the pruning and got small
token-based ones in `ui/components.css` (review fix): `page-intro` and
`page-description` (Reports and Banking) and `invitation-result` (People
and Team; also a test hook in `employee-payslip.spec.ts`).

## Open questions

Consolidated in `docs/open-questions.md`: the one-item bar is P33, the
sign-in device list is P20, the typed-in rate summary is P34, and the
navigation shown while permissions load (from the review) is P35.

- P-new: an employee who can only reach My Work still gets a one-item
  bottom bar on phones. The specs (and App.test) expect a "Main navigation"
  with one "My Work" button; hiding the bar would need those changed.
  Worth deciding whether a single-area person needs the bar at all.
- P-new (carried from workstream C): the "Where you're signed in" list can
  only say "This device" / "Another device".
- P-new: the statutory rules screen shows a fixed 2026 rate summary table
  (bands, rates, caps) in `Settings.tsx`; it is display text, not used in
  calculation, but it should be built from the reference data rather than
  typed in. Not changed here.

## Left undone

- **Reports** (`Reports.tsx`, `Banking.tsx`, `FnbBatch.tsx`, `exports.tsx`):
  not started, by the lead's instruction (cutoff reached before the
  go-ahead). It already picks up the shell, tokens and the shared
  `DataTable`, `EntryForm` and `Loading` look; its own cards, bank tabs and
  resource rows are unchanged.
- **Import wizard**: only its frame, heading, steps and error notice moved
  to tokens; its row and column cards are the earlier design.
- **Get set up** keeps its own layout inside the new shell.
- Visual snapshots of the Team table vary by a few pixels between runs
  because column widths follow the (masked) per-run email lengths; they
  stay within the 1 % tolerance.
- Legacy sheets: see "Legacy CSS" above for what remains and why.
