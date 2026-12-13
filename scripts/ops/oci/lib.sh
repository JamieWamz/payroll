# Shared helpers for scripts/ops/oci (ADR 0034). Source it; it never prints
# secrets. Every command runs inside the Compose containers, so no password,
# key or URL appears on a command line or in the process list.
#
# Settings (environment of the calling shell, never the repository):
#   ZAMPAYROLL_ENV_FILE  /etc/zampayroll/production.env (default) or staging.env
#   ZAMPAYROLL_ROOT      the checkout holding deploy/oci (default: this repo)
#   ZAMPAYROLL_STATE_DIR where status files go (default /var/lib/zampayroll)
set -Eeuo pipefail

oci_root="${ZAMPAYROLL_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)}"
oci_env_file="${ZAMPAYROLL_ENV_FILE:-/etc/zampayroll/production.env}"
oci_state_dir="${ZAMPAYROLL_STATE_DIR:-/var/lib/zampayroll}"
oci_stanza=zampayroll

if [[ ! -r "$oci_env_file" ]]; then
  echo "Cannot read $oci_env_file (set ZAMPAYROLL_ENV_FILE)." >&2
  exit 1
fi

# Reads one variable from the env file. The file is Docker env-file format,
# not shell (values may hold spaces and <>), so it is parsed, never sourced.
oci_env_value() {
  python3 - "$oci_env_file" "$1" <<'PY'
import sys
path, wanted = sys.argv[1], sys.argv[2]
value = ""
with open(path, encoding="utf-8") as handle:
    for line in handle:
        line = line.rstrip("\n")
        if not line or line.lstrip().startswith("#") or "=" not in line:
            continue
        key, _, raw = line.partition("=")
        if key.strip() == wanted:
            raw = raw.strip()
            if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in "'\"":
                raw = raw[1:-1]
            value = raw
sys.stdout.write(value)
PY
}

# Exports the named variables from the env file into this shell, for
# `docker ... -e NAME` (passed by name, never on a command line).
oci_export_env() {
  local name
  for name in "$@"; do
    export "$name=$(oci_env_value "$name")"
  done
}

oci_environment="$(oci_env_value DEPLOYMENT_ENV)"
oci_project="$(oci_env_value COMPOSE_PROJECT_NAME)"

oci_compose() {
  local files=(--file "$oci_root/deploy/oci/compose.production.yaml")
  if [[ "$oci_environment" == staging ]]; then
    files+=(--file "$oci_root/deploy/oci/compose.staging.yaml")
  fi
  # Local drill only (scripts/ops/oci/local-drill.sh): adds stand-in object
  # storage and an SMTP sink. Never set on a real VM.
  if [[ -n "${ZAMPAYROLL_EXTRA_COMPOSE:-}" ]]; then
    files+=(--file "$ZAMPAYROLL_EXTRA_COMPOSE")
  fi
  docker compose --project-directory "$oci_root/deploy/oci" \
    --env-file "$oci_env_file" "${files[@]}" "$@"
}

# pgBackRest inside the postgres container, as the postgres OS user.
oci_pgbackrest() {
  oci_compose exec -T --user postgres postgres pgbackrest --stanza="$oci_stanza" "$@"
}

# psql inside the postgres container over its local socket.
oci_psql() {
  oci_compose exec -T postgres sh -c \
    'exec psql --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' \
    psql "$@"
}

oci_log() { logger -t zampayroll-ops -- "$*" 2>/dev/null || true; echo "$*"; }

# Alert hook: ALERT_WEBHOOK_URL (HTTPS JSON POST) and/or ALERT_TOPIC_OCID
# (OCI Notifications through the OCI CLI with instance principal). Both are
# optional; every alert also goes to the journal (journalctl -t zampayroll-ops).
oci_alert() {
  local subject="$1" body="$2" webhook topic
  oci_log "ALERT [$oci_environment] $subject: $body"
  webhook="$(oci_env_value ALERT_WEBHOOK_URL)"
  topic="$(oci_env_value ALERT_TOPIC_OCID)"
  if [[ -n "$webhook" ]]; then
    python3 - "$webhook" "$oci_environment" "$subject" "$body" <<'PY' || true
import json, sys, urllib.request
url, env, subject, body = sys.argv[1:5]
data = json.dumps({"environment": env, "subject": subject, "text": body}).encode()
request = urllib.request.Request(url, data=data, headers={"content-type": "application/json"})
urllib.request.urlopen(request, timeout=10).read()
PY
  fi
  if [[ -n "$topic" ]] && command -v oci >/dev/null; then
    oci ons message publish --auth instance_principal --topic-id "$topic" \
      --title "ZamPayroll $oci_environment: $subject" --body "$body" >/dev/null || true
  fi
}

# Records a check's last success for the health check (and humans).
oci_mark() {
  install -d -m 0750 "$oci_state_dir"
  date -u +%Y-%m-%dT%H:%M:%SZ >"$oci_state_dir/$1.ok"
}
