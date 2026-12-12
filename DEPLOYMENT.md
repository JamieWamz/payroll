# OCI Compute + Neon deployment runbook

## Deployment architecture

ZamPayroll is deployable today as a Dockerized React/Vite web service plus a
Fastify API, with the web service proxying `/api` to the API. Its database is
PostgreSQL 18, so it is compatible with Neon PostgreSQL without an ORM or SQL
rewrite. The intended staging and production architecture is:

```text
GitHub → OCI Compute VM → Nginx → web/API containers → Neon PostgreSQL
```

The API uses the PostgreSQL `pg` driver, PostgreSQL parameter syntax, and
versioned `node-pg-migrate` migrations. Tenant isolation relies on PostgreSQL
row-level security, transaction-local settings, advisory locks, range types,
`jsonb`, and PostgreSQL functions—all supported by Neon PostgreSQL. No database
adapter, migration, or payroll business-logic change is required for Neon.

Do not use Oracle connection strings in `DATABASE_URL`; the application
intentionally accepts PostgreSQL URLs only.

## Environments and branches

Use `feature/*` → `development` → `staging` → `main`.

- `development` is local/integration work and uses `DEPLOYMENT_ENV=development`.
- `staging` deploys to an isolated staging OCI VM and Neon project/database and uses
  `DEPLOYMENT_ENV=staging`, `NODE_ENV=production`.
- `main` is the intentional production release branch, OCI VM, and Neon
  project/database and uses
  `DEPLOYMENT_ENV=production`, `NODE_ENV=production`.

Create the `development` and `staging` branches in GitHub before relying on the
workflow. CI runs on those branches, `main`, feature branches, and their pull
requests. The manual **Release images** workflow only permits `staging` or
`main`; it verifies first and publishes immutable GHCR images, but does not
deploy a server. Apply `.github/branch-protection.json` to `development`,
`staging`, and `main` through GitHub administration.

`DEPLOYMENT_ENV` prevents accidentally running a staging/production-labelled
server with development Node settings. Production mode also rejects an HTTP
`WEB_ORIGIN` or insecure session cookies.

## Local development

Use two terminals. This workflow uses a local Docker PostgreSQL database and
runs the API/Vite development servers on your host; it has no OCI dependency.

**Terminal 1 — install, configure, and start PostgreSQL**

```sh
nvm use
npm ci
cp .env.example .env
npm run db:up
docker compose --env-file .env -f compose.yaml -f compose.dev.yaml ps postgres
```

Wait until `postgres` is `healthy`. The sample `.env` values are local-only and
internally consistent, so they work for a fresh clone. If you change a local
password, update every local connection URL in `.env` that contains it.

**Terminal 1 — migrate and run the application**

```sh
npm run db:migrate
npm run dev
```

Keep that terminal open. The API is at `http://127.0.0.1:3000`; Vite is at
`http://127.0.0.1:5173` and proxies `/api` to the API.

**Terminal 2 — verify and open the application**

```sh
curl --fail http://127.0.0.1:5173/api/health/ready
```

Open <http://127.0.0.1:5173>. Stop the development servers with `Ctrl+C`, then
run `npm run db:down` to stop PostgreSQL while preserving its data volume. Run
`npm test`, `npm run lint`, `npm run typecheck`, and `npm run build` before
merging. PostgreSQL integration tests additionally need `TEST_DATABASE_URL` and
`TEST_DATABASE_MIGRATION_URL`.

Migration commands are intentionally distinct:

```sh
npm run db:migrate:create -- descriptive-name
npm run db:migrate
npm run db:migrate:down
```

Only use `db:migrate:down` against a disposable development database or during
a reviewed recovery procedure; it rolls back one migration and can be
destructive.

## Neon staging and production configuration

Do not copy `.env.example` to either environment. Create an ignored, permission
restricted environment file (or inject values from a secrets manager) per VM
and per Neon project. Create separate Neon projects for staging and production;
do not use a production branch or role for staging. Each project needs its own
database, endpoint, migration role, runtime role, and credentials.

Required application variables:

```text
DEPLOYMENT_ENV
NODE_ENV
HOST
PORT
DATABASE_URL
DATABASE_MIGRATION_URL
DATABASE_SSL
DATABASE_POOL_MAX
DATABASE_CONNECTION_TIMEOUT_MS
DATABASE_IDLE_TIMEOUT_MS
DATABASE_STATEMENT_TIMEOUT_MS
WEB_ORIGIN
SESSION_COOKIE_SECURE
SESSION_IDLE_TTL_SECONDS
SESSION_ABSOLUTE_TTL_SECONDS
TRUST_PROXY
LOG_LEVEL
```

Copy the two connection strings from the corresponding Neon project. They must
use that project's endpoint and include `sslmode=require`; set
`DATABASE_SSL=true` so the runtime verifies the server certificate. Set
`DATABASE_MIGRATION_URL` to the `zampayroll_migrator` role and `DATABASE_URL`
to the least-privileged `zampayroll_app` role. Never put either connection
string in GitHub workflow files, image layers, logs, or the frontend build.
Use Neon’s direct (non-pooled) endpoint for `DATABASE_MIGRATION_URL`; the
runtime URL may use the Neon pooled endpoint only after it has been verified
with the application’s transaction and readiness checks.

Before the first migration for each Neon project, connect with the project
owner connection string and run the supplied role bootstrap script. It creates
the two required application roles and applies the privileges expected by the
existing migrations:

```sh
psql "$NEON_OWNER_DATABASE_URL" \
  --set=ON_ERROR_STOP=1 \
  --set=migration_password="$NEON_MIGRATION_ROLE_PASSWORD" \
  --set=app_password="$NEON_APP_ROLE_PASSWORD" \
  --file deploy/neon/bootstrap-roles.sql
```

Keep these shell variables and connection strings out of shell history and CI
logs. Use the resulting role-specific Neon URLs for the two `DATABASE_*_URL`
environment variables. The bootstrap is a one-time privileged operation; do
not give the project-owner URL to the running application.

This application uses host-only cookies (`Path=/api`, `HttpOnly` for the
session, `SameSite=Strict`); no `COOKIE_DOMAIN` is needed when Nginx serves the
frontend and API under the same HTTPS origin. Set `WEB_ORIGIN` exactly to that
origin and set `SESSION_COOKIE_SECURE=true` and `TRUST_PROXY=true` in both
staging and production.

For the currently supported Docker deployment, bind the API and web services to
loopback only, run the `migrate` service once with the matching environment,
then start `api` and `web`. The supplied Compose PostgreSQL container is for
local development/CI only; in staging and production the application connects
to Neon and no database container is started or exposed. For a host-run API, run `npm run build` then
`npm start --workspace @zampayroll/api`; use a service manager such as systemd
to restart that process after crashes. Docker's `restart: unless-stopped` is
the supplied process-management mechanism for the container deployment.

Install [deploy/nginx/zampayroll.conf.example](deploy/nginx/zampayroll.conf.example)
on each OCI VM only after replacing its placeholder domain/certificate paths.
It redirects HTTP to HTTPS and proxies to the loopback-only web container. The
web container preserves the original HTTPS forwarding header to Fastify, which
allows `TRUST_PROXY=true` without downgrading the request scheme internally.

The per-address limits (sign-in, sign-up, password reset, two-step codes and
the web Nginx `/api/` limit) need the real client address. The host Nginx sets
`X-Real-IP` to the connecting address; the web container trusts that header
only from loopback and private addresses, overwrites `X-Forwarded-For` with it,
and the API trusts only its immediate private-network hop. Keep the host Nginx
in front: if the web container is ever exposed directly, clients could not
spoof an address, but every request would share the host's. Both Nginx layers
accept request bodies up to 6 MB; the API still enforces each route's own
limit (5 MB for imports and documents).

Health endpoints are unauthenticated and contain no database details:

- `GET /health` at the web proxy confirms that Nginx can serve traffic.
- `GET /api/health/live` confirms the API process is running.
- `GET /api/health/ready` checks that the configured database/schema is ready.

## Container hardening

What the Compose files and images do, and how each point was checked
(2026-11-30). "Verified" means run on this machine; "CI" means the CI job
exercises it; "reviewed" means read only.

| Control                       | postgres                                                       | migrate                 | api                              | web                     | Checked                                                                                                              |
| ----------------------------- | -------------------------------------------------------------- | ----------------------- | -------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Non-root process              | entrypoint drops to `postgres`                                 | `USER node`             | `USER node`                      | `USER nginx`, port 8080 | reviewed (Dockerfiles)                                                                                               |
| Read-only root filesystem     | yes, tmpfs `/var/run/postgresql` and `/tmp`                    | yes, tmpfs `/tmp`       | yes, tmpfs `/tmp`                | yes, tmpfs `/tmp`       | postgres verified (fresh init, healthy, restart); others CI                                                          |
| `no-new-privileges`           | yes                                                            | yes                     | yes                              | yes                     | postgres verified; others CI                                                                                         |
| Capabilities                  | default (entrypoint needs chown/setuid)                        | all dropped             | all dropped                      | all dropped             | reviewed                                                                                                             |
| Memory / CPU / process limits | 1 GB, 2 CPUs, 200 pids                                         | 512 MB, 1 CPU, 100 pids | 768 MB, 2 CPUs, 200 pids         | 128 MB, 1 CPU, 100 pids | `docker compose config` verified; postgres limits verified with `docker inspect`; api/web CI                         |
| Health check                  | roles exist                                                    | n/a (one-shot)          | `/api/health/ready` (Dockerfile) | `/health` (Dockerfile)  | CI waits for `healthy`                                                                                               |
| Restart policy                | `unless-stopped`                                               | `no`                    | `unless-stopped`                 | `unless-stopped`        | reviewed                                                                                                             |
| Log rotation                  | json-file 5 × 10 MB                                            | same                    | same                             | same                    | postgres verified with `docker inspect`                                                                              |
| Published ports               | none in `compose.yaml`; `127.0.0.1` only in `compose.dev.yaml` | none                    | `127.0.0.1`                      | `127.0.0.1`             | `docker compose config` verified                                                                                     |
| Secrets in images             | none                                                           | none                    | none                             | none                    | reviewed: `.dockerignore` excludes `.env*` (except the example); secrets arrive as environment variables at run time |

The API limit leaves room for the main heap plus two spreadsheet parser workers
(128 MB old generation each, `import/limits.ts`). Override with
`API_MEMORY_LIMIT`, `API_CPUS`, `POSTGRES_MEMORY_LIMIT` and `POSTGRES_CPUS`.
Images were not rebuilt locally for this review (memory constraints); CI builds
and starts them on every run.

Not done, recommended before production: pin base images by digest
(`node:24.18.0-bookworm-slim@sha256:…`, `nginx:1.29.1-alpine@sha256:…`) and
renew them deliberately; scan images in the release job; keep secrets out of
the environment of `docker inspect` by using Docker secrets or a root-only env
file on the VM.

HSTS: the API sends `Strict-Transport-Security` only in staging and production
and only when `X-Forwarded-Proto` says HTTPS, which Fastify believes only with
`TRUST_PROXY=true` (required above). Static pages come from the web Nginx,
which does not send HSTS; add `add_header Strict-Transport-Security
"max-age=31536000" always;` to the outer HTTPS server block if wanted for every
response. The API header baseline is in SECURITY.md.

## Deployment checklist

Before every staging or production release:

- [ ] Pull the correct `staging` or `main` commit/image digest.
- [ ] Confirm the environment has its own database and secrets.
- [ ] Confirm `DATABASE_URL` and `DATABASE_MIGRATION_URL` point to the correct
      Neon project and use TLS.
- [ ] Back up and verify the current database restore procedure.
- [ ] Run the one-off migration job with the environment's migration role.
- [ ] Build or pull the verified API and web images.
- [ ] Restart the API/web process or containers.
- [ ] Check `/health`, `/api/health/live`, and `/api/health/ready`.
- [ ] Check the HTTPS frontend, login, and an authenticated database request.
- [ ] Monitor safe stdout/stderr logs; never place credentials or payroll data
      in log commands.

Schema migrations are forward-only operationally: take a backup first and use
a reviewed forward corrective migration if an application rollback is needed.
Only roll back an image when its schema compatibility has been confirmed.

## Domain, HTTPS and email (before the first customer)

These need the owner's accounts and credentials; nothing here has been done
for a live environment yet.

1. **Domain.** Register the product domain and create `A` records for
   `app.<domain>` (production) and `staging.<domain>` pointing at each OCI VM's
   reserved public IP.
2. **HTTPS.** On each VM, Nginx terminates TLS with a Let's Encrypt
   certificate (`certbot --nginx -d app.<domain>`), redirects HTTP to HTTPS and
   renews automatically (`systemctl list-timers | grep certbot`). Set
   `WEB_ORIGIN=https://app.<domain>` and `SESSION_COOKIE_SECURE=true`; production
   refuses to start otherwise.
3. **Email.** Choose an SMTP provider that offers a Southern Africa or EU
   region (P2). Verify the sending domain with SPF, DKIM and DMARC records, then
   set `SMTP_URL` and `MAIL_FROM` as secrets. Send a password reset to a test
   account before go-live.
4. **Data encryption key.** Generate `DATA_ENCRYPTION_KEY` once per environment
   (runbook section 3) and store it in the secrets manager **and** in a
   separate offline backup. Since ADR 0029 it seals NRC, TPIN and bank account
   numbers: losing it loses them.

## People and access (before inviting staff)

- **Two-step sign-in.** Owners, Administrators, HR Managers, Payroll Managers
  and Accountants must set up an authenticator app at their first sign-in,
  because they can see pay and bank data. Tell them before inviting them.
  Managers and Employees sign in with a password; two-step is optional for
  them under **Password and sign-in**.
- **Passwords.** At least 8 characters with a letter, a number and a symbol
  (or both capital and small letters), in any script; or a passphrase of 15
  characters or more. Common words, place names and keyboard runs are refused.
- **Recovery.** Someone who loses both their phone and their recovery codes is
  reset by an operator (ADR 0030); see [runbook section 8](docs/runbook.md#8-two-step-sign-in-recovery-adr-0030).

## Uptime monitoring and error alerts

- **Uptime:** OCI Health Checks (free tier) polling
  `https://app.<domain>/api/health/ready` every minute from two vantage
  points, alarming through OCI Notifications to the owner's email and phone
  when two checks in a row fail.
- **Errors:** the API writes JSON logs (pino) with no personal data. Ship them
  with the OCI Logging agent and alarm on any `"level":50` (error) or `60`
  (fatal) line, and on `retention_failed` or `Email outbox run failed`.
- **Backups:** alarm if the nightly backup job (runbook section 1) did not
  report success by 06:00 Lusaka time.

## Rollback

1. **Application only, schema unchanged:** redeploy the previous image
   digests recorded in the Release images job summary; restart; run the health
   checks above.
2. **A migration ran:** do not run down migrations on staging or production.
   Either redeploy the previous image if the release notes say the schema is
   backward compatible, or write and release a reviewed forward corrective
   migration.
3. **Data damaged:** stop the API, restore the pre-release backup into a new
   Neon branch, verify it with the restore drill (runbook section 2), then
   switch `DATABASE_URL`. Payroll finalized after the backup must be
   re-entered from its exported records; record the incident.

## Go-live gate

Production is published only on the owner's explicit written authorization,
after: branch protection applied; staging deployed from `staging` with the
checklist above; a restore drill done on staging with the recovery time
recorded; uptime and error alarms tested; `DATA_ENCRYPTION_KEY` backed up
offline; and docs/external-dependencies.md reviewed.
