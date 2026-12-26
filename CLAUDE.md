# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Every session: read [docs/business-context.md](docs/business-context.md) first.** It holds the customer focus, known product gaps and roadmap priorities that decide what is worth building.

ZamPayroll is a Zambia-specific payroll SaaS (TypeScript npm workspace: Fastify 5 API in `apps/api`, React 19/Vite 8 web app in `apps/web`, PostgreSQL 18 via Docker). Node 24 / npm 11 (`.nvmrc`). Current supported behavior and limits are in [docs/payroll-workflows.md](docs/payroll-workflows.md); design constraints are in [docs/architecture.md](docs/architecture.md) and the ADRs in [docs/decisions/](docs/decisions/).

## Non-negotiable rules

- Finalized payroll is immutable and is never edited directly in the database. Corrections and reversals need an explicit, separately authorized workflow that creates linked records and keeps the original. Don't simulate one with SQL.
- Money uses bigint minor units (`ZMW`, scale 2). Decimal input arrives as strings. Never use floats, and never round implicitly. API responses serialize money as decimal strings; frontend totals come from the API.
- Statutory rates (PAYE bands, NAPSA/NHIMA percentages, caps, treatments) come only from verified, effective-dated configuration pinned into a payroll run. Never hardcode them in code, and never use reference data as a calculator fallback. New statutory facts must be verified against ZRA, NAPSA and NHIMA sources before they go into code. If a rule can't be verified, stop and mark the work blocked.
- Never commit `.env` or credentials. `.env` and `.env.*` are git-ignored, and only `.env.example` is tracked. Don't print secret values or DB URLs in logs or command output.

## Commands

Local setup (DB in Docker, API and web on the host):

```sh
npm ci
cp .env.example .env && chmod 600 .env   # then replace every *_PASSWORD placeholder and matching URLs
npm run db:up        # postgres only, published on 127.0.0.1:${POSTGRES_PORT}
npm run db:migrate   # runs as zampayroll_migrator
npm run dev          # API (tsx --watch) + Vite on :5173, which proxies /api to API_PROXY_TARGET
curl --fail http://127.0.0.1:5173/api/health/ready
npm run db:down      # keeps the postgres_data volume
```

On this machine, 5432, 3000 and 8080 are taken by other software. The local `.env` therefore uses `POSTGRES_PORT=55433`, `PORT=API_PORT=3100`, `API_PROXY_TARGET=http://127.0.0.1:3100` and `WEB_PORT=8081`. Role passwords are set only when the `postgres_data` volume is first initialized. Editing them in `.env` later does not rotate them in the DB.

`DATA_ENCRYPTION_KEY` (`<key-id>:<32 bytes base64>`) encrypts TOTP secrets and one-time email tokens; without it, development and tests use a per-process key, so encrypted values don't survive a restart. Without `SMTP_URL`, the API writes email as `.eml` files to `MAIL_OUTBOX_DIR` (git-ignored `.mail-outbox/`; the local `.env` points it at the repo root). Staging and production refuse to start without both. Owners, Administrators, HR Managers, Payroll Managers and Accountants must set up two-step sign-in (TOTP) before reaching company data, locally too (`requiresMfa` in `rbac.ts` and `app.standard_roles`); `MFA_ENFORCEMENT=off` is accepted only with `NODE_ENV=test`, which is the default there.

Validation, which must pass before a change is done (export `.env` first so the DB integration suites run instead of being skipped):

```sh
set -a; . ./.env; set +a
npm run db:migrate
npm run format:check
npm run lint                                              # eslint, --max-warnings=0
npm run typecheck
npm run test --workspace @zampayroll/api -- --maxWorkers=1
npm run test --workspace @zampayroll/web -- --maxWorkers=1
npm run build
npx playwright install chromium
npm run test:e2e                                          # needs `npm run dev` running + TEST_DATABASE_MIGRATION_URL
```

`npm run check` runs format:check → lint → typecheck → test → build and stops at the first failure.

Single tests (Vitest; API tests live in `apps/api/test/`, web tests sit next to components in `apps/web/src/`):

```sh
npm run test --workspace @zampayroll/api -- test/zambian-monthly-calculator.test.ts
npm run test --workspace @zampayroll/api -- -t "carries forward cumulative PAYE"
npm run test --workspace @zampayroll/web -- src/FnbBatch.test.tsx
npx playwright test tests/e2e/payroll.spec.ts
```

Playwright specs that sign up an Owner must complete two-step sign-in: use `tests/e2e/helpers/two-step.ts` (`enrolTwoStepInPage`, `enrolTwoStepByApi`, `enterTwoStepCode`) and clean up with `tests/e2e/helpers/cleanup.ts`. `workforce-access.spec.ts` reads the reset email from `.mail-outbox/`.

`*.integration.test.ts` files skip themselves unless `TEST_DATABASE_URL` (and, for most, `TEST_DATABASE_MIGRATION_URL`) is set. `tests/e2e/external-requests.spec.ts` checks that only the image CDN in `brand.config.json` is contacted, and the Content-Security-Policy header when one is sent. Vite dev doesn't send it; only `vite preview` and Nginx do, so run that spec with `E2E_BASE_URL` pointing at a preview or Compose web server to cover the header. The live-CDN test runs only with `E2E_LIVE_CDN=1`.

Migrations: `npm run db:migrate:create -- describe-the-change` creates a timestamped SQL file in `apps/api/migrations` with `-- Up Migration` and `-- Down Migration` sections. Never edit a migration that has been shared or applied elsewhere; add a corrective one. `db:migrate:down` is for disposable local DBs only.

Migration ordering gotcha: node-pg-migrate reads the 14-digit prefixes `20261003190000`, `20261007000000` and `20261129000000` as epoch milliseconds (around the year 2612). A generated 17-digit UTC name therefore sorts _before_ them and fails `--check-order`. Until this is resolved, name new migrations with a 14-digit prefix greater than the latest one, for example `20261130000000_describe_the_change.sql`.

Full stack: `docker compose --env-file .env up --detach --build` runs postgres → one-shot migrate → api → nginx web.

Production target (ADR 0034, docs/deployment-oci.md): one ARM64 OCI VM, `deploy/oci/compose.production.yaml` (every variable required, no development defaults; staging adds `compose.staging.yaml`), host Nginx (`deploy/oci/nginx/`), self-managed PostgreSQL with pgBackRest (`docker/postgres/Dockerfile`). Operations scripts are in `scripts/ops/oci/`: restores only ever go into a new volume with `archive_mode=off`, and nothing there deletes backups. `scripts/ops/oci/local-drill.sh` runs the whole stack, backup and restore locally with fictional data. On the VM the database is internal-only, so operator commands (`billing`, `workspace-access`, `company-export`) run through `scripts/ops/oci/operator.sh`. Release images are built natively on GitHub's ARM64 runner, and CI runs on amd64 and arm64.

## Architecture

**Modular monolith.** One API process and one database. No new services, queues or datastores without an ADR. In `apps/api/src`:

- `modules/<module>/domain` contains pure domain values and lifecycle rules. It has no dependency on Fastify, PostgreSQL, React or Docker. The modules are identity-access, companies, workforce, compensation, payroll, statutory-configuration, notifications, banking, operations and billing. ADR 0016 sets the platform module map (leave, documents, attendance, expenses and loans come later and feed payroll only through approved pay inputs).
- `modules/payroll/calculation` is the pure, deterministic `PayrollCalculator` (`ZAMBIA-MONTHLY-1`, `ZMW-2DP-HALF-UP`). It doesn't read the clock, the DB or global state. The `*-reference.ts` files are sourced evidence aids for configuration entry, not defaults.
- `modules/*/application` holds orchestration such as payroll preparation, documents and workspace invitations.
- `routes/` contains the Fastify HTTP adapters. Keep payroll logic out of handlers and React components.
- `infrastructure/database.ts` is the pg adapter that sets `app.current_company_id` transaction-locally.

**Tenant boundary, enforced in three layers.**

1. Every route under `/api/companies/:companyId` declares `config.permission` (a key from the central catalogue in `modules/identity-access/domain/rbac.ts`); the app refuses to start otherwise. `routes/route-access.ts` checks session, membership, permission and CSRF before any parsing. The handler then goes through `withAuthorizedCompanyTransaction` in `routes/tenant-authorization.ts` with the same permission: it opens the RLS-scoped transaction and resolves the opaque session, live membership, role permissions and two-step state inside it through a security-definer function. Client-supplied identity or permission headers are never trusted. `route-access-matrix.integration.test.ts` covers new routes automatically.
2. Every write also requires the CSRF double-submit check (`zampayroll_csrf` cookie plus `X-CSRF-Token` header plus the stored digest). Its audit event is appended in the same transaction as the mutation.
3. PostgreSQL forces RLS on every tenant table and uses composite `(company_id, id)` references. Restrictive policies (ADR 0017) add self-access on top: company-wide reads need `company.view`, otherwise only the caller's own employee rows are visible (payroll lines only on finalized runs), and writes need the matching edit permission. The resolver sets `app.current_permissions`, `app.current_membership_id` and `app.current_employee_id`; with nothing set, everything is denied, so direct runtime-role tests use `test/helpers/tenant-context.ts`. The runtime role has no DELETE privilege and no direct access to credential, session, MFA, password-reset, outbox or audit tables; it reaches them only through reviewed security-definer functions.

Status codes: `401` bad or expired session, `403` no membership or permission, `409` uniqueness, optimistic-version or concurrency conflicts (no PostgreSQL details returned).

**DB roles.** `POSTGRES_USER` handles bootstrap only. `zampayroll_migrator` owns DDL, and its default privileges grant the runtime role SELECT/INSERT/UPDATE/DELETE plus function EXECUTE, so every migration must explicitly `REVOKE DELETE` (or revoke all and re-grant) on new tables and `REVOKE ALL ... FROM PUBLIC` on new functions. `zampayroll_app` is the restricted runtime and test role and can't create objects. Migration metadata lives in the `zampayroll_internal` schema, application objects in `app`. Review grants, including those to `PUBLIC`, in every migration.

**Payroll run lifecycle** (ADR 0006 plus the approval migration): draft → calculated → approved → finalized, with cancellation (with a reason) allowed before finalization. A finalized run can only be reversed (ADR 0025, `payroll.reverse`, Owner/Administrator, unfiled and not built on): the trigger accepts that one change, and reversed runs are excluded from tax history, payments, filing and payslips. One-off amounts and additional off-cycle runs are ADR 0024.

- A run pins one period and one verified statutory configuration that covers the _whole_ period, and stores immutable employee input/result snapshots and normalized component lines.
- Calculation batches are rejected unless there is exactly one result per selected employee, references match, and totals reconcile: gross = earnings; statutory = PAYE + NAPSA + NHIMA; net = gross − statutory − other deductions.
- Lifecycle rules are enforced in both `modules/payroll/domain/payroll-run.ts` and DB triggers and CHECK constraints. Keep them in sync whenever you add a state.
- Payroll steps are batched (ADR 0021): reads and writes go per chunk of `payrollBatchSize` employees with set-based statements, never one statement per employee or per line. Component rules are statement-level triggers. `payroll-run-batching.integration.test.ts` fails if statements grow with employees.
- One run per period, at most 5,000 employees (`maximumEmployeesPerPayrollRun`, ADR 0021), and a period is a full calendar month. Starters, leavers and day-boundary pay changes are prorated by the company's partial-month setting (calendar or working days, pinned into each input snapshot; ADR 0018). New starters this tax year need opening balances dated no earlier than the month before they joined.

**Statutory configuration** (ADR 0005/0012/0039): company-scoped draft → verified → retired versions; verified versions may not overlap. To change rules from a month, retire the current version and verify a successor ("New version from these rules"); retiring waits until payroll using it is finalized or cancelled, and finalized payroll keeps the version it pinned.

- Verification requires HTTPS source records from ZRA, NAPSA and NHIMA, an explicit reviewer attestation, and the verifier's membership and timestamp.
- Verified parameters are immutable. A re-evaluation is a new draft version.
- Every earning code must declare its PAYE, NAPSA and NHIMA treatment; unclassified earnings are rejected, by name, before calculation. The rules form lists the allowances people get with nothing chosen; never preselect a treatment for them.
- The "Use 2026 rates" preset only prefills a draft.

**Calculator semantics** (ADR 0011): PAYE is cumulative over the tax year (chargeable income and PAYE before the run, and a negative result is a refund). NAPSA uses month-to-date earnings with separate employee and employer caps. NHIMA is calculated on explicitly included earnings. Other deductions are applied after statutory ones. Negative final net pay is rejected.

**Domain conventions** (ADR 0001/0003/0004):

- Calendar dates are validated ISO `YYYY-MM-DD` strings, never JS `Date`; instants are UTC `timestamptz`.
- Effective-dated history (employment, salary, components) uses inclusive intervals, may not overlap, and is end-dated rather than updated or deleted.
- Overlap rules exist in both the domain and PostgreSQL, with advisory locks or serialized triggers as the concurrency backstop.
- Users are global identities; company access is via memberships and company-scoped roles.

**Auth** (ADR 0002/0007):

- Passwords are NFC-normalized, 8–128 code points; under 15 they must be complex (a letter in any script, a number, and a symbol, mixed case or a caseless script; 5+ different characters). All are checked against the predictable-password blocklist (`common-password-blocklist.ts`) and stored as Argon2id verifiers.
- Session and CSRF tokens are separate 32-byte random values; only SHA-256 digests are stored. Sessions have idle and absolute expiry.
- Login failures return one generic response. An account locks for 15 minutes after 5 failures, and public auth endpoints are rate-limited per route (for example, register allows 3 per minute).
- Audit metadata is a small flat scalar map that never contains secret-like keys or personal values. TypeScript appends only event types from the typed list in `routes/audit.ts`; viewing NRC/TPIN/bank details appends `employee.sensitive-viewed`.
- Roles (ADR 0017): Owner, Administrator, HR Manager, Payroll Manager, Manager, Accountant, Employee, from global catalogue tables the runtime can only read. Only an Owner grants Owner or Administrator; a company keeps one active Owner. In tests, take a permission away by changing the member's role (`test/helpers/roles.ts`), not by editing `role_permissions` (unused history).
- Two-step sign-in is RFC 6238 TOTP (`identity-access/security/totp.ts`) with an encrypted secret, single-use steps and recovery-code digests. Password reset tokens are single-use, expire in 30 minutes and revoke every session.
- Remembered devices (ADR 0037, `routes/remembered-device.ts`): after a correct code, a 30-day HttpOnly `zampayroll_device` cookie (path `/api/auth`, digest in `app.mfa_remembered_devices`) lets the same person's next sign-in skip the code, never the password. A device stops counting once it is older than the last password change or authenticator setup. The setup QR code is drawn in the browser (`ui/QrCode.tsx`); never send the `otpauth://` link to an image service.

**Employee import wizard** (ADR 0015 and 0022, `modules/workforce/import/`, `routes/employee-imports.ts`):

- `.xlsx`, `.docx` and `.pdf` are parsed server-side in a resource-limited worker (`read-upload.ts` → `import-worker.ts` → `xlsx-reader.ts` / `docx-reader.ts`, sharing the ZIP and XML handling in `ooxml-package.ts` (fflate and saxes), or `pdf-reader.ts` with pinned PDF.js). Limits live in `limits.ts`. Never add a parser that evaluates formulas, runs scripts or expands DTDs. PDF tables are rebuilt from text positions, so PDF imports must be checked row by row.
- Cleaning (`cleaning.ts`) must list every automatic change and must never round or guess money.
- Monthly allowance and deduction columns become pay items (ADR 0038, `pay-items.ts`), kept per column in the draft's `payItems` beside the one-to-one `mapping`; columns that change every month are not imported. The import never decides a pay item's tax treatment. Undo removes the pay items the batch recorded in `written` and reopens the ones it ended.
- A kept sheet layout (`app.company_payroll_layouts`, `payroll/application/payroll-layout.ts`) lets each calculated payroll download in the customer's old columns; it holds headings and sources only, and bank columns follow `payments.export`.
- `prepare.ts` builds the preview and a canonical-JSON digest. PostgreSQL `jsonb` reorders keys, so anything digested must go through `canonicalJson`.
- `app.revert_employee_import()` and `app.apply_retention()` (ADR 0031) are the **only** sanctioned runtime hard deletes. Don't add others without an ADR.
- The legacy CSV endpoint `POST /employee-import` must keep working unchanged.

**Previous-payroll comparison** (ADR 0023, `routes/payroll-comparisons.ts`, `payroll/application/previous-payroll-comparison.ts`): an uploaded old-system payroll goes through the import readers and is compared, in exact ngwee, with a calculated run. It never changes payroll; the grid is cleared after 30 days by `app.purge_expired_payroll_comparisons()`.

**Sealed identifiers** (ADR 0029, `shared/security/sensitive-fields.ts`): NRC, TPIN and account numbers are stored as `enc:v1:` ciphertext (with `nrcIndex`/`tpinIndex` blind indexes); always `sealDetails` before writing `employee_payroll_details.details` and `openDetails`/`openSnapshotIdentity` before using them. Snapshots keep them sealed.

**Employee self routes** (`routes/me.ts`): `/companies/:companyId/me` (with the latest job), `/me/payslips` (list with tax-year totals, detail, PDF) and `/me/pay-years/:year/pdf` never take an employee id from the client. They filter on `app.current_employee_id()` and finalized runs explicitly as well as through RLS, because Owners and Administrators also hold `self.*`. Anything not the caller's own is the same 404. Employees never see employer contributions. Archived employees keep read-only payslip access until HR disables the login (`POST …/employees/:employeeId/login/disable`). Employees change contact details, next of kin and bank account only by request (`routes/profile-requests.ts`, ADR 0020); `app.decide_profile_request` is the only writer, and nobody reviews their own request.

**Leave** (ADR 0026, `modules/leave/domain/leave.ts`, `routes/leave.ts`): half-day units, company-defined entitlements only (S11), no overlaps (trigger), nobody decides their own leave (route, RLS and trigger); approvers come from `app.leave_approvers`.

**Billing** (ADR 0033, `modules/billing/`, `routes/billing.ts`): an operator issues invoices and records payments with `npm run billing --workspace @zampayroll/api` over the operator connection; there is no payment-provider adapter. Plans, issued invoices and receipts never change (triggers): an invoice is only paid by the receipt trigger or voided with no payments, and a payment can't exceed the balance. The runtime role only reads billing tables, behind `billing.manage` RLS. No VAT is charged until open question P41 is answered.

**Bank payment templates** (ADR 0036, `modules/banking/payment-files/`, `routes/bank-payments.ts`): CSV salary files from finalized net pay in a bank's layout. The global library `app.bank_formats` holds structure only and is written only by an operator (`npm run bank-formats`); company copies and their `company_values` live in `bank_payment_configurations`, and customer submissions wait for operator approval. Files never round, truncate or convert, list every excluded employee with reasons, and must read back balanced against approved net pay (snapshots and component lines). All routes need `payments.export`. `fnb-zambia.ts` stays separate and unchanged.

**Notifications** (ADR 0016, `modules/notifications/`): in-app rows only the recipient reads, and a database email outbox drained on a timer by the API, or by the separate worker (`src/worker.ts`) when `BACKGROUND_JOBS=worker` (ADR 0035). Neither runs under `NODE_ENV=test`; tests call `processEmailOutbox` with `createMemoryEmailSender`. The outbox claims one message at a time with a 120-second lease and SMTP timeouts inside it, so two processes never send the same email. Retention runs as a dry run unless `RETENTION_MODE=apply`. Queue email with `enqueueEmail` inside the same transaction as the change. One-time tokens go in `secret`, which is stored encrypted and cleared after sending, never in `params`.

**Web.** `apps/web/src` is a flat set of screen components (`Workspace.tsx` hosts navigation; `Payroll.tsx`, `Employees.tsx`, `Setup.tsx`, `Reports.tsx` and others) and one API client in `api.ts`. The setup/readiness progress shown in the UI is derived from database records, never from client state. Each file may export only components (`react-refresh/only-export-components` is a lint error); put shared constants in a separate module.

**Integrations.** No bank, ZRA, NAPSA or NHIMA system is connected. Exports are review files (FNB CSV, operator templates, working schedules) for manual submission, and the filing register records events an operator attests to. Don't add a live adapter without the provider's approved specification and credentials.

## Branching

Branches flow `feature/short-description` → `development` → `staging` → `main` (production); urgent fixes use `hotfix/*` from `main`. CI and the release workflow use these names. See [docs/production-readiness.md](docs/production-readiness.md).
