# Overnight log

## Run 3 (9 December 2026): outstanding work execution

The owner's brief: fix P36, P31 and P30, then payroll operations, self-service
and HR, communications, security, statutory and banking, and production
readiness, in that order; never publish to production without authorization.

### Resume record (keep current)

Work is on `feature/leave-and-documents` (worktree
`/home/jamie/payroll-worktrees/f`, DB `zampayroll_ws_f`), which contains all of
`feature/payroll-fixes` and is cut from `feature/workforce-platform-next`.
End-to-end runs use the detached checkout `/home/jamie/payroll-worktrees/e2e`
(DB `zampayroll_ws_ee`) so edits never reload the server mid-test. Pre-commit
gate: `tools/gate.sh <worktree> <api test files>` (stops at the first failure).

Done, tested and pushed (newest last):

1. P36 import undo refuses employees with their own records (8b00b46).
2. P31 409 "Payroll is busy" after a 4 s lock wait (6dd021f).
3. P30 run view pages people on the server (f121df5).
4. Previous-payroll comparison, ADR 0023 (0406539, f85d345).
5. Bonuses, overtime, one-off deductions, additional runs, ADR 0024 (2898cf4).
6. Reversal of unfiled finalized payroll, ADR 0025 (154fd07).
7. Run screen keeps the next step first (90c45c4).
8. Leave API and screens, ADR 0026 (cddbe75, b2bee3c).
9. Employee documents, ADR 0027 (200dd3c).
10. Payslip notices after finalization, ADR 0028 (54c48a7).
11. NRC, TPIN and bank numbers sealed at rest, ADR 0029 (d398640).
12. Operator two-step recovery, ADR 0030 (4fbad18).
13. Retention and data-subject export, ADR 0031 (d0c63ea).
14. Temporary access for implementation partners, ADR 0032 (f378cc1).
15. Statutory research recorded, deployment runbook, external dependency
    register (f8a0162).

The hashes above predate the owner's author rewrite of 12 December 2026 (same
trees, new hashes; the commits carry the owner's chosen author name). After it:

16. Review fixes: reversal needs `payroll.reverse` and a second person,
    reversed runs drop out of self-service, expired temporary access is
    refused everywhere (94120bd); leave e2e and sealed-value e2e (c9acd66);
    section headings and visual baselines (396c2ca, 76c9a42).
17. Merged into `feature/workforce-platform-next` (6d7c604) after a full
    suite: API 690, web 165, e2e 17 passed.
18. Dark mode follows light: same warm hue and layering, accent lifted for
    dark, every pair AA (b154542).
19. Layout rules (ui-redesign.md §6.8) applied: partial-month pay moved to
    Settings, shared toolbar and tabs, plain sections for secondary forms,
    no eyebrows or empty columns (875c1f3, 0b45b04, f388daa).
20. Bug found by the end-to-end run: parallel requests from one person
    queued on their session row and failed with a 500 after the statement
    timeout. Session refresh now skips a held row (ADR 0007 amendment). E2E
    registrations wait out the sign-up rate limit instead of failing
    (9e537cf, 5e27006).
21. Passwords: 8 complex characters in any script, or a passphrase of 15 or
    more, with a predictable-password check (5ce1f35, ADR 0007 amendment).
22. Security hardening: client addresses can no longer be spoofed through
    `X-Forwarded-For`, Nginx body limit 6 MB (980491f); the PDF active-content
    filter decodes name escapes and scans compressed streams (29f0d36).
23. Two-step sign-in required for every role that sees pay or bank data: HR
    Manager, Payroll Manager and Accountant join Owner and Administrator
    (7182923).
24. Repository put in order for deployment: dated notes moved to
    `docs/archive/`, a `docs/README.md` index, stale screenshots removed and
    ignored, deployment notes on client addresses and two-step (4f2062e).
25. Employee portal: five pages of their own (home, pay, leave, docs,
    details), tax-year totals from the API and a Things to do list (c2e7f1f);
    then the job on Details, a tax-year PDF and notification links (a1b0ff5).
26. Subscription billing, ADR 0033: operator-issued invoices, a receipt per
    payment, emails to the Owner, Company → Billing with PDFs (a1b0ff5). No
    payment provider and no VAT until P41 to P43 are answered.

Machine notes (12 December 2026): the old worktrees `p`, `r`, `s`, `u`, `v`
and `w` were removed after checking their trees matched origin. Docker and
the repositories live on `/home`, so the nearly full root disk does not slow
Postgres; CPU and memory pressure do, and several heavy integration tests
then need more than their 10 s timeout (they pass with
`--testTimeout=60000`). After an unclean stop Postgres spends several
minutes fsyncing; wait for it to report healthy before running tests.

Next: fast-forward `feature/workforce-platform-next` to this branch after a
full suite. Pull requests and branch protection wait for the `gh` CLI or the
owner.

Blocked outside the codebase: docs/external-dependencies.md.

## Run 2 (1 December 2026): owner decisions, reports, app redesign, Phase 2

### Run 2 final summary (8 December 2026, updated 22:30)

Everything is on `feature/workforce-platform-next`, stacked on
`feature/workforce-platform` (`1491c46`). Propose it as a pull request into
`development` after `feature/workforce-platform`'s own pull request is
merged. Nothing went to `development`, `staging` or `main`, and no branch
was deleted. Each workstream was reviewed by the independent reviewer
before it was merged with `--no-ff`.

**What shipped**

- **Task 1, employee payslips:** verified complete against the approved
  plan (routes, My Work, employee number on accept, leaver access, rate
  limits). Run 1's summary was corrected: that work was verified by the
  lead, not independently reviewed.
- **Dependencies** (`3b662e5`): vite 8.4.0 and concurrently 10.0.7, both
  minor or patch. No major upgrade was needed. Web tests now allow 5 s for
  async queries and 15 s per test, which removed the load flakes.
- **Reports** (`51d93ce`, ADR 0019):
  - an employer-cost report (CSV and PDF);
  - a bank-neutral payment schedule (CSV and `.xlsx`: employee, bank,
    branch, account, amount, reference). No bank format was guessed.
  - Only Owner, Administrator and Payroll Manager (`payments.export`)
    export it. Accountants' downloads keep TPIN, NAPSA and NHIMA numbers
    but blank the bank fields (P12).
  - The "proration rules under review" note is shown (S13/S14).
  - **Privacy fix:** the payroll run view and the payroll overview returned
    each employee's NRC, TPIN and bank details to anyone with
    `payroll.view`. They now return name, number and position only.
- **5,000-employee runs** (`f15a783`, ADR 0021):
  - reads and writes are batched in chunks of 500, and the component
    triggers are now statement-level checks (migration `20261223000000`);
  - the limit is the constant `maximumEmployeesPerPayrollRun`;
  - Nginx allows 120 s, and the run form loads every active employee
    through a new candidates route.
  - **Measured:** calculating 5,000 employees takes 22.5 s, against 40.4 s
    for 2,000 before. Approve and finalize take 6.3 s each.
  - **Bug fixed:** the payroll overview returned a 500 for any newly
    imported company of a few hundred employees.
  - **Tests:** an always-on test fails if statements grow with employees;
    there is also an opt-in performance script.
- **App redesign** (`4660426`):
  - every signed-in screen except Reports: Fraunces and Inter, the
    `#0F5C46`, `#14201B` and `#F6F4EF` palette, bottom tabs on phones,
    tables that work on phones, and shared components in
    `apps/web/src/ui/`;
  - Playwright visual checks;
  - before and after screenshots at 360 and 1280 px with fictional data:
    `docs/screenshots/audit-app-*` before and `after-app-*` after.
- **Dependency advisory** (`ce8e642`): `cross-spawn` 7.0.6 → 7.1.2
  (through eslint, development only), for a critical Windows-only advisory
  found after the first summary. Lockfile only.
- **Phase 2, slice 1** (`6ee3604`, ADR 0020), started after the owner said
  to continue:
  - **Employees** see their contact details, next of kin and pay bank
    account in My Work (last four account digits only), and suggest
    changes. Nothing they type changes a record.
  - **HR** reviews changes on People: current and proposed values side by
    side, approve, or a reason the employee sees. Nobody reviews their own
    change. HR reads contact details from the person's profile (audited).
  - **Bank changes** email the employee's sign-in address when requested
    and decided. Approval is version-checked and makes open payrolls stale.
    Archiving the employee or disabling the login withdraws pending
    requests.
  - **Notifications** in-app and by email, with ids and section only.
  - Independently reviewed: changes required (the access-ends gap above,
    the version check, the HR panel and smaller items), fixed and verified.
  - Slice 2 (leave, documents) stays deferred.

**Test status.** The first summary's run was on `4660426`, stage by stage
with `--maxWorkers=1`; every stage passed. Since then the cross-spawn branch
and the Phase 2 branch each had their own full run, all green after reruns
of load-timing flakes (Phase 2: API 583, web 150, e2e 15 passed). The
first-summary run:

| Stage                            | Result                                                           |
| -------------------------------- | ---------------------------------------------------------------- |
| migrate, format, lint, typecheck | pass                                                             |
| npm audit gate                   | pass (no high or critical)                                       |
| API                              | 557 passed, 1 skipped                                            |
| Web                              | 139 passed                                                       |
| Build                            | within bundle budgets                                            |
| e2e                              | 14 passed, 5 skipped (the opt-in captures and the live-CDN test) |

Known flake: under heavy load `payroll.spec.ts` can fail on a 500 caused by
P29; it passes on rerun.

**Open questions.**

- **Answered by the owner:** P12 (ADR 0019) and P13 (ADR 0021).
- **New this run:**
  - P21–P23: Phase 2 bank-change controls, next of kin and HR edits;
  - P24–P28: payment schedule details;
  - P29–P32: session row lock, run view size, the busy-payroll 500 and
    pay groups above 5,000;
  - P33–P35: redesign navigation and the typed-in rate summary;
  - P36: reverting an import after the employee has a login (a 500,
    pre-existing);
  - P37–P38: entering contact details directly, and whether HR Managers
    may approve bank changes.
- **Still open, with the in-app note:** S13 and S14.
- **Most worth the owner's time:** P21, P22 and P38, the bank-change and
  next-of-kin rules now that slice 1 exists.

**Risks.**

- **P29:** one slow request (a 5,000-employee calculation) holds the
  session row lock, so the same person's other requests time out with
  500s.
- **P30:** at 5,000 employees the run view and the payroll overview are
  about 14 MB each.
- **PDF memory:** at 5,000 employees the register and payslips PDFs take
  11–13 s and about 130 MB of API memory each.
- **2,000-employee measurement:** the 2,000 figure on the final code is
  still owed; 300 and 5,000 were measured.
- **Per-row triggers:** the run-employee triggers are still per row and are
  now the largest database cost.
- **Visual snapshots** are Linux-only; CI is Linux.
- **Unfinished screens:**
  - the Reports screen and the import wizard's inner cards are not
    redesigned;
  - the statutory rules screen shows a typed-in 2026 rate summary (P34),
    display only, not used in calculation.
- **Dependencies:** runtime dependencies have no advisories; development
  dependencies have 13 moderate ones. The critical `cross-spawn` advisory is
  fixed.
- **Bank-change requests:** proposed account numbers are stored
  unencrypted, like the live ones (P4). One reviewer plus an email alert is
  the only control (P21).

**Review these three first.**

1. **Bank-change controls:** ADR 0020, migrations `20261224000000` and
   `20261225000000`, and `apps/api/src/routes/profile-requests.ts`. This is
   the payroll-diversion path: decide P21 and P38.
2. **Report access and the privacy fix:** ADR 0019,
   `20261220000000_payments_export_permission.sql`, and
   `apps/api/src/modules/payroll/application/reports.ts`. Check that P12
   is what you meant: Accountants see TPIN, NAPSA and NHIMA, never bank
   accounts.
3. **Batched persistence:** ADR 0021 and
   `20261223000000_payroll_component_statement_checks.sql`, the new
   statement-level checks guarding finalized payroll (rejection tests in
   `payroll-run.integration.test.ts`).

Then look at the screens on a phone: `docs/screenshots/audit-app-*` against
`after-app-*`, and decide P33–P35.

Run 1's summary follows; its correction is noted in run 2's timeline.

### Run 2 timeline

- 04:03 Start. Git identity: Wamz Wamu (GitHub noreply address), remote
  `git@github.com:JamieWamz/payroll.git`. Base: `feature/workforce-platform`
  `1491c46`. Today's work integrates on `feature/workforce-platform-next`
  (cut from it, pushed); `feature/workforce-platform` stays as it is for its
  pending pull request, and this branch becomes a stacked one. No new work
  starts after 13:00.
- Task 1, employee payslips: everything in the approved plan is on the
  branch. That covers the three `/companies/:companyId/me/payslips` routes
  (list, detail and PDF, with one 404 for anything not the caller's own),
  My Work (latest net pay, list by year, detail, PDF download), the employee
  number required on accepting an invitation (5 attempts, generic error),
  per-email and per-IP sign-in limits, invitation creation limits, the 48 h
  invitation expiry and the leaver decision (read-only access until HR
  disables the login, audited).
  - Rerun now: the six API suites (36 tests), `employee-payslip` and
    `workforce-access` e2e all passed.
  - `MyWork.test.tsx` failed once under load, then passed on five reruns.
    It is logged as flaky, and the My Work redesign makes it robust.
  - Correction to run 1's summary: Phase 0 and the payslip work were
    verified by the lead, not independently reviewed. The "Branches"
    table now says so.
- Launched two agents:
  - `feature/payroll-reports`: review the draft patch, employer-cost report,
    universal payment schedule, the P12 access rule and the proration note.
  - `feature/app-redesign`: audit, then every signed-in screen.
  - The lead does the dependency upgrade and the Phase 2 plan.
  - Owner decisions P12, P13, S13/S14 and the dependency rule are in the
    decisions log.
- 05:00 Dependency upgrade done on `feature/dependency-upgrades`
  (`7b5efe5`, `0c7f105`): vite 8.4.0 and concurrently 10.0.7, both
  minor/patch; no high or critical advisories remain (13 moderate). The full
  suite was green apart from one more 1-second web-test timing flake, fixed
  by giving async queries 5 s. Sent to the reviewer.
- Around 06:30 every agent stopped on the account's **weekly** usage limit
  (reset 4 December). Pushed so far: reports, 3 commits (draft review,
  payment schedule with `payments.export`, P12 access); redesign, 6 commits
  (audit, then wip commits for shell, Team, account, settings, People,
  Payroll and My Work). Each worktree also held a little uncommitted work,
  which was kept.
- 8 December 09:20: resumed all three agents. New cutoff: no new work after
  15:00 today. The 5,000-employee work and the Phase 2 slice start only if
  a slot frees before then.
- 09:25 The scratchpad (helper scripts, briefs, rules, review logs) had
  been wiped during the pause. Restored the scripts and briefs from the
  session record at the same paths, plus a copy in
  `/home/jamie/payroll-worktrees/tools/`.
- Dependency upgrade **approved** with three minor items; fixed in
  `1f4f741` (15 s web test timeout, notes file) and merged (`3b662e5`).
- Reports workstream finished (`536e171`, 7 commits; API 553, web 133,
  three e2e specs green). It found and fixed a leak: run detail and payroll
  overview returned full identity snapshots (NRC, TPIN, bank) to anyone
  with `payroll.view`. Sent to the reviewer. Its slot went to the
  5,000-employee work (`feature/payroll-run-scale`). ADR numbers reserved:
  0019 report access, 0020 Phase 2, 0021 scale.
- Reports **approved** with five minor items, fixed by the lead in `ab07c99`
  (Accountant preview note, audited annual-tax download, repeated PDF
  headings, a stale type and comment) and merged (`51d93ce`). Its open
  questions are now P24–P28.
- 13:00–14:10 the redesign and scale agents stopped on the 5-hour usage
  limit (reset 14:10). Resumed after the 15:00 cutoff for finishing only:
  the redesign merges the integration branch and verifies (the Reports
  screen is not started); the scale work finishes diagnosing a
  `/payroll-overview` 500 at 300 employees and pushes what is verified.
  The Phase 2 slice was not started before the cutoff; it stays as the
  plan in `docs/archive/phase-2-plan.md`.
- Payroll run scale finished (`f27b12a`), **approved** with notes (ADR 0021
  on `ON CONFLICT DO NOTHING`, the 2,000 measurement still owed), merged
  (`f15a783`; the run view conflict kept identity to name, number and
  position) and recorded (`309d71a`, P29–P32).
- App redesign **approved** with three fixes: focus after choosing a page
  in a sheet, styles for three classes whose rules went with the legacy
  CSS, and fresh after screenshots. Fixed in `f6467f8`, merged (`4660426`).
- 17:00 One full suite run on `4660426`: every stage green (see the
  summary). Open questions P33–P35 and the run's decisions recorded; P12
  and P13 marked answered.
- 21:04 The machine rebooted; the scratchpad was lost again. Helper
  scripts now live in `/home/jamie/payroll-worktrees/tools/` with their
  lock and logs under `tools/run/`. The database container had been
  removed earlier (data volume intact) and was started again.
- On the owner's "continue": `cross-spawn` fixed (`22b82fb`, merged
  `ce8e642`); its first e2e run timed out under load, the rerun passed.
- Phase 2 slice 1 on `feature/employee-profile-requests`: API (`7a022f3`),
  web and docs (`0cc0c28`), review fixes (`5a51e7d`), merged `6ee3604`.
- The owner asked to see the app on a phone: a preview of this branch runs
  on the LAN at port 5180 (API 3200) against the local database, separate
  from the test ports.
- The preview moved to its own detached worktree
  (`/home/jamie/payroll-worktrees/preview`), because Vite refuses a second
  dev server in one checkout and the e2e stage needs one. The integration
  head `ceaa402` then passed every stage.
- The owner asked for onboarding to take Word and PDF staff lists, with
  every column landing on the system's fields. Planned (approved), built on
  `feature/import-word-pdf` (`0c0bfed`, `332c97d`), independently reviewed:
  changes required, chiefly that PDF.js decodes outside the worker's heap
  limit (a 299 KB PDF grew the API to 799 MB) and three PDF layouts that
  could misplace values silently. Fixed in `501dc7e` (Flate pre-check and a
  process-memory watchdog, column placement from the data, " | " for two
  numeric values under one heading, wraps to the nearer row, heading and
  Word fixes) and merged (`f54d831`), ADR 0022. The notification tests were
  made independent of other tests' unsent email.
- 9 December: one full run on `f54d831`: every stage green (API 624, web
  153, e2e 16 with the payslip download spec passing on rerun after a 20 s
  timeout under load). The phone preview runs `f54d831`.

## Final summary (1 December 2026, 02:40)

Everything from the overnight run is integrated, reviewed and green on
**`feature/workforce-platform`**, ready for one pull request into
`development`. Nothing was merged to `main`, `development` or `staging`.

### Branches, in merge order

All work sits on `feature/workforce-platform` (head after this summary). It
contains Phase 0, employee payslips and the four workstreams. Each
workstream is a `--no-ff` merge commit, so it can be reviewed on its own:

| Order | Workstream                    | Last commit | Merge commit | Review                                                     |
| ----- | ----------------------------- | ----------- | ------------ | ---------------------------------------------------------- |
| —     | Phase 0 foundation            | `a0fddc2`   | (base)       | Verified by the lead before the run; no independent review |
| —     | Employee payslips             | `ff683fa`   | (base)       | Verified by the lead before the run; no independent review |
| 1     | B: payroll engine (proration) | `294f357`   | `569dc7a`    | Changes required twice, then passed                        |
| 2     | D: platform and security      | `1310c36`   | `17af5f8`    | Approved with 7 fixes, all done                            |
| 3     | A: import fixtures and scale  | `cd93a12`   | `825ccb5`    | Approved with 5 fixes, all done                            |
| 4     | C: UI, account screens        | `7248309`   | `833a406`    | Approved with 7 minor items, 5 done                        |

Lead commits after the merges:

- `b569df2`: part-month wording now that proration exists.
- `e3e977e`: runtime dependency fixes in the lockfile.
- `7875175`: consolidated open questions.
- `6705bd7`: branch names in CI, Dependabot and the contributor docs.

**Open the pull request:**
<https://github.com/JamieWamz/payroll/compare/development...feature/workforce-platform>.
It covers 98 commits and about 470 files. `gh` is not installed here, so
the PR was not created.

### Branch cleanup (done at the owner's request)

The branches now follow `feature/*` → `development` → `staging` → `main`,
with `hotfix/*` from `main`. CI, Dependabot, CONTRIBUTING, the PR template
and CLAUDE.md all use these names.

- **Created:** `development`, at `ec07e9e`, which is exactly the old
  `develop`; and `feature/workforce-platform`.
- **Removed from GitHub and locally:** each was fully contained in
  `feature/workforce-platform` beforehand. To restore one, run
  `git push origin <sha>:refs/heads/<name>`.
  - `develop` `ec07e9e`
  - `feat/phase-0-foundation` `a0fddc2`
  - `feat/employee-payslips` `ff683fa`
  - `feat/payroll-proration` `294f357`
  - `feat/platform-hardening` `1310c36`
  - `feat/import-fixtures` `cd93a12`
  - `feat/ui-account-redesign` `7248309`
  - `feature/banking-and-workspace-design` `e429908`
  - `feature/production-readiness` `0367588`
  - `integration/overnight` `6705bd7`
- **Left as they are:**
  - `main` (`e4a6160`).
  - `staging` was not created, because there is no deploy candidate yet.
  - Branch protection (`.github/branch-protection.json`) still has to be
    applied to `development` by a repository administrator
    (docs/production-readiness.md).
- The four overnight worktrees were removed; all their work was pushed.
- **Scratch databases left in place:** `zampayroll_ws_a`, `_b`, `_c`, `_d`
  and `zampayroll_ws_drestore`. The run's rules allowed dropping only the
  test database. Drop them when you're done.

### Test status (one full run on the integrated branch)

| Stage                         | Result                                                           |
| ----------------------------- | ---------------------------------------------------------------- |
| migrate, format, lint, types  | pass                                                             |
| dependency audit gate         | pass (runtime dependencies; see risks for dev-only)              |
| API tests (DB suites enabled) | 66 files, 533 passed, 1 skipped (opt-in 2,000-row import)        |
| web tests                     | 14 files, 130 passed                                             |
| build                         | pass, within bundle budgets                                      |
| e2e (all specs)               | 13 passed; 4 skipped (all opt-in: live CDN, screenshot captures) |

### What shipped

- **B, payroll engine:**
  - Partial-month proration by calendar or working days, set on the
    Payroll page, pinned in every input snapshot (ADR 0018). Starters,
    leavers and day-boundary pay changes are prorated per code with
    half-up rounding in bigint.
  - New starters this tax year need opening balances that reach the month
    before they joined.
  - Golden files pin the calculator and a reference payroll; 1,600
    property-based cases. Mutation checks proved both kinds of test fail
    when the calculator is broken.
  - Fixed a bug where loans were missing from the net-pay explanation.
- **D, platform and security:**
  - CI now runs the database suites, e2e, compose checks and a runtime
    dependency-audit gate, plus `scripts/ci-local.sh`.
  - The API sends a tested security-header baseline, also on Nginx's own
    error pages. A test checks that logs contain no personal data.
  - Key rotation (`DATA_ENCRYPTION_PREVIOUS_KEYS`).
  - Backup and restore scripts with a tested restore drill, and
    `docs/runbook.md`.
  - `docs/data-protection.md` and `docs/performance.md`, with baselines
    at 300 and 2,000 employees.
- **A, import:**
  - Fictional fixture workbooks: 300, 2,000 and edge cases, from a
    generator that writes only to git-ignored `fixtures-output/`.
  - Cleaning fixes: `12,500/-`, NRCs without slashes, warnings for a blank
    TPIN, totals rows, clearer limit messages. Every change is listed and
    no amount is ever guessed.
  - The import limit is now 300 employees (measured).
  - Undo has a transaction-local 30 s statement timeout.
- **C, UI:**
  - `docs/archive/ui-audit.md` with screenshots of every screen.
  - Self-hosted Fraunces and Inter, and the new palette as tokens with
    contrast tests.
  - A component library under `apps/web/src/ui/`.
  - Redesigned signed-out screens: sign-in, create workspace, invitation,
    reset and two-step.
  - Before and after screenshots in `docs/screenshots/`, and Playwright
    visual snapshots.

### Open questions

**For an accountant, or ZRA, NAPSA or NHIMA** (docs/open-questions.md):

- **S13:** is the NAPSA ceiling prorated in a part month, and is NHIMA
  affected?
- **S14:** a new starter's PAYE: cumulative from January with earlier
  employers' figures, or from the joining month?
- **S15:** which public holidays the working-days method should use.
- **Still open from before:** S6 (arrears), S7 (bonuses and overtime),
  S8 (official P9), S10 (scope of employer cost), S12 (required payslip
  fields).
- **P11:** should loans or fixed allowances be paid in full in a part month
  instead of prorated?

**For the owner:**

- **P12:** should Accountants see TPIN and bank numbers in report
  downloads?
- **P13:** the cap of 1,000 employees per run.
- **P14:** imports above 300 employees must be split.
- **P9:** how long former employees keep access.
- **P10:** rehires.
- **P16:** retention purge needs an ADR.
- **P17–P19:** data-protection duties, with a lawyer.
- **P20:** device names in the session list.
- **Approve the dev-only dependency upgrade** (below).

### Risks

1. **Unfinalized runs need recalculating after deploy.** Every input
   snapshot now records the proration method. Runs that are calculated or
   approved but not finalized when this deploys must be recalculated
   (ADR 0018). Finalized payroll is untouched.
2. **Personal data in reports.** Accountants can download registers and
   payment files with TPIN, NAPSA, NHIMA and bank numbers without
   `employee.sensitive.view` (P12).
3. **The 1,000-employee cap** per run means a larger company cannot run
   payroll at all (P13).
4. **Dev-only dependency advisories.** `vite` 8.2.2 (dev server) and
   `concurrently` 10.0.5 (with `shell-quote`) still have high or critical
   advisories. They need the exact pins bumped to vite 8.4.0 and
   concurrently 10.0.7. `npm audit fix` fails on a vite peer conflict.
   This does not affect production images, but local dev servers should
   stay on 127.0.0.1.
5. **Visual snapshots are Linux-only** and were made on this machine. The
   first CI run may need them regenerated in the Playwright image.
6. **Import limit raised from 250 to 300.** Undo of a full import measured
   up to 3.5 s; it now has 30 s, but the timing on Neon is unmeasured.
7. **Not done:**
   - The employer-cost report and universal payment schedule. A draft
     patch, never reviewed, is at
     `/home/jamie/payroll-worktrees/b-reports-draft.patch`.
   - Account screens still on the old styles: the app shell, Team,
     Password and sign-in, Notifications, My Work and People. About 67
     old `access-*`/`join-*` CSS rules are unused.
   - No browser test covers proration.
8. **One large pull request.** Review it merge commit by merge commit
   rather than as one diff.

### Review these three first

1. **Proration.** `docs/decisions/0018-partial-month-proration.md`,
   `apps/api/src/modules/payroll/domain/proration.ts` and the
   new-starter rule in `application/preparation.ts`. It changes what
   people are paid. Check the defaults against an accountant's answers to
   S13–S14, and plan the deploy-time recalculation.
2. **Access decisions P12 and P13.** Whether Accountants should see bank
   and tax numbers in downloads, and the 1,000-employee cap. Both are one
   decision away from a small change.
3. **The new account screens.** `docs/screenshots/after-*` (360 and
   1280 px) and `docs/archive/ui-audit.md`, before the redesign carries on to the
   signed-in screens.

## Timeline

- Start. Git identity: Wamz Wamu (GitHub noreply address), remote
  `git@github.com:JamieWamz/payroll.git`. Base: `feat/employee-payslips`
  at `ff683fa`, fully verified (API 462, web 66, all e2e green).
- Created `integration/overnight`, the roadmap, this log and the decisions log.
- Set up four worktrees under `/home/jamie/payroll-worktrees/` (outside the
  repository so linting and formatting never see them), each with its own
  branch, `npm ci`, git-ignored `.env` and migrated database
  (`zampayroll_ws_<x>`). Heavy commands go through one shared lock; browser
  tests use a helper that starts and stops the worktree's dev servers inside
  the lock. Smoke-tested both helpers.
- Launched three agents: **B** payroll engine (`feat/payroll-proration`),
  **C** UI/UX (`feat/ui-account-redesign`), **D** platform and security
  (`feat/platform-hardening`). **A** import fixtures and scale
  (`feat/import-fixtures`) waits for a free slot.
- 14:30: all three agents stopped on the account's five-hour usage limit
  mid-task. Work was intact (B: golden and property tests pushed, proration
  uncommitted; C: audit pushed, components and screens uncommitted; D:
  headers, log-PII test and CI audit gate pushed, ops docs and scripts
  uncommitted). Resumed all three after the reset. Usage limits are now a
  scheduling risk for the remaining work.
- B finished partial-month proration (4 commits; API 494, web 68, payroll
  and payslip e2e green). Reports deferred; a tested draft patch is kept in
  the lead's scratchpad, not on any branch. Sent to the reviewer.
- D paused with 7 of 8 deliverables pushed; resumed only to finish the
  performance baseline. Flags: audit gate red on the known `fast-uri`
  advisory (lockfile fix needed), Accountants can download TPIN/bank numbers
  in reports without `employee.sensitive.view`, 1,000-employee run cap,
  250-employee import commit cap.
- C stopped at the agreed scope: foundation (palette, self-hosted Fraunces
  and Inter, components, contrast test) and the signed-out account screens,
  with after-screenshots and visual checks. Shell, Team, Password and
  sign-in, Notifications, My Work and People remain.
- A (import fixtures and scale) started in B's slot.
- About 17:00: second usage-limit stop for every agent (reset 19:30). At the
  stop: B had its review fixes written but not pushed (it missed the
  20-minute rule; nothing lost), A had pushed a `wip:` commit (fixtures,
  edge-case tests, cleaning fixes), the reviewer was partway through D.
- 21:09: resumed after the reset. Past the 19:00 cutoff, so no new work:
  B finishes the review fixes, A verifies its in-flight commit, the reviewer
  finishes D. C stays paused and still needs its review before merging.
- 21:40: B finished all eight review fixes (`5950afc`, `23c7ac4`; API 499,
  web 70, payroll and payslip e2e green). A finished (`7d0fa71`; API 474,
  web 66, import e2e green). Reviewer: D approved with seven fixes (D is
  making them), C approved with seven minor items. Five of those went back
  to C's agent; leftover legacy CSS is a follow-up. The reviewer now reviews
  A, then re-checks B's fixes.
- 22:10: D's seven fixes done and checked by the lead (`58396ef`..`1310c36`;
  API 482, web 66): **D approved**. A reviewed: **approved** with one major
  item (undo of a 300-employee import is one statement measured at up to
  3.5 s against the 5 s statement timeout) and four minor ones; queued for
  A's agent when a slot frees. B re-check: items 2–8 resolved; one gap
  left in the new-starter rule (an opening balance dated too early leaves
  months uncovered), sent back to B.
- 22:40–02:40: B, A and C fixes done; all four branches approved and
  merged B → D → A → C with no conflicts. Lead fixes: part-month wording,
  lockfile dependency updates (runtime audit gate green), open questions
  consolidated, branch names aligned. Full suite green once. Branch
  cleanup done (see the summary for the removed branches' SHAs).
