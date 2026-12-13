#!/usr/bin/env bash
# Checks backups are usable (ADR 0034): `check` proves WAL reaches the
# repository now; `verify` reads every backup and WAL file in the repository
# and checks its checksums. Read-only. Runs weekly from systemd.
source "$(dirname "$0")/lib.sh"

if oci_pgbackrest check && oci_pgbackrest verify; then
  oci_mark verify
  oci_log "Backup repository verified."
else
  oci_alert "backup verification failed" "pgBackRest check or verify failed; the backups may not be restorable. See docs/backup-and-recovery.md."
  exit 1
fi
