#!/usr/bin/env bash
# Checks backups are usable (ADR 0034): `check` proves WAL reaches the
# repository now; `verify` reads every backup and WAL file in the repository
# and checks its checksums. Read-only. Runs weekly from systemd.
#
# `pgbackrest verify` exits 0 even when it finds damaged files (2.60.1, seen
# in the local drill), so its own summary (`--output=text --verbose=y`) is
# read instead. Anything but a clean result fails and alerts (review finding
# OCI-02):
#   stanza: zampayroll
#   status: ok                      <- "error" when anything is wrong
#     archiveId: 18-1, total WAL checked: 3, total valid WAL: 3
#       missing: 0, checksum invalid: 0, size invalid: 0, other: 0
#     backup: 20270110-010000F, status: valid, total files checked: 973, total valid files: 973
#       missing: 0, checksum invalid: 0, size invalid: 0, other: 0
source "$(dirname "$0")/lib.sh"

output="$(mktemp)"
trap 'rm -f -- "$output"' EXIT

fail() {
  oci_alert "backup verification failed" "$1 The backups may not be restorable. See docs/backup-and-recovery.md."
  exit 1
}

oci_pgbackrest check || fail "pgBackRest check failed: WAL is not reaching the repository."
oci_pgbackrest verify --output=text --verbose=y 2>&1 | tee "$output" \
  || fail "pgBackRest verify did not complete."

problems="$(python3 - "$output" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
problems = []
statuses = re.findall(r"^status: (\S+)$", text, re.M)
if statuses != ["ok"]:
    problems.append(f"stanza status {statuses or 'missing'}")
backups = re.findall(r"backup: (\S+), status: (\S+),", text)
if not backups:
    problems.append("no backup was verified")
problems += [f"backup {label} is {status}" for label, status in backups if status != "valid"]
for checked, valid in re.findall(
    r"total (?:WAL|files) checked: (\d+), total valid (?:WAL|files): (\d+)", text
):
    if checked != valid:
        problems.append(f"{int(checked) - int(valid)} of {checked} files invalid")
for kind, count in re.findall(r"(missing|checksum invalid|size invalid|other): (\d+)", text):
    if count != "0":
        problems.append(f"{kind}: {count}")
print("; ".join(problems))
PY
)"
[[ -z "$problems" ]] || fail "pgBackRest verify found problems: $problems."

oci_mark verify
oci_log "Backup repository verified."
