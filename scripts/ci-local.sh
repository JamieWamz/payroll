#!/usr/bin/env bash
# Runs the CI stages (.github/workflows/ci.yml) one after another on this
# machine, with one test worker, against the local database in .env.
#
#   scripts/ci-local.sh                 # every stage
#   scripts/ci-local.sh --skip-e2e      # everything but the browser tests
#   scripts/ci-local.sh --only lint     # one stage: audit format lint typecheck
#                                       # api web build compose e2e
#
# Differences from CI, on purpose: CI builds the production images and runs
# the API integration suite and Playwright against a fresh Compose stack
# (Nginx, built bundles); this script uses your migrated local database and
# the dev servers, which is lighter. The dependency audit is its own CI job;
# here it runs first and a failure is reported at the end without stopping
# the other stages. Never prints .env values.
set -Eeuo pipefail
cd "$(dirname "$0")/.."

skip_e2e=false
only=''
while (($#)); do
  case "$1" in
    --skip-e2e) skip_e2e=true ;;
    --only) only="${2:?--only needs a stage name}"; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

# CI_LOCAL_ENV_FILE picks another settings file (for example /dev/null to
# check that the database stages refuse to run without test databases).
env_file="${CI_LOCAL_ENV_FILE:-.env}"
if [[ -f "$env_file" || "$env_file" == /dev/null ]]; then
  set -a
  # shellcheck disable=SC1090
  . "$env_file"
  set +a
fi

declare -a results=()
audit_failed=false

run_stage() {
  local name="$1"
  shift
  if [[ -n "$only" && "$only" != "$name" ]]; then return 0; fi
  printf '\n==> %s\n' "$name"
  local started=$SECONDS
  if "$@"; then
    results+=("PASS  $name ($((SECONDS - started))s)")
  else
    results+=("FAIL  $name ($((SECONDS - started))s)")
    if [[ "$name" == audit ]]; then
      audit_failed=true
      return 0
    fi
    print_summary
    exit 1
  fi
}

print_summary() {
  printf '\n==> Summary\n'
  printf '%s\n' "${results[@]}"
}

require_test_database() {
  if [[ -z "${TEST_DATABASE_URL:-}" || -z "${TEST_DATABASE_MIGRATION_URL:-}" ]]; then
    echo 'TEST_DATABASE_URL and TEST_DATABASE_MIGRATION_URL must be set (see .env.example);' >&2
    echo 'without them the integration suites would silently skip.' >&2
    return 1
  fi
}

# Stage functions run inside `if`, where bash ignores `set -e`, so every
# step that can fail returns explicitly.
api_tests() {
  require_test_database || return 1
  npm run db:migrate || return 1
  npm run test --workspace @zampayroll/api -- \
    --maxWorkers=1 --testTimeout=60000 --hookTimeout=300000
}

compose_config() {
  docker compose --env-file .env --file compose.yaml config --quiet || return 1
  docker compose --env-file .env --file compose.yaml --file compose.dev.yaml config --quiet
}

e2e() {
  require_test_database || return 1
  local base="http://127.0.0.1:5173"
  if curl --silent --fail "$base/api/health/ready" >/dev/null 2>&1; then
    echo "Something already answers on $base; stop it first." >&2
    return 1
  fi
  local log
  log="$(mktemp)" || return 1
  setsid npm run dev >"$log" 2>&1 &
  local dev=$!
  # Stop the whole dev-server process group, whatever happens.
  trap 'kill -TERM -- -'"$dev"' 2>/dev/null || true' RETURN
  local ready=false
  for _ in $(seq 1 90); do
    if curl --silent --fail "$base/api/health/ready" >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 2
  done
  if [[ "$ready" != true ]]; then
    echo "Dev servers did not become ready; log: $log" >&2
    return 1
  fi
  npx playwright test --workers=1
}

run_stage audit bash scripts/ci/npm-audit-gate.sh
run_stage format npm run format:check
run_stage lint npm run lint
run_stage typecheck npm run typecheck
run_stage api api_tests
run_stage web npm run test --workspace @zampayroll/web -- --maxWorkers=1
run_stage build npm run build
run_stage compose compose_config
if [[ "$skip_e2e" != true ]]; then
  run_stage e2e e2e
fi

print_summary
if [[ "$audit_failed" == true ]]; then
  echo 'The dependency audit failed (see above); CI shows this as a red "Dependency audit" check.' >&2
  exit 1
fi
