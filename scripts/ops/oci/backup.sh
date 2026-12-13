#!/usr/bin/env bash
# Takes a pgBackRest backup of the running database (ADR 0034).
#
#   scripts/ops/oci/backup.sh init           # once: create the stanza, check WAL archiving
#   scripts/ops/oci/backup.sh full|diff|incr # a backup; systemd timers run full weekly, diff nightly
#
# Production approval needed: run on the VM as the operator. Safe: it only
# adds to the encrypted repository; it never expires or deletes backups
# (no retention is configured, docs/backup-and-recovery.md).
source "$(dirname "$0")/lib.sh"

kind="${1:?usage: backup.sh init|full|diff|incr}"
case "$kind" in
  init)
    oci_pgbackrest stanza-create
    # Switch WAL archiving on by removing the first-initialization flag
    # (docker/postgres/zampayroll-pgbackrest.sh), then prove it.
    oci_compose exec -T --user postgres postgres sh -c 'rm -f "$PGDATA/zampayroll-archiving-bootstrap"'
    oci_pgbackrest check
    oci_log "pgBackRest stanza ready and WAL archiving checked."
    ;;
  full | diff | incr)
    started=$(date +%s)
    if oci_pgbackrest --type="$kind" backup; then
      oci_mark "backup-$kind"
      oci_mark backup
      oci_log "Backup ($kind) finished in $(($(date +%s) - started)) s."
    else
      oci_alert "backup failed" "pgBackRest $kind backup failed; see journalctl -t zampayroll-ops and the postgres container log."
      exit 1
    fi
    ;;
  *) echo "usage: backup.sh init|full|diff|incr" >&2; exit 2 ;;
esac
