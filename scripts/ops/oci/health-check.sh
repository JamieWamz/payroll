#!/usr/bin/env bash
# Lightweight monitoring for one VM (ADR 0034), run every 5 minutes by
# systemd. It reads only: host resources, container health, the API, the
# worker, the email outbox, backup age, sign-in failures and error lines.
# Every problem goes to the journal and the alert hook (lib.sh oci_alert).
#
#   scripts/ops/oci/health-check.sh
source "$(dirname "$0")/lib.sh"

problems=()
problem() { problems+=("$1"); }

# Disk: the boot volume and the database block volume, alarm above 75%.
data_dir="$(oci_env_value DATA_DIR)"
for mount in / "$data_dir"; do
  used=$(df --output=pcent "$mount" | tail -1 | tr -dc 0-9)
  ((used <= ${DISK_ALERT_PERCENT:-75})) || problem "disk $mount at $used%"
done

# Memory: available below 10% of total.
read -r total available < <(awk '/MemTotal/{t=$2}/MemAvailable/{a=$2}END{print t, a}' /proc/meminfo)
((available * 10 >= total)) || problem "memory available only $((available / 1024)) MB"

# Containers: running and healthy.
for service in postgres api worker web; do
  state=$(oci_compose ps --format '{{.Health}}' "$service" 2>/dev/null || true)
  [[ "$state" == healthy ]] || problem "$service is ${state:-not running}"
done

# The API through the web container, as the host Nginx reaches it.
port="$(oci_env_value WEB_PORT)"
curl --silent --fail --max-time 5 "http://127.0.0.1:$port/api/health/ready" >/dev/null \
  || problem "API readiness check failed"

# Email outbox: failures or email waiting more than 15 minutes.
outbox="$(oci_psql -c 'SELECT app.email_outbox_status()' 2>/dev/null || true)"
python3 - "$outbox" <<'PY' || problem "email outbox: $outbox"
import json, sys
status = json.loads(sys.argv[1] or "{}")
bad = status.get("failedLast24Hours", 1) > 0 or status.get("oldestWaitingSeconds", 0) > 900
sys.exit(1 if bad else 0)
PY

# WAL archiving switched on: the first-initialization flag stops archiving
# until backup.sh init removes it (docker/postgres/zampayroll-pgbackrest.sh).
if oci_compose exec -T postgres sh -c 'test -f "$PGDATA/zampayroll-archiving-bootstrap"' 2>/dev/null; then
  problem "WAL archiving is not switched on: run scripts/ops/oci/backup.sh init"
fi

# Backups: newest backup within 26 hours, stanza ok.
"$(dirname "$0")/status.sh" >/dev/null 2>&1 || problem "backup is stale or the repository is not ok (scripts/ops/oci/status.sh)"

# Sign-in failures in the last 15 minutes (possible password guessing).
failures="$(oci_psql -c "SELECT count(*) FROM app.audit_events WHERE event_type IN ('authentication.login', 'authentication.mfa-failed') AND outcome <> 'succeeded' AND occurred_at > statement_timestamp() - interval '15 minutes'" 2>/dev/null || echo 0)"
((failures <= ${SIGNIN_FAILURE_ALERT:-50})) || problem "$failures failed sign-ins in 15 minutes"

# Application errors in the last 5 minutes (pino level 50 and above).
errors=0
for service in api worker; do
  count=$(oci_compose logs --since 5m --no-color "$service" 2>/dev/null | grep -cE '"level":(50|60)' || true)
  errors=$((errors + count))
done
((errors <= ${ERROR_ALERT_COUNT:-10})) || problem "$errors error log lines in 5 minutes"

if ((${#problems[@]})); then
  oci_alert "health check" "$(printf '%s; ' "${problems[@]}")"
  exit 1
fi
oci_mark health
