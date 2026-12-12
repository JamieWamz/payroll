# Account screens: UI audit

_30 November 2026. Scope: every screen a person meets around their account
(signing in, joining, two-step sign-in, password, team, notifications, My
Work) plus People and company Settings for context._

Screenshots are fictional data from `tests/e2e/ui-audit.spec.ts`
(`UI_AUDIT=1`, prefix `audit-`), at 360 px and 1280 px, in
`docs/screenshots/audit-<screen>-<width>.jpg`. CDN photos are blocked in
the captures so they are deterministic; the sign-in panel therefore shows
its no-photo fallback. Full-page captures at 360 px show the fixed bottom
tab bar part-way down the page; that is a capture artefact, not a bug.

## What cuts across every screen

1. **The accent reads as black.** The primary colour is Forest Ink
   `#0E2B25`, so every primary button, link and focus ring is near-black.
   The copper indicator stripe (`#C8692F`) is a second accent that competes
   with it. There is no colour that says "this is the action".
2. **Display type is quirky, not finance-grade.** Space Grotesk headings
   (single-storey "y", stylised "&") make "Statutory registrations & contact"
   and "Join your company." look playful. The owner wants Fraunces headings
   over Inter.
3. **Three different page layouts for the same job.** Sign-in is a split
   screen; reset password, invitations and two-step use a plain column
   (`join-shell`) with the logo stuck top-left, a card inside it and the
   form's own title repeating the page heading. None of them share
   spacing, widths or button styles.
4. **Card inside card.** Team and People wrap a table in a card, and on
   phones each row becomes another bordered card inside it: three nested
   boxes, 16 px of padding lost on each side at 360 px.
5. **Forms are inconsistent.** Sign-in has a full-width 48 px button and a
   Show password control; the invitation, reset and change-password forms
   have neither, with an auto-width button. Errors only appear after submit,
   in one banner, not beside the field. No form says which fields are
   optional or what a valid value looks like until it fails.
6. **The account area has no clear home.** On desktop the bottom of the
   sidebar is a permanently open panel: avatar, a truncated email that
   wraps ("ui-audit-…@example.c…"), an outlined Dark mode button, two
   centred text buttons and an outlined Sign out. Four controls, three
   styles. The notification bell floats alone under the company switcher
   with no label. On phones the same panel opens as an unlabelled sheet
   with the same mixed buttons.
7. **Account pages live under "My Work".** Password and sign-in and
   Notifications are tabs of the My Work area, so an Owner who opens
   Password and sign-in sees "My Work" highlighted in the navigation.
8. **Section tabs are cut off on phones** ("Grat…", "Password and s…")
   with no sign that they scroll.
9. **Dates are mixed.** "2 Dec 2026" in Team, "12/2/2026, 11:21:36 AM"
   (US order) on the employee profile.
10. **Arrows and symbols in labels** ("← Back to payslips", "View
    profile →", "Accept invitation & sign in") read as decoration and are
    announced literally by screen readers.

## Per screen

### Sign-in (`audit-sign-in-*`)

- Hierarchy: the logo is centred while the heading, text and fields are
  left-aligned, so the column has two axes.
- The "Dark mode" outlined button at top right is the second most
  prominent control on the page.
- "Forgot password?" sits on its own line with button padding, so it is
  indented 11 px from the field edge and looks detached.
- Desktop panel without a photo is a flat dark slab with three lines of
  copy pinned to the bottom and 500 px of nothing above them. The photo
  scrim is a gradient (the brief now rules out gradients).
- Mobile: good single column; the photo band hides when the CDN fails,
  which is correct.

### Create workspace (`audit-sign-up-*`)

- Six stacked fields with no grouping between "you" and "your company".
- The company code fills itself from the company name, but nothing says so.
- "Passwords do not match" only appears after submit, in a banner.

### Forgot password (`audit-forgot-password-*`)

- Fine structurally (same split layout); the success message replaces
  nothing, so the form stays live after "we've sent a link".

### Reset password (`audit-reset-password-*`)

- Different layout from sign-in; logo top-left, heading centred column.
- A card titled "New password" under the heading "Choose a new password."
- No Show password control; "Back to sign in" floats under the card.

### Workspace invitation and joining (`audit-workspace-invitation-*`, `audit-join-staff-*`, `audit-join-employee-*`)

- Tracked all-caps eyebrow ("YOUR TEAM IS EXPECTING YOU") above the
  heading; on phones it touches the logo (no space between them).
- The role shows in lower case ("as a **employee**": also wrong article).
- A blue info banner (off-palette) holds the key fact (which email this is
  for), then a card repeats "Your account".
- Submit button is auto-width; on sign-in it is full width.
- No Show password, no hint on the password field itself.

### Two-step setup and code entry (`audit-two-step-*`)

- The code input is 224 px while the button under it is full width:
  misaligned edges, and no gap between them.
- "Use a recovery code" and "Sign out" are equal-weight text buttons.
- The setup key block is the only grey surface on the page; the numbered
  steps are plain browser list numbers.
- Desktop: a narrow column in an empty page, logo far top-left.

### Team (`audit-team-*`)

- Desktop table is readable; the "Owners can't be suspended" cell sits
  lower than the rest of its row.
- Phones: label/value pairs with the value right-aligned, so long emails
  break mid-word ("ui-audit-" / "0d6c2071@…"); each invitation is a card
  inside a card; "Revoke invitation" outlined buttons repeat three times.
- Status badges are grey for "Pending", the same as nothing.

### People list and profile (`audit-people-*`, `audit-employee-profile-*`)

- Phone cards lead with a generic "Employee" label and push the person's
  name to the right edge.
- Pagination wraps: Previous and Next on separate lines.
- Profile: "← Employee directory" is centred while everything else is
  left-aligned; the active profile tab is a dark filled block, unlike the
  underlined section tabs above it (two tab styles on one page).

### Company settings (`audit-settings-*`)

- Recorded for context only; another workstream owns `Settings.tsx`.
  Shares the card and form issues above.

### Password and sign-in (`audit-security-*`)

- Two-step status is the word "On." at the start of a sentence: no badge.
- Desktop: the change-password form is a two-column grid, so "Confirm new
  password" sits under "Current password" and the hint sits beside it;
  reading order and visual order disagree.
- Signed-in sessions say only "This device" / "Another device" (the API
  returns no device or browser details; noted, not changed).

### Notifications (`audit-notifications-*`)

- Empty state is a card with an h2; acceptable, but it sits in the My Work
  area (see 7).

### My Work and payslip (`audit-my-work-*`, `audit-payslip-*`)

- A card whose only content is "Hello, Chipo Fixture" and an employee
  number spends the top of the phone screen on nothing actionable.
- Net pay is very large, green and in the display face; "View payslip" is
  a secondary button while it is the obvious next step.
- The newest month appears twice (summary card and first list row).
- Desktop payslip: lines run 920 px from label to amount, which is hard to
  follow across; a payslip should be a narrow statement.

### Account menu on a phone (`audit-account-menu-360`)

- Opens as a floating sheet with no heading or dividers; Dark mode and
  Sign out are outlined, Edit profile and Password and sign-in are
  centred text. Sign out has the same weight as Dark mode.

## Accessibility checks

- Headings: one h1 per page and a sensible order everywhere checked.
- Focus is visible (3 px accent outline), but the accent is near-black, so
  on the dark sign-in panel the ring would vanish.
- Targets are at least 44 px for buttons; the in-line "Show" control is
  40 px tall.
- Muted text contrast passes (`#3d5a52` on paper is about 7:1).
- Reduced motion is honoured (slideshow holds still; press scale is off).

## After: signed-out account screens (30 November 2026)

Captured with the same spec, prefix `after-`
(`UI_AUDIT=1 UI_AUDIT_PREFIX=after`). Only the screens redesigned in this
pass have after-screenshots; the signed-in screens are unchanged apart from
the new palette and type.

| Screen                     | Before                                    | After                                     |
| -------------------------- | ----------------------------------------- | ----------------------------------------- |
| Sign-in                    | `audit-sign-in-{360,1280}.jpg`            | `after-sign-in-{360,1280}.jpg`            |
| Create workspace           | `audit-sign-up-{360,1280}.jpg`            | `after-sign-up-{360,1280}.jpg`            |
| Forgot password            | `audit-forgot-password-{360,1280}.jpg`    | `after-forgot-password-{360,1280}.jpg`    |
| Choose a new password      | `audit-reset-password-{360,1280}.jpg`     | `after-reset-password-{360,1280}.jpg`     |
| Workspace invitation       | `audit-workspace-invitation-*.jpg`        | `after-workspace-invitation-*.jpg`        |
| Join (staff, employee)     | `audit-join-{staff,employee}-*.jpg`       | `after-join-{staff,employee}-*.jpg`       |
| Two-step setup, code entry | `audit-two-step-{start,setup,code}-*.jpg` | `after-two-step-{start,setup,code}-*.jpg` |

What changed (presentation only; labels, button names and API calls are
the same):

- **One layout for every signed-out moment** (`ui/AuthLayout.tsx`): logo and
  theme control in one row, one left-aligned 400 px form column, attribution
  at the foot; from 1024 px the dark green `#0F2A22` brand panel from the
  login concept ("Good payroll. Peace of mind.", the three-step path to pay
  day, PAYE / NAPSA / NHIMA / Payslips). Reset, invitations and two-step no
  longer use a different page shape or a card inside the page.
- **Type and colour**: Fraunces headings, Inter text, deep green `#0F5C46`
  primary buttons and links, ink on paper. The theme toggle is a quiet icon
  button instead of the second-loudest control.
- **Forms**: every field uses `TextField` / `PasswordField`, with the hint
  above the input and errors in words beside the field (on leaving it and
  on submit), focus moved to the first problem, values kept on error.
  Every password field has Show/Hide; confirmation fields say "Passwords do
  not match" as you type. Submit buttons are full width and 48 px tall.
- **Invitations** show the company, access role (properly capitalised) and
  email as a short ruled list instead of a blue banner.
- **Two-step**: numbered setup steps, the setup key and recovery codes in a
  legible monospaced box, the code input sized for six digits, "Use a
  recovery code" as a secondary link and "Sign out" under a rule.
- **Photos**: the sign-in slideshow is unchanged in behaviour; on wide
  screens it sits in a framed slot inside the panel instead of under a
  gradient scrim (gradients are no longer used).

Visual checks: `tests/e2e/account-visual.spec.ts` compares sign-in, create
workspace and choose a new password at 360 px and 1280 px against committed
snapshots.

## Signed-in screens (1 December 2026)

_Scope: every screen after sign-in, before the app redesign
(`feature/app-redesign`, notes in `docs/archive/workstreams/app-redesign.md`)._

Captured with `UI_AUDIT=1 UI_AUDIT_ONLY=app npx playwright test
tests/e2e/ui-audit.spec.ts` into `docs/screenshots/audit-app-<screen>-<width>.jpg`
at 360 px and 1280 px. The spec seeds a fictional school through the API:
five people with salaries, January and February 2026 finalized, March 2026
calculated and waiting for approval, a Payroll Manager who has joined, a
pending Accountant invitation and an employee login (Chipo Fixture). It then
removes everything. No screen scrolled sideways at 360 px.

### Across the signed-in app

1. **Six items in the phone tab bar.** An Owner who is also an employee gets
   My Work, Overview, People, Payroll, Reports and Settings at the bottom:
   labels shrink to 12 px and touch the edges ("My Work" and "Settings" are
   clipped at 360 px). The bar sits over content in full-page captures.
2. **The account area is four mixed controls** (see the account-screen
   audit, item 6): on desktop the bottom of the rail is a permanently open
   panel with a wrapped, truncated email, an outlined Dark mode button, two
   centred text links and an outlined Sign out. The bell sits alone under
   the company switcher with no label.
3. **Card around a table around cards.** Team, People, Payroll runs, run
   detail and Reports put a bordered table inside a bordered card; on phones
   each row becomes a third bordered box, with 16 px lost on each side.
4. **Phone rows lead with a generic label.** "Employee", "Person" and
   "Month" sit on the left and the person's name is pushed to the right edge,
   so the eye reads the label first and the name last.
5. **The primary action floats.** Team and People put their main button in a
   paragraph row under the tabs, not with the page heading; People has two
   buttons of different weights ("Import employees", "Add employee").
6. **Section tabs scroll off the side on phones** (Settings has six:
   "Industry checks" and "About ZamPayroll" are off-screen with no cue).
7. **Status badges in lower case or raw API words** ("active", "pending",
   "revoked") on Team and People, capitalised only by CSS.
8. **Dates are still mixed**: "3 Dec 2026" in tables, the browser's locale
   format for invitation expiry on the employee profile.
9. **Loading and errors are plain paragraphs** ("Loading company records…")
   with no retry; empty tables show a dashed box with centred grey text.
10. **Arrows as decoration** ("View profile →", "← Employee directory").

### Per screen

- **Overview** (`audit-app-overview-*`): the clearest screen already: one
  primary action named by consequence ("Review March 2026 payroll") and a
  real-checks list. The Recent payrolls table is a card with a grey header
  row; "Last payroll" floats in an otherwise empty right column.
- **People** (`audit-app-people-*`): search, status and sort in a card
  above a table in the same card; on phones each person is a bordered card
  with "Employee" first, initials avatar, then "View profile →" on its own
  line; pagination wraps Previous and Next onto two lines.
- **Employee profile** (`audit-app-employee-profile-*`): "← Employee
  directory" as a centred text button; "Invite to ZamPayroll" is a lone
  outlined button above the tabs; profile tabs are filled dark blocks unlike
  the underlined section tabs above; every tab is a stack of separate cards,
  each with its own Save button.
- **Payroll runs** (`audit-app-payroll-*`): intro paragraph and "Run
  payroll" button side by side, table in a card, the proration setting card
  below; the "Open" action is a small text button at the far right.
- **Run detail** (`audit-app-run-review-*`, `audit-app-run-finalized-*`):
  "Back to payroll runs" sits under the area tabs, so the page has an h1
  ("Payroll runs") and an h2 month title that is the real subject. On
  phones the five-step stepper squeezes labels into one-word lines, the
  totals grid runs under the tab bar, and every person is a bordered card
  whose first line is the word "Person". The finalized state shows three
  downloads and three "Next" buttons, all outlined, with no hierarchy.
- **Pay schedule** (`audit-app-pay-schedule-*`): fine structurally; the
  "Add April 2026" primary button sits mid-card under the description.
- **Reports** (`audit-app-reports-*`): the longest page in the app: three
  stacked cards with tables of filings and buttons per row. Redesign is
  deferred to the end (another workstream is adding reports).
- **Company settings** (`audit-app-settings-*`): two cards, each with its
  own Save button; two-column fields on desktop make "Payroll contact
  email" sit alone at the bottom left. "Statutory registrations & contact"
  uses an ampersand.
- **Statutory rules** (`audit-app-statutory-rules-*`): a long parameter
  form and the versions table in cards; dense but correct.
- **Team** (`audit-app-team-*`): members and invitations are good tables on
  desktop, but the role select is a full-size 48 px control inside a row,
  "Owners can't be suspended" sits lower than its row, and "Suspend access"
  is an outlined button repeated on every row (a destructive action at the
  same weight as everything else).
- **Password and sign-in** (`audit-app-security-*`): two-step status is a
  sentence that starts "On."; three cards stacked; sessions list says only
  "This device" / "Another device" (API limit, noted last night).
- **Notifications** (`audit-app-notifications-*`): a card with an empty
  state; it lives under My Work in the navigation, so an Owner who is not an
  employee has no area highlighted.
- **My Work and payslip** (`audit-app-my-work-*`, `audit-app-payslip-*`):
  as in the account audit: a greeting card that says nothing actionable,
  the newest month twice, a 920 px-wide payslip on desktop.
- **Account menu** (`audit-app-account-menu-360`): a floating sheet with no
  heading; not a dialog, so focus can leave it.

### After: signed-in app (1 December 2026, captured again 8 December)

Captured with `UI_AUDIT=1 UI_AUDIT_ONLY=app UI_AUDIT_PREFIX=after` into
`docs/screenshots/after-app-<screen>-<width>.jpg`; this capture fails if any
screen scrolls sideways at 360 px (none does). Reports, Pay schedule,
Overview and Statutory rules are included for completeness: Reports is not
yet redesigned (it is last in the order and waits for the reports
workstream), the other three pick up the shell, tokens and shared tables
and forms. What changed, screen by screen, is in
`docs/archive/workstreams/app-redesign.md`.

| Screen                 | Before                           | After                                  |
| ---------------------- | -------------------------------- | -------------------------------------- |
| Shell, account menu    | `audit-app-account-menu-360.jpg` | `after-app-account-menu-{360,1280}`    |
| Overview               | `audit-app-overview-*`           | `after-app-overview-*`                 |
| People                 | `audit-app-people-*`             | `after-app-people-*`                   |
| Employee profile       | `audit-app-employee-profile-*`   | `after-app-employee-profile-*`         |
| Payroll runs           | `audit-app-payroll-*`            | `after-app-payroll-*`                  |
| Run waiting for review | `audit-app-run-review-*`         | `after-app-run-review-*`               |
| Finalized run          | `audit-app-run-finalized-*`      | `after-app-run-finalized-*`            |
| Pay schedule           | `audit-app-pay-schedule-*`       | `after-app-pay-schedule-*`             |
| Company settings       | `audit-app-settings-*`           | `after-app-settings-*`                 |
| Statutory rules        | `audit-app-statutory-rules-*`    | `after-app-statutory-rules-*`          |
| Team                   | `audit-app-team-*`               | `after-app-team-*`                     |
| Password and sign-in   | `audit-app-security-*`           | `after-app-security-*`                 |
| Notifications          | `audit-app-notifications-*`      | `after-app-notifications-*`            |
| My Work, payslip       | `audit-app-{my-work,payslip}-*`  | `after-app-{my-work,payslip}-*`        |
| Reports                | `audit-app-reports-*`            | `after-app-reports-*` (not redesigned) |
