#!/usr/bin/env bash
# Runs an operator command on the VM (ADR 0034). The database is reachable
# only on the internal Docker network, so operator commands run in a one-off
# container from the deployed API image (the same version as production),
# with the operator connection passed by name from the env file, never on a
# command line.
#
#   scripts/ops/oci/operator.sh billing issue-invoice --company-code acme --period-start 2027-02-01 --operator "Name"
#   scripts/ops/oci/operator.sh workspace-access create --email owner@example.com --company-code acme --company-name "Acme" --operator "Name"
#   ZAMPAYROLL_EXPORT_DIR=/srv/zampayroll/exports \
#     scripts/ops/oci/operator.sh company-export --company-code acme --out /exports/acme --reference CASE-2027-0004
#   scripts/ops/oci/operator.sh bank-formats submissions
#
# Needs approval on production: these commands write invoices, invitations,
# shared bank formats or exports (docs/operations-runbook.md sections 8, 9, 10
# and 13).
source "$(dirname "$0")/lib.sh"

script="${1:-}"
case "$script" in
  billing | workspace-access | bank-formats | company-export) shift ;;
  *) echo "usage: operator.sh billing|workspace-access|bank-formats|company-export [options]" >&2; exit 2 ;;
esac

mounts=()
if [[ -n "${ZAMPAYROLL_EXPORT_DIR:-}" ]]; then
  install -d -m 0700 -o 1000 -g 1000 "$ZAMPAYROLL_EXPORT_DIR"
  mounts+=(-v "$ZAMPAYROLL_EXPORT_DIR:/exports")
fi

(
  oci_export_env DATABASE_MIGRATION_URL WEB_ORIGIN
  oci_compose run --rm --no-deps -T \
    -e DATABASE_MIGRATION_URL -e WEB_ORIGIN \
    "${mounts[@]}" --entrypoint node api "dist/scripts/$script.js" "$@"
)
