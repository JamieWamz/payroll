# Workstream D: platform and security

Branch `feat/platform-hardening`, Agent D, 2026-11-30.

## Status (2026-11-30, after the independent review fixes)

| #   | Deliverable                            | State                                        | Verification                                                                                                                                                                                                          |
| --- | -------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Characterization tests                 | Done (`5c4debc`)                             | Passed against the original code                                                                                                                                                                                      |
| 2   | API security headers                   | Done (`9aefb58`)                             | API 477 + web 66 tests, build, e2e payroll / employee-payslip / external-requests (7 passed, 1 skipped live-CDN); nginx `-t` syntax OK in nginx:1.29.1-alpine; inheritance fix reviewed, not run against a live Nginx |
| 3   | PII-free logging                       | Done (`3ebc93f`)                             | `log-privacy.integration.test.ts` passes; fails when the route pattern is replaced by the raw URL                                                                                                                     |
| 4   | CI audit gate + local runner           | Done (`385e11e`)                             | YAML parsed with PyYAML, Prettier; gate script run locally (fails on fast-uri as expected); `ci-local.sh` format/compose/audit stages run; not run on GitHub                                                          |
| 5   | Compose hardening                      | Done (`ad37bc8`)                             | `docker compose config` both files; postgres hardening run in a throwaway project; api/web limits only via CI                                                                                                         |
| 6   | Backup/restore + runbook, key rotation | Done (`4ec26ea`, `98f4e05`)                  | Drill below; API 480 + web 66 tests, build                                                                                                                                                                            |
| 7   | Performance baseline                   | Done (`8aa566d` script, docs/performance.md) | Full run at 300 and 2,000 employees through heavy.sh; results, limits and recommendations in docs/performance.md                                                                                                      |
| 8   | data-protection.md                     | Done (`cf266e6`)                             | Review only (docs)                                                                                                                                                                                                    |

### Review fixes (all done)

| Finding                                                        | Commit    | Verification                                                                                                                                                                                       |
| -------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci-local.sh` could report PASS after a skipped or failed step | `58396ef` | With `CI_LOCAL_ENV_FILE=/dev/null` the api stage FAILs on the missing `TEST_DATABASE_URL`; with an unreachable migration URL it FAILs at `db:migrate`                                              |
| Duplicate encryption key ids were silently ignored             | `3dfd51b` | `key-rotation.test.ts`: previous key repeating the current id, and two previous keys sharing an id, both refuse to start                                                                           |
| Neon backup example put the password on the command line       | `6730d75` | Runbook now uses a service file and a mode-600 `.pgpass`                                                                                                                                           |
| Backup check read only the TOC                                 | `13b07f7` | Full `pg_restore --file=/dev/null` read; a truncated copy fails with "end of file"                                                                                                                 |
| Nginx-generated /api error pages had no security headers       | `62a1d73` | nginx:1.29.1-alpine with a stand-in upstream: proxied 200 and a 502 each carry CSP, `X-Frame-Options`, `nosniff` and `X-Request-Id` exactly once; a test keeps the Nginx values equal to the API's |
| "A client can never choose the id" was too strong              | `5579414` | SECURITY.md and `request-id.ts` say it holds behind the bundled Nginx only                                                                                                                         |
| `.env.example` lacked `DATA_ENCRYPTION_PREVIOUS_KEYS`          | `23a9f84` | Placeholder with a comment                                                                                                                                                                         |

### Remaining

- Not yet run: full `scripts/ci-local.sh` end to end, and the e2e suites
  through the dev servers after the key-rotation and header commits (the Nginx
  change is not exercised by dev-server e2e; CI's Compose e2e covers it).

### Early performance findings (smoke runs; superseded by docs/performance.md)

- **Writes to one company are serialized.** While seeding, every concurrent
  request waited on `pg_advisory_xact_lock` (the company-level overlap lock),
  then on WAL fsync at commit. Hand entry reached about 6 to 9 requests per
  second whatever the concurrency. Each authorized request also updates its
  `sessions` row and opens the authorization transaction twice (route guard,
  then handler). So bulk entry through the forms is slow, and bulk loading
  should go through the import (250 employees committed in about 1 s).
  Proposals, all outside this workstream's scope: update `last_seen_at` only
  when it is older than about a minute, and reuse the guard's authorization
  in the handler.
- **Payroll calculation issues N+1 queries**: about 5 reads per employee in
  `preparation.ts`, then an update plus one insert per breakdown line in the
  calculate route. 260 employees: create 1.0 s, calculate 3.9 s, approve
  2.4 s, finalize 1.9 s, in one transaction each. Proposal (payroll scope, not
  done): load employments, salaries, components, details and history with
  `= ANY($1)` set queries, and write the lines with one multi-row insert.
- **Run size limit**: `POST /payroll-runs` accepts at most 1,000 employees
  (P-new-D3).
- **Import limits** (`modules/workforce/import/limits.ts`): 5 MB upload, 300
  stored rows per sheet, 250 employees per import, 5 s parse timeout, 2
  concurrent parses. A 300-row workbook previews but cannot be committed
  (`sheet-too-long`, `too-many-employees`); 250 rows: upload and preview about
  1.2 s, commit about 1.2 s.

## Decisions (with reasons)

- **Kept `@fastify/helmet` and configured it explicitly** instead of replacing
  it with a hand-written hook. It was already a runtime dependency (removing it
  is outside this workstream's file scope) and is well reviewed. The parts
  helmet cannot express (default `Cache-Control: no-store`, HSTS only in
  staging/production over HTTPS) are one `onSend` hook in
  `apps/api/src/config/security-headers.ts`.
- **API CSP is `default-src 'none'` with `frame-ancestors 'none'`.** The API
  never serves pages; downloads are fetched as blobs by the web app
  (`api.ts`), so the policy cannot break PDFs or CSVs (tested with a PDF
  download route and by the employee-payslip e2e spec).
- **HSTS without `includeSubDomains`/`preload`**: the operator knows what else
  runs under the domain. Sent only when `DEPLOYMENT_ENV` is staging/production
  and `request.protocol` is https, which needs `TRUST_PROXY=true` (already
  required by DEPLOYMENT.md).
- **Nginx `/api/` location sets `X-Request-Id`**: any `add_header` in a
  location stops inheritance of the server-level page headers, which were
  being added to API answers on top of the API's own (two conflicting
  `X-Frame-Options`: `SAMEORIGIN` from helmet's old default and `DENY`). The
  page CSP line in `default.conf` is unchanged (vite.config.ts and
  brand.test.ts read it). `font-src 'self'` was already present.
- **Request ids are random UUIDs**, not Fastify's per-process `req-N` counter:
  the id is stored in `audit_events.request_id` and `password_reset`
  functions, where a counter that restarts at 1 is ambiguous. Behind
  `TRUST_PROXY=true` the API reuses Nginx's 32-hex `$request_id` (format
  checked; a client behind the bundled Nginx can't choose the id). This is a Fastify constructor
  option in `app.ts`, slightly beyond "hooks only"; it is three lines.
- **Logs keep the route pattern, not the raw URL.** Paths contain company,
  employee and run UUIDs; with the company UUID plus audit access, an id
  identifies a person's record, and query strings carry search terms (an NRC
  search) and emails. The pattern still says which endpoint was slow or
  failing. Fastify's own "route not found" line (raw URL) is already off
  (`disableRequestLogging`). Remaining raw-URL log: Fastify's "Reply was
  already sent" warning, emitted only on a programming error.
- **`buildApp({ requestLogging })`** (default unchanged: off under
  `NODE_ENV=test`) so the privacy test can capture request lines.
- **CI: kept the existing Compose-based job** instead of rewriting it around a
  Postgres service container and dev servers. It already starts PostgreSQL 18
  with the real `docker/postgres/init` script (roles, grants), applies
  migrations, checks the latest rollback, runs every integration suite, and
  runs all Playwright specs against the built Nginx/API images, which is more
  faithful than a service container plus dev servers (and it covers the CSP
  header part of `external-requests.spec.ts`, which dev servers can't). Unit
  and web tests and the bundle budget (part of `npm run build`) were already
  in it. Added: a separate **Dependency audit** job, triggers for `develop`,
  `feat/**` and `integration/**`. `scripts/ci-local.sh` mirrors the stages
  with the dev servers. Validated with PyYAML (structure, every step has
  exactly one of `run`/`uses`) and Prettier; not run on GitHub.
- **Audit gate is red today, on purpose** (not ignored): `fast-uri` 3.1.6 and
  4.1.3, pulled in by `fastify` → `@fastify/ajv-compiler`/`ajv`/
  `fast-json-stringify`, have high advisories GHSA-qw65-cvwx-89v3 and
  GHSA-58mr-gqgx-xq4g (plus moderate/low ones). `npm audit fix` reports a fix
  within the existing ranges, i.e. a `package-lock.json`-only change, which is
  outside my file scope. Reachability is low (we validate with zod; Fastify
  schemas here don't use `format: uri`), but the lead should run
  `npm audit fix`, check the lockfile diff and make "Dependency audit" a
  required check. Because release.yml reuses ci.yml, releases are blocked
  until then.
- **Compose**: PostgreSQL read-only root filesystem and `no-new-privileges`
  verified in a throwaway project (fresh init, healthy, restart). Postgres keeps
  default capabilities because its entrypoint chowns and switches user. Resource
  limits under `deploy.resources.limits` (Compose rejects `pids_limit` plus
  `deploy` limits together). Log rotation 5 × 10 MB. API/web images were not
  rebuilt locally (memory); CI builds and health-checks them.
- **Key rotation needed code**: `createDataKeyring` already accepted previous
  keys but nothing passed them, so rotating `DATA_ENCRYPTION_KEY` would have
  broken every enrolled TOTP. Added `DATA_ENCRYPTION_PREVIOUS_KEYS`
  (comma-separated, max 5, validated) in `config/environment.ts`, passed in
  `app.ts` and `compose.yaml`, tested in `test/key-rotation.test.ts`.
  `.env.example` (outside scope) does not list it yet.
- **Backups go outside the repository** by default (`~/zampayroll-backups`),
  so a dump can never be committed; `.gitignore` untouched.

## Restore drill record

2026-11-30, local Compose PostgreSQL 18.4, database `zampayroll_ws_d`:

- `scripts/ops/backup.sh --database zampayroll_ws_d --out <scratch>/backups`:
  3 s, 423,383 bytes, 596 archive entries, file mode 600 in a 700 directory.
- Refusals: target `zampayroll_ws_d` (the DATABASE_URL database) and
  `zampayroll` (POSTGRES_DB) both exit 3 without touching anything; restoring
  again into the now non-empty scratch database also exits 3.
- `scripts/ops/restore.sh --target zampayroll_ws_drestore` (created with
  create-db.sh): 1 s, single transaction.
- `diff` of `row-counts.sh` for both databases: identical across all 40
  tables (for example 238 audit events, 16 companies, 14 employees, 6 payroll
  runs, 27 migrations).
- As `zampayroll_app` on the restored database: `app.employees` returns 0 rows
  without a tenant context (RLS intact) and `zampayroll_internal` is denied
  (grants intact). `npm run db:migrate` against it: "No migrations to run".
- The create-if-missing path of `restore.sh` was not exercised (only
  create-db.sh names were allowed here); it uses the same statements as
  create-db.sh. `--allow-main-database` was not exercised.
- `zampayroll_ws_drestore` is left in place for the lead to drop.

## Open questions

- **P-new-D1** Retention jobs (data-protection.md §5) are runtime deletes;
  ADR 0015 allows only one. Do we want an ADR for a reviewed purge function
  run by the API timer, or an operator job?
- **P-new-D2** Accountants (`reports.view`, no `employee.sensitive.view`) can
  download registers and payment files that print TPIN, NAPSA, NHIMA and bank
  account numbers. Intended?
- **P-new-D3** A payroll run accepts at most 1,000 employees and the MVP
  allows one run per period, so a company with more than 1,000 employees can't
  run payroll at all. See docs/performance.md.
- **P-new-D4** Who handles data-subject access and correction requests, and
  how does correction work for finalized (immutable) payroll?
- **P-new-D5** Breach notification duty and timeline under the Data Protection
  Act 2021 (for the lawyer).
- **P-new-D6** The outer OCI Nginx default access log records client IPs and
  full URLs (with ids). Change its format or decide its retention.

## Left undone / follow-ups

- `npm audit fix` (lockfile) and making the audit job required.
- A re-encryption job for TOTP secrets after a key rotation (today they keep
  the old key id until the user re-enrols).
- Digest-pinned base images and image scanning in the release job.
