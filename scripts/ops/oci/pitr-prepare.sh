#!/usr/bin/env bash
# Restores a backup into a NEW, isolated PostgreSQL (ADR 0034). It never
# touches the live database or its volume:
#   - a new Docker volume <project>-<name> (refused if it already exists);
#   - its own bridge network, no published ports, not on the app networks;
#   - archive_mode=off, so the restored server can never write WAL into the
#     backup repository.
# It needs the repository settings from the env file (read here, passed to
# the container by name only).
#
#   scripts/ops/oci/pitr-prepare.sh --name drill-20270110             # latest
#   scripts/ops/oci/pitr-prepare.sh --name before-mistake \
#     --target-time '2027-01-10 14:05:00+00'                          # point in time
#
# Afterwards the restored server keeps running for inspection as container
# <project>-<name>. Switching production to it is a separate, approved step
# (docs/backup-and-recovery.md); this script never does it.
source "$(dirname "$0")/lib.sh"

name=''
target=''
while (($#)); do
  case "$1" in
    --name) name="${2:?}"; shift ;;
    --target-time) target="${2:?}"; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
[[ "$name" =~ ^[a-z0-9][a-z0-9-]{2,40}$ ]] || { echo "Give --name (lowercase, digits, dashes)." >&2; exit 2; }

image="$(oci_env_value POSTGRES_IMAGE)"
volume="$oci_project-$name"
# Its own new bridge network by default (outbound only, for WAL from Object
# Storage). The local drill passes its backup network instead.
network="${ZAMPAYROLL_RESTORE_NETWORK:-$oci_project-$name}"
container="$oci_project-$name"
pgdata=/var/lib/postgresql/18/docker

if docker volume inspect "$volume" >/dev/null 2>&1; then
  echo "Volume $volume already exists; choose another --name." >&2
  exit 1
fi

# Repository settings by name only: values are read from the env file into
# this process's environment, never printed or put on a command line.
mapfile -t repo_names < <(grep -oE '^PGBACKREST_[A-Z0-9_]+' "$oci_env_file" | sort -u)
oci_export_env "${repo_names[@]}" POSTGRES_USER POSTGRES_DB
repo_env=()
for variable in "${repo_names[@]}" PGBACKREST_PG1_USER; do repo_env+=(-e "$variable"); done
export PGBACKREST_PG1_USER="$POSTGRES_USER"

restore_type=(--type=default)
if [[ -n "$target" ]]; then
  restore_type=(--type=time "--target=$target" --target-action=promote)
fi

started=$(date +%s)
docker volume create --label zampayroll.restore=true --label zampayroll.source="$oci_project" "$volume" >/dev/null
if [[ -z "${ZAMPAYROLL_RESTORE_NETWORK:-}" ]]; then
  docker network create --label zampayroll.restore=true "$network" >/dev/null
fi
oci_log "Restoring into new volume $volume (target: ${target:-latest})."

# The restore command's arguments are passed as arguments, never pasted into
# a shell string, so a target time with spaces stays one argument.
docker run --rm --user postgres --network "$network" \
  -v "$volume:/var/lib/postgresql" "${repo_env[@]}" \
  --entrypoint bash "$image" -c '
    set -euo pipefail
    install -d -m 0700 "$1"
    shift
    exec pgbackrest "$@"' restore "$pgdata" \
  --stanza="$oci_stanza" --pg1-path="$pgdata" --archive-mode=off \
  --log-level-console=info "${restore_type[@]}" restore

docker run -d --name "$container" --user postgres --network "$network" \
  --label zampayroll.restore=true \
  -v "$volume:/var/lib/postgresql" "${repo_env[@]}" \
  "$image" postgres -c archive_mode=off -c listen_addresses='' >/dev/null

for _ in $(seq 1 360); do
  if docker exec "$container" psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc \
       'SELECT NOT pg_is_in_recovery()' 2>/dev/null | grep -q t; then
    oci_log "Restored server $container is up and promoted after $(($(date +%s) - started)) s."
    exit 0
  fi
  sleep 5
done
oci_alert "restore did not finish" "Restored server $container did not leave recovery within 30 minutes; inspect it with docker logs $container."
exit 1
