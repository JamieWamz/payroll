#!/usr/bin/env bash
# Summarises the backup repository and exits non-zero when the newest backup
# is older than MAX_BACKUP_AGE_HOURS (default 26) or the stanza is not ok.
# Read-only; used by health-check.sh and by people.
#
#   scripts/ops/oci/status.sh [--json]
source "$(dirname "$0")/lib.sh"

read -r -d '' summarise <<'PY' || true
import json, sys, time
info = json.load(sys.stdin)
max_hours = float(sys.argv[1])
stanza = info[0] if info else {}
backups = stanza.get("backup", [])
archive = (stanza.get("archive") or [{}])[0]
latest = max(backups, key=lambda b: b["timestamp"]["stop"]) if backups else None
age = (time.time() - latest["timestamp"]["stop"]) / 3600 if latest else None
summary = {
    "status": stanza.get("status", {}).get("message", "missing"),
    "backups": len(backups),
    "latest": latest and {"label": latest["label"], "type": latest["type"],
                          "ageHours": round(age, 1)},
    "walMin": archive.get("min"),
    "walMax": archive.get("max"),
}
if len(sys.argv) > 2 and sys.argv[2] == "--json":
    print(json.dumps(summary))
else:
    for key, value in summary.items():
        print(f"{key}: {value}")
healthy = latest is not None and age <= max_hours and summary["status"] == "ok"
sys.exit(0 if healthy else 1)
PY

oci_pgbackrest info --output=json | python3 -c "$summarise" "${MAX_BACKUP_AGE_HOURS:-26}" "${1:-}"
