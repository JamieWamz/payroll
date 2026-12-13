# Run ZamPayroll locally

## First time only

```sh
nvm use
npm ci
cp .env.example .env && chmod 600 .env
```

Then open `.env` and replace each `..._change_me` password: in the three
`*_PASSWORD` lines and in the database URLs that repeat them.

### Ports

Every port comes from `.env`; the API and the browser's `/api` proxy both
read it. The defaults are 3000 (API), 5173 (browser) and 5432 (PostgreSQL).
If another program already uses one, change it in `.env`. For example, on a
machine where 3000 and 5432 are taken:

```sh
PORT=3100
API_PORT=3100
API_PROXY_TARGET=http://127.0.0.1:3100
POSTGRES_PORT=55433   # use the same port in every database URL too
```

`PORT`, `API_PORT` and `API_PROXY_TARGET` must name the same port.

## Start the system

Open two terminals in the repository root.

**Terminal 1 — start the database and application**

```sh
npm run db:up
npm run db:migrate
npm run dev
```

Open <http://127.0.0.1:5173> in your browser.

## Check that it is ready

In Terminal 2:

```sh
curl --fail http://127.0.0.1:5173/api/health/ready
```

It is ready when the response includes `"status":"ready"`.

## After pulling new work

```sh
npm ci
npm run db:migrate
```

New dependencies or database changes are the usual reason the API stops at
start-up.

## Stop the system

Press `Ctrl+C` in the terminal running `npm run dev`, then run:

```sh
npm run db:down
```

This stops PostgreSQL but keeps your local database data.

## If it does not start

- **The page loads but sign-in fails, or the ready check prints "Upgrade
  Required".** The browser's `/api` proxy is reaching another program.
  Make `API_PROXY_TARGET` in `.env` use the API's `PORT`.
- **"password authentication failed".** The database keeps the passwords
  from its very first start. Editing them in `.env` later does not change
  them in the database; put the original passwords back in `.env`.
- **"Some emails could not be sent yet" every few seconds.** Emails queued
  by automated test runs against the same database cannot be read by your
  server. They are fictional, nothing is sent, and the warnings stop when
  their retries run out.

## Run the CI checks locally

`.github/workflows/ci.yml` has two jobs:

- **Dependency audit** runs `scripts/ci/npm-audit-gate.sh`, which fails on any
  high or critical advisory in runtime dependencies
  (`npm audit --audit-level=high --omit=dev`) and lists each advisory with its
  link in the job summary. It is a separate check so a new advisory is visible
  on its own without hiding the build result.
- **Verify and smoke test** (the required status check) runs format, lint,
  typecheck, the unit tests of both workspaces, the build (which enforces the
  bundle budget in `scripts/check-bundle-size.mjs`), Compose validation, builds
  the production images, starts PostgreSQL 18 from `compose.yaml` (initialised
  by `docker/postgres/init`, so roles and grants match production), applies
  the migrations, rolls the latest back and forward, runs the full API suite
  including every `*.integration.test.ts` against that database, starts the
  built API and Nginx web containers, checks their health, and runs every
  Playwright spec (Chromium, including `external-requests.spec.ts`, which then
  also checks Nginx's Content-Security-Policy header).

`scripts/ci-local.sh` runs the same stages one after another on your machine
with one test worker, using your migrated local database and the dev servers
instead of built images:

```sh
scripts/ci-local.sh              # audit, format, lint, typecheck, api, web, build, compose, e2e
scripts/ci-local.sh --skip-e2e   # without the browser tests
scripts/ci-local.sh --only api   # one stage
```

It loads `.env` itself and needs `TEST_DATABASE_URL` and
`TEST_DATABASE_MIGRATION_URL` (the integration suites would otherwise skip
silently, so the script refuses). The e2e stage starts `npm run dev`, waits
for `/api/health/ready` and stops the servers afterwards; stop your own
`npm run dev` first. A failed audit is reported at the end without stopping
the other stages.
