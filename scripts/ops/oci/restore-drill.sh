#!/usr/bin/env bash
# The restore drill (ADR 0034): restores the latest backup into a new,
# isolated server with pitr-prepare.sh, then checks it against the live one
# and records how long it took (the measured recovery time). Read-only for
# the live database. Run monthly on staging and before go-live on production.
#
#   scripts/ops/oci/restore-drill.sh
#
# Remove the drill's container, volume and network afterwards with the
# commands it prints (that removal is a deliberate step, not automatic).
source "$(dirname "$0")/lib.sh"

name="drill-$(date -u +%Y%m%d%H%M)"
container="$oci_project-$name"
started=$(date +%s)
"$(dirname "$0")/pitr-prepare.sh" --name "$name"

database="$(oci_env_value POSTGRES_DB)"
user="$(oci_env_value POSTGRES_USER)"
query="SELECT (SELECT max(name) FROM zampayroll_internal.schema_migrations)
  || '|' || (SELECT count(*) FROM app.companies)
  || '|' || (SELECT count(*) FROM app.employees)
  || '|' || (SELECT count(*) FROM app.payroll_runs WHERE status = 'finalized')
  || '|' || (SELECT count(*) FROM app.billing_invoices)"
restored="$(docker exec "$container" psql -U "$user" -d "$database" -tAc "$query")"
live="$(oci_psql -c "$query")"
seconds=$(($(date +%s) - started))

report="$oci_state_dir/restore-drill-$name.txt"
install -d -m 0750 "$oci_state_dir"
{
  echo "drill: $name"
  echo "environment: $oci_environment"
  echo "finished: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "seconds: $seconds"
  echo "restored (migration|companies|employees|finalized runs|invoices): $restored"
  echo "live now (same columns):                                         $live"
} >"$report"
cat "$report"

restored_migration="${restored%%|*}"
live_migration="${live%%|*}"
if [[ -n "$restored_migration" && "$restored_migration" == "$live_migration" ]]; then
  oci_mark restore-drill
  oci_log "Restore drill passed in $seconds s. Report: $report"
else
  oci_alert "restore drill failed" "Restored schema ($restored_migration) differs from live ($live_migration). Report: $report"
  exit 1
fi
cat <<CLEANUP
When you have finished inspecting it, remove the drill (deliberate step):
  docker rm -f $container
  docker volume rm $container
  docker network rm $container
CLEANUP
