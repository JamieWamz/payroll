# ZamPayroll UI redesign: design brief

_Status: approved 29 November 2026. Implementation starts after the section 0 prerequisites._

## Context

ZamPayroll has to stand out on clarity, Zambian correctness and painless migration from Excel. The current web UI works, but it doesn't yet feel simpler than established payroll products:

- **13 top-level pages.** The guidelines call for 5 areas.
- **Two stylesheets that overlap.** `styles.css` and `product.css` define 31 of the same selectors.
- **No design tokens.** There are 188 distinct hard-coded colours.
- **Mixed money formats.** Payroll screens show "ZMW 12,345.00"; the import wizard shows "K 12,500.00".
- **No net-pay explanation.** Breakdowns are a raw component table.
- **No brand config.** There is no About page, and decorative CDN photography sits on the login critical path.

This brief:

- sets one design system and one information architecture (IA)
- moves brand naming to a single config (product **ZamPayroll**, made by **Telos Technologies**)
- sequences the work screen by screen

**API contracts stay unchanged.** The UI only consumes existing endpoints.

Inputs used:

- `docs/product-design-guidelines.md`
- the README
- every file in `apps/web/src`
- `docs/archive/design/login-concept.html`, the HTML source of the Canva login concept

The Canva concept itself was not opened. The claude.ai Canva connector must be authorised in claude.ai connector settings before I can use it.

---

## 0. Prerequisites (before any redesign commit)

You approved fixing all four check-gate issues first. Each step is its own commit, pushed to `feature/production-readiness`, with `npm run check` green and the staged diff reviewed for secrets and personal data.

| #   | Step                                                                                                                                                                                                                                                                         | Who                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 0.1 | Dependency change for the import wizard (my install was blocked by the permission check): `npm install --workspace @zampayroll/api --save-exact zod@4.6.7 fastify@5.12.8 fflate@0.8.3 saxes@6.0.0 && npm uninstall --workspace @zampayroll/web xlsx`                         | **You run it** (or allow it) |
| 0.2 | Corrective migration `20261130000000_payroll_approval_transitions.sql`. It recreates `app.enforce_payroll_run_lifecycle` to allow `calculated → approved → finalized` (and `approved → draft` only through recalculation, as the route expects). Integration tests prove it. | Me                           |
| 0.3 | Update the stale tests to self-service sign-up: `workspace-invitations.integration.test.ts`, the register rate-limit ordering in `authentication-routes.integration.test.ts`, and the "Access is by invitation only" step in `tests/e2e/payroll.spec.ts`                     | Me                           |
| 0.4 | Run Prettier on `preparation.ts`, and add blank lines after the headings in `docs/business-context.md` (content otherwise unchanged)                                                                                                                                         | Me                           |
| 0.5 | Commit `CLAUDE.md` and `docs/business-context.md`, then the import wizard (ADR 0015), as separate commits                                                                                                                                                                    | Me                           |
| 0.6 | Commit this brief as `docs/archive/ui-redesign.md`                                                                                                                                                                                                                           | Me                           |

**Git routine for every commit:**

1. `npm run check` with `.env` exported, and it must be green.
2. Review `git diff --staged` for secrets, `.env` contents, real payroll data and personal information.
3. Commit with an imperative message explaining what and why.
4. `git push` to `feature/production-readiness`.

Never force-push or rewrite history, and never push to `main`. If a push fails, I stop and report the exact error.

---

## 1. Design principles

1. **One obvious primary action per screen.** Its label names the consequence: **Run December 2026 payroll**, **Calculate draft**, **Approve payroll**, **Finalize payroll**. Everything else is secondary or tertiary.
2. **Plain language.** "Tax paid so far this year", not "opening cumulative PAYE". Legal and statutory terms appear only where they matter (PAYE, NAPSA, NHIMA, TPIN), with a one-line explanation the first time.
3. **ZMW, one format everywhere.** One web formatter, `formatZmw`, displays `K 12,500.00`. That matches the API's import strings. Column headers say "(ZMW)", digits are tabular, and negative refunds are written "−K 120.00 (refund)".
4. **Calm and trustworthy.** Restrained colour, generous space around irreversible actions, no celebratory animation, and no marketing copy inside the app.
5. **Readiness comes from real checks only.**
   - Every item maps to an API fact: the `/setup` steps, the `/payroll-overview` counts, the run status, and calculation errors.
   - Show "3 of 5 ready" as a count of real checks. Never show an invented percentage.
   - Every blocker names what is affected and links to the fix.
6. **Explain every net pay.** Every employee, in every run and in their payroll history, has an **Explain this net pay** view built from the stored outcome (section 6.3).
7. **Errors and warnings are separated.** A blocking error stops the primary action. A warning asks for an acknowledged decision.
8. **Phone first.** Every flow is complete at 360 px. Tables become cards; nothing scrolls sideways except an explicitly labelled wide table on desktop.

---

## 2. Brand and configuration

A single `brand.config.json` sits at the repository root. Both Dockerfiles get one `COPY brand.config.json ./` line.

```json
{
  "productName": "ZamPayroll",
  "makerName": "Telos Technologies",
  "makerShortName": "Telos",
  "attribution": "ZamPayroll, by Telos Technologies",
  "logo": { "src": null, "alt": "ZamPayroll" },
  "accent": { "light": "#1d4e89", "dark": "#7fb0e8" },
  "documentAttribution": false
}
```

**Web.** `apps/web/src/brand.ts` imports the config, and every UI string that names the product or maker reads from it.

- At start-up, `main.tsx` sets `--accent` and `--accent-dark` on `:root` from the config, so the accent can be swapped without code changes.
- When `logo.src` is null, a typographic mark is used (the current "Z" tile, now tinted with the accent). Dropping an SVG into `apps/web/public/brand/` and setting `logo.src` swaps it.

**Attribution** ("ZamPayroll, by Telos Technologies") appears discreetly in three places:

1. under the sign-in form
2. in the app footer (end of the sidebar on desktop; end of page content, above the tab bar, on mobile)
3. on **Settings → About ZamPayroll**, which also lists the version, the Apache-2.0 licence and open-source notices

**Employer documents.** Payslips, registers and schedules stay free of Telos branding. Only when `documentAttribution` is `true` does the API add a small "Prepared with ZamPayroll, by Telos Technologies" footer line to PDFs (`modules/payroll/application/documents.ts`). The PDF `Author` metadata reads `productName`. No API contract changes.

**Wamz references are replaced everywhere** (your choice):

- `Brand.tsx`, `public/brand/wamz-technologies.svg` and the `Access.test.tsx` logo assertion
- README "Powered by" text and `docs/design/README.md`

`docs/archive/design/wamz-identity.md` stays only as a dated historical note.

---

## 3. Design tokens

All tokens are CSS custom properties in `apps/web/src/ui/tokens.css`, consumed by every component. Hard-coded colours are removed as each screen moves over.

### Colour

Light values are below; the dark theme maps the same semantic names. The palette is neutral with exactly one accent.

| Token               | Light                                                   | Use                                                                                      |
| ------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `--bg`              | `#f6f7f9`                                               | App background                                                                           |
| `--surface`         | `#ffffff`                                               | Cards, sheets                                                                            |
| `--surface-sunken`  | `#eef1f5`                                               | Wells, table headers, inputs on surface                                                  |
| `--border`          | `#d6dbe3`                                               | Dividers, control outlines (3:1 against surface for inputs: `--border-strong` `#8a93a3`) |
| `--text`            | `#161b24`                                               | Body text (17:1)                                                                         |
| `--text-muted`      | `#4f5868`                                               | Secondary text (7.4:1)                                                                   |
| `--accent`          | from brand config, default `#1d4e89`                    | Primary buttons, links, focus, selected navigation (8.3:1 with white)                    |
| `--accent-contrast` | `#ffffff`                                               | Text on accent                                                                           |
| `--accent-subtle`   | `color-mix(in srgb, var(--accent) 10%, var(--surface))` | Selected rows, active tab background                                                     |
| `--focus-ring`      | `var(--accent)`, 3 px outline + 2 px offset             | Every focusable element                                                                  |

**Status colours always appear with an icon and words.** Colour is never the only signal.

| Status         | Text / background     | Icon           | Example label             |
| -------------- | --------------------- | -------------- | ------------------------- |
| Success        | `#1b6e45` / `#e7f4ec` | check-circle   | "Ready", "Finalized"      |
| Warning        | `#7a4f00` / `#fff3d6` | alert-triangle | "Check this"              |
| Danger         | `#b42318` / `#fdecea` | alert-octagon  | "Needs fixing", "Blocked" |
| Info / neutral | `#1f4f86` / `#e8f0fa` | info           | "Draft", "In review"      |

Every pair is at least 4.5:1, verified with a small contrast unit test over the token table, for both themes.

### Typography

- **Font stack:** `system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif`. No web-font download.
- **Money and numbers:** `font-variant-numeric: tabular-nums`.
- **Scale, in rem with a 16 px base:**

| Size   | Use                |
| ------ | ------------------ |
| 0.8125 | Caption            |
| 0.875  | Small              |
| 1      | Body               |
| 1.125  | Lead               |
| 1.375  | h2                 |
| 1.75   | h1 (1.5 at 360 px) |

- **Weights:** 400 and 600 only.
- **Line height:** 1.5 for body, 1.25 for headings.
- **Inputs are at least 16 px**, so iOS doesn't zoom on focus.

### Space, radius, elevation, motion

- **Spacing:** 4 px base, with steps 4 · 8 · 12 · 16 · 24 · 32 · 48. Page gutters are 16 px at 360 px, 24 px at 768 px and 32 px at 1280 px.
- **Radius:** 6 px for controls, 10 px for cards and sheets, `999px` for pills.
- **Elevation:**
  - 0 is a flat card with a border (default)
  - 1 is `0 1px 2px rgb(16 24 40 / .06)`, for sticky bars
  - 2 is `0 8px 24px rgb(16 24 40 / .12)`, for menus and drawers
  - 3 is `0 16px 48px rgb(16 24 40 / .18)`, for modals
- **Motion:** 120 ms for press and hover, 200 ms for drawers and toasts, easing `cubic-bezier(.2,0,0,1)`. Under `prefers-reduced-motion: reduce`, all transitions and animations become instant and spinners become static text.
- **Breakpoints:** mobile-first base at 360 px, then 768 px (tablet) and 1280 px (desktop). Content is at most 1120 px wide.
- **Touch targets:** at least 44 × 44 px for all primary and navigation controls, and never under 24 × 24 px (WCAG 2.5.8).

---

## 4. Component inventory and consolidation

The design system lives in `apps/web/src/ui/` (components only) and `apps/web/src/ui/*.ts` (helpers). Each component has one CSS file, built only on tokens.

| Component                                                                                        | Replaces today                                         | Notes                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button` (primary · secondary · ghost · danger; `loading`; `size`)                               | `button`, `.secondary`, `.text-button`, `ActionButton` | Busy state keeps width and announces "Working…" politely                                                                                                                    |
| `Field`, `TextInput`, `Select`, `Textarea`, `Checkbox`, `RadioGroup`, `MoneyInput`, `MonthInput` | `EntryForm` internals, ad-hoc inputs                   | Label, hint and error are always wired with `aria-describedby`; error summary on submit                                                                                     |
| `Form`                                                                                           | `EntryForm`                                            | Same submit contract; errors focus the summary                                                                                                                              |
| `DataTable`                                                                                      | `DataTable`, wizard card lists                         | One column definition renders a table at 768 px and wider, and **cards below 768 px** (each column has `priority` and `label`); sortable headers optional; caption required |
| `Drawer`                                                                                         | inline breakdown panels, profile editors               | Native `<dialog>`: a side sheet from 768 px, a bottom sheet below; focus trap, Esc, focus returns to the trigger                                                            |
| `Modal` / `ConfirmDialog`                                                                        | `window.confirm`                                       | Used for undo, cancel run, finalize; names the consequence                                                                                                                  |
| `Toast` + `ToastRegion`                                                                          | scattered success notices                              | `aria-live="polite"`; errors also stay inline                                                                                                                               |
| `Banner` (info · success · warning · danger)                                                     | `.notice*`                                             | Icon + title + body + optional action                                                                                                                                       |
| `StatusBadge`                                                                                    | `.badge.*`                                             | Icon + text, never colour alone                                                                                                                                             |
| `EmptyState`                                                                                     | `.empty`                                               | Explains what goes here and offers the one next action                                                                                                                      |
| `LoadingState` / `Skeleton`                                                                      | `Loading`                                              | `role="status"`; skeletons reserve layout to avoid shift                                                                                                                    |
| `ErrorState`                                                                                     | inline error text                                      | Plain message plus a **Try again** button                                                                                                                                   |
| `PageHeader`                                                                                     | `.section-heading`, `.page-intro`                      | Title, one-line context and **at most one primary action**                                                                                                                  |
| `Stepper`                                                                                        | wizard `ol`, setup steps                               | Used for import, payroll run and setup                                                                                                                                      |
| `Checklist`                                                                                      | setup steps, attention list                            | Readiness: each item has a status, a reason and a fix link                                                                                                                  |
| `Tabs`                                                                                           | review tabs, Reports/Settings sub-pages                | Roving tabindex, arrow keys                                                                                                                                                 |
| `DescriptionList`, `Card`, `Section`                                                             | `.card` variants                                       |                                                                                                                                                                             |
| `Money`, `DateText`                                                                              | `currency()`, `date()`                                 | `formatZmw` and `Intl` with `en-ZM`, Africa/Lusaka                                                                                                                          |
| `AppShell`, `CompanySwitcher`, `AccountMenu`, `BottomNav`, `Footer`                              | `Workspace` sidebar                                    | Section 5                                                                                                                                                                   |
| `Icon`                                                                                           | `Icon.tsx`                                             | Extended set of inline SVG paths (no icon font)                                                                                                                             |

Once every screen has migrated, `styles.css` and `product.css` are deleted, in the last step.

---

## 5. Information architecture

Five areas, a company switcher and an account menu. Routes are hash-based as today, so there is no router dependency.

| Area         | Holds (today's pages)                                                                                                                             | Route                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Overview** | Dashboard, the readiness checklist (replaces the Setup page), what needs attention                                                                | `#overview`                                                         |
| **People**   | Employees, profile (job and pay, tax and statutory numbers, bank, tax paid so far, gratuity preview, payroll history), Import                     | `#people`, `#people/<id>`, `#people/import`                         |
| **Payroll**  | Runs, run flow, pay periods ("Pay schedule" tab)                                                                                                  | `#payroll`, `#payroll/<runId>`, `#payroll/schedule`                 |
| **Reports**  | Documents per finalized run, filings (ZRA returns), bank files and reconciliation, export templates                                               | `#reports`, `#reports/<runId>`, `#reports/filings`, `#reports/bank` |
| **Settings** | Company and registrations, statutory rules, team and access, gratuity policies, industry checks (Compliance), bank access guide, About ZamPayroll | `#settings/<section>`                                               |

- **Legacy hashes** (`#Payroll periods`, `#ZRA returns`, `#Setup`, …) redirect to their new routes, so old links and bookmarks keep working.
- **Permissions** keep filtering navigation exactly as `permissionByPage` does today.

**Shell layout:**

- **360–767 px:** a top bar holds the company switcher button (active company name, truncated, with a full name in its accessible label) and the account menu. A bottom tab bar holds the five areas with icon and label, each target 56 px tall. The page has one primary action, placed in the page header or in a sticky footer on flows.
- **768 px and wider:** the five areas sit in a left rail, with icon only at 768 px and icon plus label from 1280 px. The company switcher sits at the top of the rail.

**Company switcher (accounting firms):**

- It opens a `Drawer` listing companies with search once there are more than 5.
- It always shows the active company in the header.
- Switching resets company state, as today, because state is keyed by company id and the server authorises the change.
- It announces "Now working in {company}".

---

## 6. Key screens

### 6.1 Overview

- **PageHeader:** company name, then "Next pay date: 31 December 2026". The date comes from the next open period.
- **One primary action, chosen from real state, in this order:**
  1. Setup incomplete → **Finish setup (3 of 5 ready)**
  2. The latest run is calculated → **Review December 2026 payroll**
  3. The latest run is approved → **Finalize December 2026 payroll** (shown only with the finalize permission; otherwise "Waiting for a reviewer")
  4. An open period exists with no run → **Run December 2026 payroll**
  5. No future period → **Set up your pay schedule**
- **Readiness checklist (real checks):**
  - employer TPIN, NAPSA and NHIMA saved
  - employees with active salaries (`missingSalaries` = 0)
  - a pay period exists
  - verified statutory rules cover today
  - latest run state

  Each item has a status badge, a plain reason ("2 people have no salary from 1 December") and a **Fix** link.

- **Latest payroll card:** month, status, people paid, total net pay (`K …`) and pay date, with links to payslips and filings when finalized.
- **Needs attention:** at most 3 items, each linking to its fix. **Recent runs:** a `DataTable` that becomes cards on mobile.

### 6.2 Payroll run flow (`#payroll/<runId>`, with a `Stepper`)

1. **Choose month and people.**
   - The period defaults to the next open month.
   - Verified rules are auto-selected when exactly one version covers the period; otherwise the user picks, with version and dates shown.
   - All active employees are selected. Anyone excluded is listed with the reason (archived, no salary for the month, starts or leaves mid-month: "part months aren't supported yet").
   - Primary action: **Create draft**.
2. **Calculate.** Primary action: **Calculate draft**. Calculation errors from the API are listed per employee as blocking items, each with a link to fix it.
3. **Review.**
   - Totals strip: gross, PAYE, NAPSA, NHIMA, other, net, employer contributions.
   - A readiness panel separates blockers from warnings.
   - A per-employee `DataTable` (cards on mobile) gives each person an **Explain net pay** action.
   - When a previous finalized run exists, each person's change in net pay since last month is shown, computed client-side from the two existing run responses.
   - Primary action: **Approve payroll** (reviewer permission, with an acknowledgement checkbox).
4. **Finalize.**
   - States plainly that finalized payroll can't be changed: corrections will need a separate correction run, which is not yet available.
   - Shows the summary, the actor and the time.
   - `ConfirmDialog` → **Finalize payroll**.
5. **Done.** Payslips (PDF), payroll register, PAYE, NAPSA and NHIMA schedules, the bank payment file and filing next steps, each one tap away.

Cancelling a draft or calculated run lives in the run's "More" menu, uses `ConfirmDialog`, and requires a reason, as the API does today.

### 6.3 "Explain this net pay" (a `Drawer`, from run review and from People → payroll history)

The drawer is built only from the stored `Outcome`. No figures are invented, and nothing is recalculated in the browser.

```
Mwila Tembo · December 2026                         Net pay K 9,142.10
Earnings
  Basic salary                                          K 10,000.00
  Transport allowance                                      K 500.00
  Gross pay                                             K 10,500.00
Taxable income this month                               K 10,500.00
Deductions
  PAYE (income tax)                                      − K 1,034.40
  NAPSA (pension, employee share)                          − K 525.00
  NHIMA (health insurance, employee share)                 − K 100.00
  Other deductions (loan repayment)                        − K 198.50
Net pay                                                  K 9,142.10
Your company also pays (not deducted from pay)
  NAPSA employer share · NHIMA employer share
Calculated with rules {configurationVersion}. PAYE is worked out on the year's totals so far.
```

- Each line has a one-sentence "what is this" disclosure.
- A negative PAYE is shown as a refund.
- The amounts above are illustrative only. The drawer shows only the stored outcome lines and never states rates.

### 6.4 People

- **List:** search, status filter and **Add employee** (primary). **Import from Excel** is secondary. The list is a `DataTable`, which becomes cards on mobile.
- **Profile:** a header with name, number, job and status, followed by sections:
  - Job and pay (employment, salary history, allowances and deductions)
  - Tax and statutory numbers
  - Bank details
  - Tax paid so far this year
  - Gratuity preview
  - Payroll history (payslip download and **Explain net pay**)
- **Edits** open in a `Drawer` with `Form`. Version conflicts show "Someone else changed this. Reload to see their change."

### 6.5 Reports

- **Default view:** a list of finalized runs. Each opens "December 2026 documents": payslips, payroll register, PAYE, NAPSA and NHIMA working schedules, bank payment file (FNB and saved templates) and annual tax working papers. Each document has a one-line description and **Download**.
- **Tabs:** **Filings** (statutory filing register with status badges) and **Bank** (reconciliation, salary files, bank access guide link).
- **Honesty labels stay prominent:** "Not a certified ZRA upload file", "Review file, not connected to your bank".

### 6.6 Setup and import

- **First run:** after sign-up, Overview shows "Let's get you to your first pay day". This is the same readiness `Checklist` with friendlier copy and small inline SVG spot illustrations (each under 2 KB, accent-tinted, decorative with `aria-hidden`). _Changed 29 November 2026:_ Get set up also shows one decorative CDN photo (section 8).
- **The Excel import wizard** keeps its behaviour and API, and is rebuilt on `Stepper`, `DataTable`, `Drawer` (row fix), `ConfirmDialog` (undo) and `Toast`.

### 6.7 Settings

These sections are moved into Settings unchanged in behaviour, with only the restyle and grouping above:

- Company and registrations
- Statutory rules
- Team and access
- Gratuity policies
- Industry checks
- Export templates
- Bank access guide
- About ZamPayroll

---

## 6.8 Layout rules (12 December 2026)

Owner feedback: card and text placement felt random. These rules, shared by
leading payroll products (Gusto, Rippling, Xero Payroll), now hold on every
screen:

1. **Page anatomy.** Shell title and tabs, the page's one primary action in
   the header slot, one muted line saying what the page is for, then content.
   A page embedded in another (Setup's steps) never brings its own header
   action.
2. **Settings live in Settings.** A list page shows its list; company choices
   such as partial-month pay are in Settings, not under a table.
3. **Fields fit their content.** A single column of fields is at most 32rem
   wide in every form; two-column groups stop at 48rem; toolbar choices are
   9-20rem and search up to 32rem. Nothing stretches across the page.
4. **Choices above a list use the shared toolbar** (`.toolbar`, global), not
   a card around a lone control.
5. **Cards hold a self-contained unit with its own outcome** (a summary, a
   task, a table of documents). Forms on settings and secondary tasks are
   plain sections with a secondary button. No card inside a card, and no
   eyebrow label above a heading.
6. **Equal actions get equal size;** a page's secondary links sit in a grid.
7. **No empty columns.** A column shows only data every row has.
8. **Switching tools within a page uses the shared tabs** (`.tabs`, global):
   an outlined row of `aria-pressed` buttons, never a group of primary
   buttons. A status badge that qualifies a toolbar choice ("Live connection
   not active", "Manual submission") sits at the end of the toolbar
   (`.toolbar-note`), not on a line of its own.

## 7. Accessibility (WCAG 2.2 AA)

**Structure**

- One `h1` per page and a logical heading order.
- Landmarks for header, nav (labelled "Main"), main and footer.
- A skip link to main content.

**Keyboard**

- Everything is reachable and operable by keyboard in a logical order.
- Tabs use arrow keys. Drawers and modals trap focus, close with Esc and return focus to the trigger.
- No keyboard traps elsewhere.

**Focus**

- Focus is always visible, using a 3 px accent outline at 3:1 or better.
- With sticky headers and footers, focused elements are never hidden (2.4.11), which is handled with `scroll-padding`.
- On route change, focus moves to the new `h1` and the page title is announced.

**Screen readers**

- Every control has a label, and icons are `aria-hidden` with text alongside.
- Status changes use `role="status"` or a live region; blocking errors use `role="alert"`.
- Tables have captions and `scope`. Money is read naturally ("K 12,500.00").

**Forms**

- Visible labels and an error summary.
- Errors are described in text and linked to their fields.
- Entered values are never lost on error (3.3.7).
- Passwords can be pasted and support autofill (3.3.8).

**Zoom and reflow**

- Content reflows at 320 CSS px and at 400% zoom without two-dimensional scrolling (1.4.10).
- Text spacing overrides don't break layouts (1.4.12).

**Colour and motion**

- Contrast is at least 4.5:1 for text and 3:1 for UI components, in both themes.
- Reduced motion is honoured.
- Target size follows section 3.

**Verification**

- Unit tests check the dialog, tab and focus behaviour.
- The e2e suite runs a keyboard-only payroll run at 360 px and an automated check with `@axe-core/playwright`. That package is a dev-only dependency that never ships to users, justified as a regression guard.
- A manual pass with TalkBack (Android Chrome) and NVDA (Firefox) is done before release.

---

## 8. Performance (weak mobile data)

**Budgets**, enforced by a small `scripts/check-bundle-size.mjs` in the web build and therefore in `npm run check`:

| Asset                | Budget (gzip) | Today            |
| -------------------- | ------------- | ---------------- |
| Initial JS           | ≤ 90 KB       | 94 KB, one chunk |
| Each lazy area chunk | ≤ 40 KB       | n/a              |
| CSS                  | ≤ 20 KB       | n/a              |

**How the budgets are met**

- Each area is loaded with `React.lazy` and `Suspense`, and the import wizard and Banking are split out.
- System fonts only.
- Inline SVG icons.
- No component, icon, chart or date library; `Intl` handles dates and numbers.
- ~~**Remove the Unsplash photography.**~~ It costs about 100 KB or more per view on mobile data and depends on a third party. It's replaced by CSS and SVG brand surfaces. The Nginx CSP then drops `images.unsplash.com`, and `images.spec.ts` becomes a test that no third-party requests are made.
- **Changed 29 November 2026, at the product owner's request: CDN photography is back** on sign-in and sign-up (a slow crossfading slideshow), Get set up and About (one photo that settles once), and nowhere in payroll work. The slideshow has no pause control by the product owner's decision, a recorded WCAG 2.2.2 exception (see the design notes). It is kept off the critical path instead of removed: CDN-cropped responsive sources (about 20 to 40 KB on a phone), lazy and low priority, skipped under Save-Data, reserved frames with a fallback, no referrer or cookies, and the CSP allows only `images.unsplash.com` for images. Details and tests are in [docs/design/README.md](../design/README.md#cdn-photography).

**No new runtime dependencies are planned.** Any future runtime dependency over 10 KB gzipped needs a written justification in its commit and an updated budget.

**Perceived speed:** skeletons reserve layout, mutations update state optimistically only where the API is idempotent, and nothing blocks on images.

---

## 9. Implementation sequence

After approval, each step follows the same routine:

1. Implement.
2. Update tests where UI text changes.
3. Run `npm run check` (with DB) and the affected e2e specs.
4. Capture screenshots at **360, 768 and 1280 px** into `docs/screenshots/<step>-<screen>-<width>.jpg`. Screenshots use synthetic data only and JPEG quality 80, to keep this public repo small.
5. Review the staged diff for sensitive data.
6. Commit, then push.
7. Report back so you can review.

| Step | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                | Main files                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | **Design system and shell:**<br>• `brand.config.json`, `ui/tokens.css`, `ui/*` components<br>• `AppShell` with rail, bottom nav, company switcher and footer attribution<br>• route map and legacy redirects<br>• sign-in screen restyle with attribution and no photos<br>• About page<br>• Wamz → Telos replacement<br>• bundle budget script and the screenshot script<br>Existing screens render inside the new shell unchanged. | `ui/`, `Workspace.tsx` → `AppShell.tsx`, `AuthScreen.tsx`, `Brand.tsx`, `main.tsx`, `apps/*/Dockerfile`, `apps/web/docker/default.conf` |
| 2    | **Overview** with the primary-action logic and readiness checklist                                                                                                                                                                                                                                                                                                                                                                   | `Dashboard.tsx` → `Overview.tsx`, `readiness.ts` (pure, unit-tested)                                                                    |
| 3    | **Payroll run flow** and **Explain net pay**                                                                                                                                                                                                                                                                                                                                                                                         | `Payroll.tsx` → `payroll/` (list, run flow, `ExplainNetPay.tsx`), schedule tab from `Periods`                                           |
| 4    | **People** list and profile, with drawers                                                                                                                                                                                                                                                                                                                                                                                            | `Employees.tsx` → `people/`                                                                                                             |
| 5    | **Reports**, Filings and Bank tabs                                                                                                                                                                                                                                                                                                                                                                                                   | `Reports.tsx`, `Banking.tsx`, `exports.tsx`, `FnbBatch.tsx`                                                                             |
| 6    | **Setup and import:** first-run checklist and the wizard on the design system                                                                                                                                                                                                                                                                                                                                                        | `Setup.tsx` (retired into Overview), `EmployeeImportWizard.tsx`                                                                         |
| 7    | **Settings consolidation and cleanup:** delete `styles.css` and `product.css`, final accessibility and performance pass                                                                                                                                                                                                                                                                                                              | `Settings.tsx`, `Team.tsx`, remaining pages                                                                                             |

**Screenshot script.** `tests/e2e/screenshots.spec.ts` runs only when `SCREENSHOTS=1`, through `npm run screenshots`. It:

- creates a synthetic company by self-service sign-up
- imports the fake `messyPayrollWorkbook`
- adds synthetic test rules (the existing test helper pattern) and a period
- runs a draft calculation, approval and finalization (this needs step 0.2)
- captures each screen at the three widths
- cleans up afterwards

---

## 10. Verification

- **Each step:** `npm run check` green with the integration database, then `npx playwright test` for the affected specs, then the screenshots for review.
- **New unit tests:**
  - `readiness.ts` (every primary-action state)
  - `formatZmw` (including refunds and big numbers)
  - the token contrast table
  - `DataTable` card mode
  - `Drawer` and `Modal` focus management
  - `Tabs` keyboard behaviour
  - `ExplainNetPay` (lines are built only from the outcome)
- **New e2e tests:**
  - a keyboard-only payroll run at 360 px
  - an axe check on each area
  - no horizontal scroll at 360 px on every screen
  - a reduced-motion run
  - no third-party requests
- **Budget:** `npm run build` fails if a bundle budget is exceeded.

## 11. Out of scope and risks

- **Out of scope:** new backend features (corrections, partial months, payslip email and WhatsApp, an employee portal). The UI names these gaps plainly where they matter.
- **Risk: copy changes break tests.** UI text changes will touch roughly 155 test assertions; they're updated in the same commit as each screen.
- **Risk: Canva concept.** The concept could not be opened here (the connector needs authorising). The local HTML source was used as reference.
