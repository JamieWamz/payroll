# Engineering roadmap

_Written 30 November 2026 by the engineering lead (Claude), at the start of an
unattended overnight session. The owner reviews it on return. Status of each
item is tracked in [overnight-log.md](overnight-log.md); decisions taken
without the owner are in [decisions-log.md](decisions-log.md)._

## 1. What exists today

ZamPayroll is a modular monolith: Fastify 5 API, React 19/Vite web app,
PostgreSQL 18 with forced RLS. Highlights:

| Area            | State                                                                                                                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monthly payroll | Draft → calculated → approved → finalized runs with immutable snapshots, cumulative PAYE, NAPSA month-to-date caps, NHIMA on included earnings, bigint minor units, half-up rounding (ADR 0006, 0011)      |
| Statutory rules | Company-scoped, effective-dated, evidence-backed, verified configurations; a "Use 2026 rates" reference only prefills a draft (ADR 0005, 0012)                                                             |
| Outputs         | PDF payslips and register, PAYE/NAPSA/NHIMA review schedules (CSV), FNB review file, operator export templates, annual tax working paper ("P9 preparation support", not an official form), filing register |
| Onboarding      | Self-service workspace creation by invitation, `.xlsx`/CSV import wizard with header detection, saved column mapping, cleaning report, atomic commit and undo, opening balances (ADR 0015)                 |
| Access          | Central RBAC (7 roles), route guard + RLS + CSRF, employee self-access RLS, TOTP MFA for Owner/Administrator, password reset, session list, typed audit including sensitive-field views (ADR 0016, 0017)   |
| Self-service    | Employee invitations (48 h, employee number), My Work with finalized payslips and PDF download, former-employee access until HR disables the login                                                         |
| Notifications   | In-app notifications and an email outbox drained in-process (SMTP or `.eml` files)                                                                                                                         |
| Operations      | Docker Compose (postgres → migrate → api → nginx), CI workflow, release workflow, Dependabot                                                                                                               |
| UI              | Design tokens and app shell (redesign steps 1–3 of 7 done: shell, Overview, payroll run flow). People, Reports, Setup, Settings and all account screens still on older styles                              |

## 2. Gaps against a world-class Zambian payroll product

Ranked by what blocks the first ten customers (see docs/business-context.md,
private) and by risk.

### Correctness

1. **Partial-month pay is rejected.** Mid-month starters, leavers and pay
   changes block a run. Top product gap; it rules out schools at term start,
   NGOs with contract staff and anyone with turnover.
2. **No corrections or reversals** of finalized payroll (needs a linked,
   separately authorized workflow; ZRA treatment of arrears is open question S6).
3. **Bonuses, overtime, off-cycle runs** are not modelled (S7).
4. **Calculation engine tests** are example-based; there are no property-based
   invariants (net = gross − deductions, caps never exceeded, rounding bounds)
   or golden files that pin results across refactors.
5. Weekly/fortnightly pay is unsupported (S1, S2).

### Reporting

6. No **employer-cost report** (gross + employer contributions per employee and
   in total) as a first-class document (S10 for scope).
7. No **universal payment schedule** (bank-neutral CSV/Excel of who to pay,
   how much, where) — today only FNB's review file and the payments CSV.
8. Annual tax certificate is a working paper only (S8); certified ZRA/NAPSA/
   NHIMA upload formats are unknown (S9).

### Onboarding

9. Import is strong but untested at scale (300 / 2,000 rows) and lacks shared
   fictional fixtures for edge cases (salary as "K12,500.00", text dates,
   duplicate numbers, zero/negative salary, missing TPIN, mid-month starters).
10. Statutory-rule verification is per company and manual (by design; a shared,
    operator-maintained reference with per-company attestation is a later ADR).

### UX

11. **Account screens** (sign-in, registration, invitation, reset, two-step,
    Password and sign-in, Team) predate the design system; the owner is not
    happy with them. People, Reports, Setup and Settings are also unmigrated;
    two legacy stylesheets (`styles.css`, `product.css`) remain.
12. Typography: the owner now wants Fraunces (headings) and Inter (body),
    self-hosted (the CSP and the external-requests test allow only the image
    CDN).

### Security

13. Field-level encryption of NRC/TPIN/bank details is not done (P4).
14. Owner recovery when both authenticator and recovery codes are lost (P7).
15. Retention periods for audit, notifications and outbox (P5); Data
    Protection Act 2021 registration and transfer position (P6).
16. Security headers on the API itself (Nginx sets the web CSP) and a
    documented header baseline.

### Reliability and operations

17. No backup/restore runbook or tested restore.
18. No performance baseline (payroll run, import, list pagination at 300 and
    2,000 employees).
19. CI should run the database integration suites and e2e, plus a dependency
    audit gate; logging should be reviewed for PII.

## 3. Work breakdown

Owners are the overnight agents; "Lead" is the engineering lead (integration,
review and this document). Each workstream runs on its own branch from
`integration/overnight` in its own git worktree and database, and is merged in
the order below after an independent review.

| #   | Workstream                                                                                                                                                                               | Branch                     | Owner                       | Depends on     | Priority       |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------------------------- | -------------- | -------------- |
| 0   | Employee payslips (approved plan)                                                                                                                                                        | `feat/employee-payslips`   | Lead                        | Phase 0        | Done, verified |
| B   | Payroll engine: partial-month proration, employer-cost report, universal payment schedule, property and golden tests                                                                     | `feat/payroll-proration`   | Agent B                     | 0              | 1              |
| C   | UI/UX: audit, fonts and tokens, component library, account screens redesign, visual checks                                                                                               | `feat/ui-account-redesign` | Agent C                     | 0              | 1              |
| D   | Platform and security: CI (DB suites, e2e, audit gate), API security headers, PII-safe logging review, health checks, backup/restore runbook, performance baseline, data-retention notes | `feat/platform-hardening`  | Agent D                     | 0              | 2              |
| A   | Import fixtures and scale: fictional 300-employee and edge-case workbooks, import at 300/2,000 rows, inline fixes and duplicate handling gaps                                            | `feat/import-fixtures`     | Agent A (when a slot frees) | 0              | 3              |
| —   | Corrections and reversals                                                                                                                                                                | later                      | —                           | S6 answer, ADR | Deferred       |
| —   | Certified statutory files, official P9                                                                                                                                                   | later                      | —                           | S8, S9 answers | Blocked        |
| —   | Field encryption (P4)                                                                                                                                                                    | later                      | —                           | ADR            | Next phase     |

Merge order onto `integration/overnight`: **B → D → A → C** (engine and
migrations first; the large UI change last so it rebases onto everything).
Migration prefixes are reserved per workstream so they never collide:
B `202612100000xx`, A `202612110000xx`, D `202612120000xx`, C `202612130000xx`.

### Acceptance criteria

**B. Payroll engine**

- Proration is a company payroll setting: `calendar-days` (default) or
  `working-days` (Monday–Friday, no public holidays until a verified holiday
  list exists), pinned into each run's snapshot.
- A run accepts employments that start or end inside the month and salary or
  component changes on a day boundary; each earning is split by its effective
  days, and the calculator receives explicit, auditable prorated amounts
  (bigint, half-up, the allocation recorded in the snapshot).
- Statutory treatment of partial months (NAPSA ceiling proration, PAYE on
  actual pay) uses only verified configuration; anything unverified is a
  configuration switch defaulting to the current monthly behaviour and is
  listed in open questions.
- Employer-cost report (PDF/CSV) and a universal payment schedule (CSV and
  `.xlsx`) from finalized runs only, audited like other downloads.
- Property-based tests (fast-check or a seeded generator) for calculator
  invariants and golden files for a fictional reference payroll; mutating the
  calculator must fail them.
- Existing full-month results are unchanged (golden test proves it).

**C. UI/UX**

- `docs/archive/ui-audit.md` with 360 px and 1280 px screenshots of every listed
  screen and a problem list per screen.
- Self-hosted Fraunces and Inter (latin subset, `font-display: swap`), the
  owner's palette (#0F5C46, #14201B, #F6F4EF, #0F2A22) as tokens with
  contrast verified by a unit test.
- A small component library (Button, Field, TextInput, PasswordInput, Form,
  Card/Section, PageHeader, Notice, EmptyState, LoadingState, ErrorState,
  DataList/table that collapses on phones) used by every redesigned screen.
- Account screens redesigned first (sign-in, registration, invitation,
  reset, two-step, Password and sign-in, Team), then People/profile, company
  settings and My Work as budget allows.
- One primary action per screen, inline validation, 44 px targets, visible
  focus, correct headings; before/after screenshots in `docs/screenshots/`;
  Playwright visual checks for key screens; all existing e2e specs green.

**D. Platform and security**

- CI runs format, lint, typecheck, unit, DB integration (Postgres service),
  build, e2e and `npm audit --audit-level=high`; documented in RUN.md.
- API sends a documented security-header baseline (tested); logs carry no
  PII (tested with a capture like the sensitive-access suite).
- `docs/runbook.md`: backup, restore (tested against a scratch database),
  key rotation, incident basics.
- `scripts/perf/` baseline with results recorded for 300 and 2,000 fictional
  employees: payroll calculation time, import time, list pagination.
- `docs/data-protection.md`: what personal data is held, where, who can see
  it, retention defaults proposed (not legal advice), open questions.

**A. Import fixtures and scale**

- Fixture generator committed (fictional names only), producing a 300- and
  2,000-row workbook plus an edge-case workbook.
- The wizard handles each edge case with a clear cleaning report or row error;
  tests prove each one.
- Import of 2,000 rows stays within the documented limits, or the limits are
  documented with a measured reason.

## 4. Rules every workstream follows

Money in bigint minor units; finalized payroll immutable; no statutory number
outside verified configuration; fictional data only; staged-diff review
before every commit; small commits pushed per step; heavy test runs serialized
through a shared lock because this machine has about 3 GB of free memory.
