#!/usr/bin/env bash
# Restores a backup.sh archive into a database in the Compose postgres
# container.
#
#   scripts/ops/restore.sh --file PATH --target NAME
#   scripts/ops/restore.sh --file PATH --target NAME --allow-main-database
#
# The target must be a scratch database: it is created (prepared like
# docker/postgres/init) if it does not exist, and refused if it already holds
# an `app` schema. Restoring over the application database (DATABASE_URL /
# POSTGRES_DB) is refused unless --allow-main-database is given; then the
# existing objects are dropped and replaced in one transaction. Stop the API
# first. Prints per-table row counts afterwards; prints no secrets.
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"

file=''
target=''
allow_main=false
while (($#)); do
  case "$1" in
    --file) file="${2:?}"; shift ;;
    --target) target="${2:?}"; shift ;;
    --allow-main-database) allow_main=true ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
[[ -f "$file" ]] || { echo "Backup file not found." >&2; exit 2; }
[[ -n "$target" ]] || { echo "--target is required." >&2; exit 2; }
ops_valid_name "$target" || { echo "Invalid target database name." >&2; exit 2; }

main="$(ops_main_database)"
admin_db="$(ops_env_value POSTGRES_DB)"
admin_db="${admin_db:-zampayroll}"
is_main=false
if [[ "$target" == "$main" || "$target" == "$admin_db" || "$target" == postgres || "$target" == template* ]]; then
  is_main=true
fi
if [[ "$is_main" == true && "$allow_main" != true ]]; then
  echo "Refusing to restore over the main database '$target'." >&2
  echo "Restore into a scratch database, or pass --allow-main-database after stopping the API." >&2
  exit 3
fi

exists="$(printf "SELECT count(*) FROM pg_database WHERE datname = :'db';\n" |
  ops_psql "$admin_db" -At -v db="$target")"

if [[ "$exists" == 0 ]]; then
  ops_psql "$admin_db" -q -v db="$target" <<'SQL'
SELECT format('CREATE DATABASE %I', :'db') \gexec
REVOKE CONNECT ON DATABASE :"db" FROM PUBLIC;
REVOKE TEMPORARY ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE :"db" TO zampayroll_migrator;
GRANT CONNECT ON DATABASE :"db" TO zampayroll_app;
ALTER ROLE zampayroll_migrator IN DATABASE :"db" SET search_path = app, public;
ALTER ROLE zampayroll_app IN DATABASE :"db" SET search_path = app;
\c :"db"
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SQL
  echo "Created scratch database $target."
fi

has_app="$(printf "SELECT count(*) FROM pg_namespace WHERE nspname = 'app';\n" | ops_psql "$target" -At)"
restore_args=(--exit-on-error --single-transaction --no-password)
if [[ "$has_app" != 0 ]]; then
  if [[ "$is_main" != true ]]; then
    echo "Refusing: '$target' already contains the app schema. Choose a new scratch database name." >&2
    exit 3
  fi
  restore_args+=(--clean --if-exists)
fi

ops_compose exec -T postgres sh -c \
  'db="$0"; shift; exec pg_restore -U "$POSTGRES_USER" -d "$db" "$@"' \
  "$target" "${restore_args[@]}" <"$file"
echo "Restored into $target."
"$(dirname "$0")/row-counts.sh" "$target"
