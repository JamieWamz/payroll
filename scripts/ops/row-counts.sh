#!/usr/bin/env bash
# Prints exact row counts for every table in the app and zampayroll_internal
# schemas of one database, as "schema.table count". Run as POSTGRES_USER
# (superuser) so row-level security does not hide rows. Compare two databases
# with: diff <(scripts/ops/row-counts.sh a) <(scripts/ops/row-counts.sh b)
set -Eeuo pipefail
source "$(dirname "$0")/lib.sh"
database="${1:?usage: row-counts.sh DATABASE}"
ops_valid_name "$database" || { echo "Invalid database name." >&2; exit 2; }
ops_psql "$database" -At -F ' ' <<'SQL'
SELECT schemaname || '.' || tablename,
       (xpath('/row/c/text()',
              query_to_xml(format('SELECT count(*) AS c FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text::bigint
FROM pg_tables
WHERE schemaname IN ('app', 'zampayroll_internal')
ORDER BY 1;
SQL
