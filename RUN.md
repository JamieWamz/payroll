# Run ZamPayroll locally

## First time only

```sh
nvm use
npm ci
cp .env.example .env
```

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

## If port 3000 is already in use

Stop the previous `npm run dev` command, then run this instead:

```sh
PORT=3100 API_PROXY_TARGET=http://127.0.0.1:3100 npm run dev
```

The browser address remains <http://127.0.0.1:5173>.

## Stop the system

Press `Ctrl+C` in the terminal running `npm run dev`, then run:

```sh
npm run db:down
```

This stops PostgreSQL but keeps your local database data.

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
