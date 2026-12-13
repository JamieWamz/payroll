#!/usr/bin/env bash
# The restore drill (ADR 0034): restores the latest backup into a new,
# isolated server with pitr-prepare.sh, checks it reached the live
# database's recent state, and records how long it took (the measured
# recovery time). Run monthly on staging and before go-live on production.
#
#   scripts/ops/oci/restore-drill.sh
#
# The live database's data is never changed. The drill only notes the live
# WAL position and closes the current WAL segment (pg_switch_wal), so the
# restored copy can be required to replay at least that far. A restore that
# stops early (a gap in the archived WAL, a damaged backup) fails the drill:
# matching schema versions alone are not proof of recovery (review finding
# OCI-04).
#
# Remove the drill's container, volume and network afterwards with the
# commands it prints (that removal is a deliberate step, not automatic).
source "$(dirname "$0")/lib.sh"

name="drill-$(date -u +%Y%m%d%H%M%S)"
container="$oci_project-$name"
report="$oci_state_dir/restore-drill-$name.txt"
install -d -m 0750 "$oci_state_dir"

print_cleanup() {
  cat <<CLEANUP
When you have finished inspecting it, remove the drill (deliberate step):
  docker rm -f $container
  docker volume rm $container
  docker network rm $container
CLEANUP
}

drill_failed() {
  oci_alert "restore drill failed" "$1 Report: $report"
  print_cleanup
  exit 1
}

# The recovery point the restored copy must reach: the live WAL position now,
# in a segment that is closed and confirmed archived before the restore.
required_lsn="$(oci_psql -c 'SELECT pg_current_wal_lsn()')"
required_segment="$(oci_psql -c "SELECT pg_walfile_name('$required_lsn'::pg_lsn)")"
oci_psql -c 'SELECT pg_switch_wal()' >/dev/null
archived=false
for _ in $(seq 1 60); do
  # Only a WAL segment name counts (not a .history file), compared as text:
  # segment names sort in WAL order.
  last="$(oci_psql -c 'SELECT coalesce(last_archived_wal, $$$$) FROM pg_stat_archiver')"
  last="${last:0:24}"
  if [[ "$last" =~ ^[0-9A-F]{24}$ ]] && [[ "$last" > "$required_segment" || "$last" == "$required_segment" ]]; then
    archived=true
    break
  fi
  sleep 5
done
$archived || drill_failed "WAL segment $required_segment was not archived within 5 minutes; WAL archiving is not working."

started=$(date +%s)
"$(dirname "$0")/pitr-prepare.sh" --name "$name" \
  || drill_failed "The restore itself failed (see the output above: a damaged backup or missing WAL)."

database="$(oci_env_value POSTGRES_DB)"
user="$(oci_env_value POSTGRES_USER)"
query="SELECT (SELECT max(name) FROM zampayroll_internal.schema_migrations)
  || '|' || (SELECT count(*) FROM app.companies)
  || '|' || (SELECT count(*) FROM app.employees)
  || '|' || (SELECT count(*) FROM app.payroll_runs WHERE status = 'finalized')
  || '|' || (SELECT count(*) FROM app.billing_invoices)"
restored="$(docker exec "$container" psql -U "$user" -d "$database" -tAc "$query")"
replayed_lsn="$(docker exec "$container" psql -U "$user" -d "$database" -tAc 'SELECT pg_last_wal_replay_lsn()')"
reached="$(oci_psql -c "SELECT coalesce('$replayed_lsn'::pg_lsn >= '$required_lsn'::pg_lsn, false)" 2>/dev/null || echo f)"
live="$(oci_psql -c "$query")"
seconds=$(($(date +%s) - started))

{
  echo "drill: $name"
  echo "environment: $oci_environment"
  echo "finished: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "seconds: $seconds"
  echo "required WAL position: $required_lsn (segment $required_segment)"
  echo "replayed WAL position: ${replayed_lsn:-none}"
  echo "restored (migration|companies|employees|finalized runs|invoices): $restored"
  echo "live now (same columns):                                         $live"
} >"$report"
cat "$report"

restored_migration="${restored%%|*}"
live_migration="${live%%|*}"
[[ "$reached" == t ]] \
  || drill_failed "The restored copy stopped at ${replayed_lsn:-no WAL}, before the required position $required_lsn: data after a gap in the archived WAL was not recovered."
[[ -n "$restored_migration" && "$restored_migration" == "$live_migration" ]] \
  || drill_failed "Restored schema ($restored_migration) differs from live ($live_migration)."

oci_mark restore-drill
oci_log "Restore drill passed in $seconds s. Report: $report"
print_cleanup
