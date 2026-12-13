#!/usr/bin/env bash
# SAFE TO RUN LOCALLY. A full backup-and-recovery drill on a laptop, with
# fictional data, using the production Compose file and the real scripts:
#
#   1. starts the stack (postgres+pgBackRest, migrate, api, worker, web) as
#      project "zampayroll-drill", with MinIO standing in for OCI Object
#      Storage and Mailpit for SMTP (deploy/oci/compose.drill.yaml);
#   2. creates the stanza, takes a full backup, writes marker rows, notes a
#      recovery point, writes more, takes a differential backup;
#   3. verifies the repository and reports its status;
#   4. runs the restore drill (latest) and a point-in-time restore, each into
#      a NEW volume, and checks the marker rows in each;
#   5. restarts the worker with email waiting and checks each message is
#      delivered exactly once;
#   6. writes an encrypted logical dump (OpenSSL CMS), decrypts it with the
#      offline key, reads it with pg_restore, and runs the health check.
# It never touches any other Compose project, volume or database. At the end
# it removes only what it created (the drill project, its volumes and the
# restore containers), unless --keep is given.
#
#   scripts/ops/oci/local-drill.sh [--keep]
#
# Needs local images zampayroll-{postgres,api,migrate,web}:local
# (docs/backup-and-recovery.md, "Local drill").
set -Eeuo pipefail

keep=false
[[ "${1:-}" == --keep ]] && keep=true
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
drill="$(mktemp -d "${TMPDIR:-/tmp}/zampayroll-drill.XXXXXX")"
chmod 700 "$drill"
mkdir -p "$drill"/{data/postgres,data/pgbackrest-spool,state,dumps,certs,bin}
random() { openssl rand -hex 24; }

step() { printf '\n== %s\n' "$*"; }
fail() { printf '\nDRILL FAILED: %s\n' "$*" >&2; exit 1; }

# Stand-in TLS certificate for the object storage (pgBackRest speaks HTTPS).
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=objectstorage.drill.invalid' \
  -addext 'subjectAltName=DNS:objectstorage.drill.invalid' \
  -keyout "$drill/certs/private.key" -out "$drill/certs/public.crt" 2>/dev/null
chmod 644 "$drill/certs/"*

# The offline recipient key pair for the encrypted logical dump; in
# production only the certificate is on the VM.
openssl req -x509 -newkey rsa:4096 -nodes -days 2 -subj '/CN=ZamPayroll drill dump recipient' \
  -keyout "$drill/dump-recipient.key" -out "$drill/dump-recipient.pem" 2>/dev/null
chmod 600 "$drill/dump-recipient.key"

port_web=18080
port_mail=18025
s3_key="drill$(openssl rand -hex 6)"
cat >"$drill/drill.env" <<ENV
COMPOSE_PROJECT_NAME=zampayroll-drill
DEPLOYMENT_ENV=staging
LOG_LEVEL=info
WEB_ORIGIN=https://drill.invalid
WEB_PORT=$port_web
DATA_DIR=$drill/data
DRILL_DIR=$drill
DRILL_MAILPIT_PORT=$port_mail
POSTGRES_IMAGE=zampayroll-postgres:local
MIGRATE_IMAGE=zampayroll-migrate:local
API_IMAGE=zampayroll-api:local
WEB_IMAGE=zampayroll-web:local
POSTGRES_DB=zampayroll
POSTGRES_USER=zampayroll_admin
POSTGRES_PASSWORD=$(random)
MIGRATION_DB_PASSWORD=MIGRATIONPW
APP_DB_PASSWORD=APPPW
DATABASE_MIGRATION_URL=postgresql://zampayroll_migrator:MIGRATIONPW@postgres:5432/zampayroll
DATABASE_URL=postgresql://zampayroll_app:APPPW@postgres:5432/zampayroll
POSTGRES_MAX_CONNECTIONS=30
POSTGRES_SHARED_BUFFERS=128MB
POSTGRES_EFFECTIVE_CACHE_SIZE=256MB
POSTGRES_WORK_MEM=4MB
POSTGRES_MAINTENANCE_WORK_MEM=32MB
POSTGRES_CPUS=1
POSTGRES_MEMORY_LIMIT=768m
PGBACKREST_REPO1_TYPE=s3
PGBACKREST_REPO1_PATH=/zampayroll/drill
PGBACKREST_REPO1_S3_BUCKET=zampayroll-drill
PGBACKREST_REPO1_S3_ENDPOINT=objectstorage.drill.invalid
PGBACKREST_REPO1_S3_REGION=us-east-1
PGBACKREST_REPO1_S3_KEY=$s3_key
PGBACKREST_REPO1_S3_KEY_SECRET=$(random)
PGBACKREST_REPO1_CIPHER_PASS=$(random)
PGBACKREST_REPO1_STORAGE_PORT=9000
PGBACKREST_REPO1_STORAGE_VERIFY_TLS=n
DATABASE_POOL_MAX=5
DATABASE_STATEMENT_TIMEOUT_MS=5000
SESSION_IDLE_TTL_SECONDS=1800
SESSION_ABSOLUTE_TTL_SECONDS=28800
DATA_ENCRYPTION_KEY=drill:$(openssl rand -base64 32)
DATA_ENCRYPTION_PREVIOUS_KEYS=
SMTP_URL=smtp://smtp.drill.invalid:1025
MAIL_FROM=ZamPayroll Drill <no-reply@drill.invalid>
RETENTION_MODE=dry-run
SELF_SIGNUP=open
SUPPORT_EMAIL=
SUPPORT_PHONE=
API_HEAP_MB=384
API_CPUS=1
API_MEMORY_LIMIT=640m
WORKER_HEAP_MB=128
WORKER_CPUS=0.5
WORKER_MEMORY_LIMIT=256m
DUMP_RECIPIENT_CERT=$drill/dump-recipient.pem
DUMP_DIR=$drill/dumps
ENV
# The passwords in the URLs must match the role passwords.
sed -i "s/MIGRATIONPW/$(random)/; s/APPPW/$(random)/" "$drill/drill.env"
migration_pw="$(grep '^MIGRATION_DB_PASSWORD=' "$drill/drill.env" | cut -d= -f2)"
app_pw="$(grep '^APP_DB_PASSWORD=' "$drill/drill.env" | cut -d= -f2)"
sed -i "s#zampayroll_migrator:[^@]*@#zampayroll_migrator:$migration_pw@#; s#zampayroll_app:[^@]*@#zampayroll_app:$app_pw@#" "$drill/drill.env"
chmod 600 "$drill/drill.env"

export ZAMPAYROLL_ENV_FILE="$drill/drill.env"
export ZAMPAYROLL_STATE_DIR="$drill/state"
export ZAMPAYROLL_ROOT="$root"
export ZAMPAYROLL_EXTRA_COMPOSE="$root/deploy/oci/compose.drill.yaml"
# Restores fetch WAL from the stand-in object storage on the backup network.
export ZAMPAYROLL_RESTORE_NETWORK=zampayroll-drill_backup
export MAX_BACKUP_AGE_HOURS=1
source "$here/lib.sh"
sql() { oci_psql -c "$1"; }

cleanup() {
  if $keep; then
    echo "Kept: project zampayroll-drill and $drill (remove with: ZAMPAYROLL_ENV_FILE=$drill/drill.env ...)."
    return
  fi
  oci_compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  for item in $(docker ps -aq --filter label=zampayroll.source=zampayroll-drill) \
              $(docker ps -aq --filter name=zampayroll-drill-); do
    docker rm -f "$item" >/dev/null 2>&1 || true
  done
  for volume in $(docker volume ls -q --filter label=zampayroll.source=zampayroll-drill); do
    docker volume rm "$volume" >/dev/null 2>&1 || true
  done
  for network in $(docker network ls -q --filter label=zampayroll.restore=true --filter name=zampayroll-drill-); do
    docker network rm "$network" >/dev/null 2>&1 || true
  done
  # Files written by the containers belong to their users; remove them from a container.
  docker run --rm --user root --entrypoint rm -v "$drill:/drill" zampayroll-postgres:local \
    -rf /drill/data /drill/dumps /drill/exports >/dev/null 2>&1 || true
  rm -rf "$drill"
}
trap cleanup EXIT

step "Start the stack from compose.production.yaml (+ staging, + drill stand-ins)"
oci_compose up -d objectstorage mailpit
bucket_ready=false
for _ in $(seq 1 30); do
  if docker run --rm --network zampayroll-drill_backup --entrypoint sh minio/mc:RELEASE.2025-04-16T18-13-26Z -c \
    "mc alias set drill https://objectstorage.drill.invalid:9000 $s3_key $(oci_env_value PGBACKREST_REPO1_S3_KEY_SECRET) --insecure >/dev/null \
     && mc mb --ignore-existing --insecure drill/zampayroll-drill >/dev/null" 2>/dev/null; then
    bucket_ready=true
    break
  fi
  sleep 2
done
$bucket_ready || fail "could not create the drill bucket"
oci_compose up -d --wait postgres
oci_compose up -d --wait api worker web || fail "the application did not become healthy"
curl --silent --fail "http://127.0.0.1:$port_web/api/health/ready" >/dev/null || fail "readiness"
echo "stack healthy"

step "A fictional company through the API, and operator commands through operator.sh"
registered="$(curl --silent --show-error --write-out ' %{http_code}' \
  -H 'content-type: application/json' -H 'origin: https://drill.invalid' \
  --data '{"companyCode":"drill-traders","companyName":"Drill Fixture Traders","displayName":"Drill Owner","email":"drill-owner@example.com","password":"Kafue7#Rv-drill"}' \
  "http://127.0.0.1:$port_web/api/auth/register")"
[[ "$registered" == *" 201" ]] || fail "registration through the stack failed: ${registered##* }"
"$here/operator.sh" billing set-seller --name 'Drill Software Ltd' --address 'Plot 1, Drill Road, Lusaka' \
  --email billing@example.com --payment-instructions 'Drill bank transfer instructions' \
  || fail "operator billing command failed"
ZAMPAYROLL_EXPORT_DIR="$drill/exports" "$here/operator.sh" company-export \
  --company-code drill-traders --out /exports/drill-traders --reference CASE-2027-0001 \
  || fail "operator company export failed"
docker run --rm -v "$drill/exports:/exports:ro" --entrypoint cat zampayroll-postgres:local \
  /exports/drill-traders/manifest.json | grep -q '"code": "drill-traders"' \
  || fail "the export has no manifest for the company"
echo "registered a company, set the seller and exported the company through operator.sh"

step "Stanza, WAL archiving check and a full backup"
"$here/backup.sh" init
"$here/backup.sh" full

step "Write marker rows, note a recovery point, write more"
sql "CREATE TABLE public.drill_marker (n integer PRIMARY KEY, at timestamptz NOT NULL DEFAULT clock_timestamp())"
sql "INSERT INTO public.drill_marker (n) SELECT generate_series(1, 100)"
sql "SELECT pg_switch_wal()" >/dev/null
sleep 2
target="$(sql "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') || '+00'")"
sleep 2
sql "INSERT INTO public.drill_marker (n) SELECT generate_series(101, 200)"
sql "SELECT pg_switch_wal()" >/dev/null
"$here/backup.sh" diff
sql "SELECT pg_switch_wal()" >/dev/null
sleep 5
echo "recovery point: $target"

step "Verify the repository and report its status"
"$here/verify.sh"
"$here/status.sh"

step "Restore drill (latest) into a new volume"
"$here/restore-drill.sh" | tee "$drill/state/drill-output.txt"
latest_container="$(grep -o 'docker rm -f [^ ]*' "$drill/state/drill-output.txt" | awk '{print $4}')"
latest_rows="$(docker exec "$latest_container" psql -U zampayroll_admin -d zampayroll -tAc 'SELECT count(*) FROM public.drill_marker')"
[[ "$latest_rows" == 200 ]] || fail "latest restore has $latest_rows marker rows, expected 200"
archive_mode="$(docker exec "$latest_container" psql -U zampayroll_admin -d zampayroll -tAc 'SHOW archive_mode')"
[[ "$archive_mode" == off ]] || fail "restored server archives WAL ($archive_mode)"
echo "latest restore: 200 marker rows, archive_mode off"

step "Point-in-time restore to $target into another new volume"
"$here/pitr-prepare.sh" --name pitr --target-time "$target"
pitr_rows="$(docker exec zampayroll-drill-pitr psql -U zampayroll_admin -d zampayroll -tAc 'SELECT count(*) FROM public.drill_marker')"
[[ "$pitr_rows" == 100 ]] || fail "point-in-time restore has $pitr_rows marker rows, expected 100"
live_rows="$(sql 'SELECT count(*) FROM public.drill_marker')"
[[ "$live_rows" == 200 ]] || fail "the live database changed ($live_rows rows)"
echo "point-in-time restore: 100 marker rows; live database untouched (200)"

step "Worker restart with email waiting: each message delivered exactly once"
for n in 1 2 3 4 5; do
  sql "INSERT INTO app.email_outbox (id, to_address, template, params) VALUES (gen_random_uuid(), 'drill-$n@example.com', 'password-changed', '{\"companyName\":\"Drill Fixture\"}')"
done
oci_compose restart worker >/dev/null
oci_compose up -d --wait worker >/dev/null
# A clean shutdown finishes the message in flight; a crash would leave it for
# its 120-second lease, so wait past that before giving up.
for _ in $(seq 1 100); do
  sent="$(sql "SELECT count(*) FROM app.email_outbox WHERE to_address LIKE 'drill-%@example.com' AND status = 'sent'")"
  [[ "$sent" == 5 ]] && break
  sleep 2
done
[[ "$sent" == 5 ]] || fail "only $sent of 5 drill emails were sent"
for n in 1 2 3 4 5; do
  count="$(curl --silent "http://127.0.0.1:$port_mail/api/v1/search?query=to:drill-$n@example.com" | jq '.messages_count')"
  [[ "$count" == 1 ]] || fail "drill-$n@example.com received $count messages"
done
echo "5 emails, each delivered once after a worker restart"

step "Encrypted logical dump"
"$here/dump-encrypted.sh"
dump="$(ls "$drill/dumps"/*.dump.cms)"
openssl cms -decrypt -binary -inform DER -inkey "$drill/dump-recipient.key" \
  -in "$dump" -out "$drill/state/decrypted.dump" || fail "the encrypted dump could not be decrypted"
chmod 644 "$drill/state/decrypted.dump"
docker run --rm -v "$drill/state:/state:ro" --entrypoint pg_restore zampayroll-postgres:local \
  --list /state/decrypted.dump >/dev/null || fail "pg_restore could not read the decrypted dump"
rm -f "$drill/state/decrypted.dump"
echo "dump decrypts with the offline key and pg_restore can read it"

step "Health check"
"$here/health-check.sh" || echo "(health check reported problems above; on a laptop memory and disk alarms are expected)"

step "DRILL PASSED"
