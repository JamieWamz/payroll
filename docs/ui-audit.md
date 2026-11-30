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
