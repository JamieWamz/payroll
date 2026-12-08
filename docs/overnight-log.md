# Overnight log

## Run 2 (1 December 2026): owner decisions, reports, app redesign, Phase 2

_The final summary for run 2 goes here when the run ends. Run 1's summary
follows; its correction is noted in run 2's timeline._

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
  plan in `docs/phase-2-plan.md`.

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
  - `docs/ui-audit.md` with screenshots of every screen.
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
   1280 px) and `docs/ui-audit.md`, before the redesign carries on to the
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
