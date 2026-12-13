#!/usr/bin/env bash
# Backs up one database from the Compose postgres container with pg_dump's
# custom format (compressed, restorable table by table with pg_restore).
#
#   scripts/ops/backup.sh [--database NAME] [--out DIR]
#
# Defaults: the database in DATABASE_URL, written to $BACKUP_DIR or
# ~/zampayroll-backups (outside the repository, so a dump can never be
# committed). The file is created mode 600 in a mode 700 directory, checked
# with pg_restore --list and a full read into /dev/null, and its SHA-256 is
# printed. No password, URL or .env value is printed. For Neon staging and
# production use the same pg_dump options with a connection service and
# password file (docs/operations-runbook.md).
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"

database=''
out="${BACKUP_DIR:-$HOME/zampayroll-backups}"
while (($#)); do
  case "$1" in
    --database) database="${2:?}"; shift ;;
    --out) out="${2:?}"; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
database="${database:-$(ops_main_database)}"
ops_valid_name "$database" || { echo "Invalid database name." >&2; exit 2; }

umask 077
mkdir -p -- "$out"
chmod 700 -- "$out"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$out/$database-$stamp.dump"
partial="$file.partial"
trap 'rm -f -- "$partial"' EXIT

ops_compose exec -T postgres sh -c \
  'exec pg_dump -U "$POSTGRES_USER" -d "$0" --format=custom --compress=6 --no-password' \
  "$database" >"$partial"

# Two checks before the file is kept: the table of contents must list
# objects, and pg_restore must read the whole archive (every data block,
# decompressed) into /dev/null, which fails on a truncated or corrupt dump.
# This proves the archive is readable, not that it restores cleanly into a
# database; that is what the restore drill (docs/operations-runbook.md) is for.
entries="$(ops_compose exec -T postgres pg_restore --list <"$partial" | grep -cv '^;' || true)"
if [[ "$entries" -lt 1 ]]; then
  echo "Backup check failed: the archive lists no objects." >&2
  exit 1
fi
if ! ops_compose exec -T postgres pg_restore --file=/dev/null <"$partial"; then
  echo "Backup check failed: pg_restore could not read the whole archive." >&2
  exit 1
fi

mv -- "$partial" "$file"
chmod 600 -- "$file"
trap - EXIT
printf 'Backup written: %s\n' "$file"
printf 'Size: %s bytes, archive entries: %s\n' "$(stat -c %s -- "$file")" "$entries"
printf 'SHA-256: %s\n' "$(sha256sum -- "$file" | cut -d' ' -f1)"
