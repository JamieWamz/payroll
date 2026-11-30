# Shared helpers for scripts/ops. Source it; it never prints secrets.
# Runs commands in the Compose `postgres` container as POSTGRES_USER over the
# container's local socket, so no password or URL appears on a command line.

ops_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ops_env_file="${OPS_ENV_FILE:-$ops_root/.env}"

if [[ ! -f "$ops_env_file" ]]; then
  echo "Missing $ops_env_file (set OPS_ENV_FILE to use another file)." >&2
  exit 1
fi

ops_compose() {
  docker compose --project-directory "$ops_root" --env-file "$ops_env_file" \
    --file "$ops_root/compose.yaml" --file "$ops_root/compose.dev.yaml" "$@"
}

# Reads one variable from the env file without sourcing it into this shell.
ops_env_value() {
  (
    set -a
    # shellcheck disable=SC1090
    . "$ops_env_file"
    set +a
    printf '%s' "${!1:-}"
  )
}

# The application database: the path of DATABASE_URL, else POSTGRES_DB.
ops_main_database() {
  local url name
  url="$(ops_env_value DATABASE_URL)"
  name="${url##*/}"
  name="${name%%\?*}"
  if [[ -z "$name" ]]; then name="$(ops_env_value POSTGRES_DB)"; fi
  printf '%s' "${name:-zampayroll}"
}

ops_valid_name() {
  [[ "$1" =~ ^[a-z_][a-z0-9_]{0,62}$ ]]
}

# psql in the container: ops_psql <database> [psql args...]
ops_psql() {
  local database="$1"
  shift
  ops_compose exec -T postgres sh -c \
    'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$0" "$@"' \
    "$database" "$@"
}
