#!/usr/bin/env bash
# Fails when a runtime (non-dev) dependency has a high or critical advisory,
# and says exactly which ones. Used by CI (Dependency audit job) and by
# scripts/ci-local.sh. Reads only package-lock.json; needs no node_modules.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."

report="$(mktemp)"
trap 'rm -f -- "$report"' EXIT

if npm audit --audit-level=high --omit=dev --json >"$report" 2>/dev/null; then
  echo 'npm audit: no high or critical advisories in runtime dependencies.'
  exit 0
fi

summary="$(node --input-type=module -e '
import { readFileSync } from "node:fs";
const audit = JSON.parse(readFileSync(process.argv[1], "utf8"));
if (audit.error) {
  console.log(`npm audit could not run: ${audit.error.summary ?? audit.error.code}`);
  process.exit(0);
}
const rank = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
const lines = [];
for (const [name, entry] of Object.entries(audit.vulnerabilities ?? {})) {
  for (const via of entry.via) {
    if (typeof via === "string" || rank[via.severity] < rank.high) continue;
    lines.push(`- ${via.severity}: ${name} ${via.range} — ${via.title} (${via.url})`);
  }
  if (rank[entry.severity] >= rank.high)
    lines.push(`  fix available: ${entry.fixAvailable === false ? "no" : JSON.stringify(entry.fixAvailable)}`);
}
console.log([...new Set(lines)].join("\n") || "npm audit failed without a high advisory; rerun it to see why.");
' "$report")"

{
  echo 'npm audit gate FAILED: runtime dependencies have high or critical advisories.'
  echo "$summary"
  echo 'Fix by updating the dependency (often `npm audit fix`, a package-lock.json change), or record a reviewed exception in docs before relaxing the gate.'
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}" >&2
exit 1
