#!/bin/sh
# archive_command wrapper for ZamPayroll (ADR 0034), called exactly like
# pgBackRest: zampayroll-pgbackrest --stanza=zampayroll archive-push %p
#
# Fail closed: WAL always goes to pgBackRest, except while the bootstrap flag
# exists. That flag is created only when the database is first initialized
# (docker/postgres/init/000-archiving-bootstrap.sh), before any stanza exists
# for WAL to go to, and `scripts/ops/oci/backup.sh init` deletes it once the
# stanza is ready. A missing or deleted file therefore means "archive", never
# "skip", and the health check alerts for as long as the flag exists (review
# finding OCI-03).
set -eu
if [ -f "$PGDATA/zampayroll-archiving-bootstrap" ]; then
  echo "zampayroll: WAL archiving is not switched on yet; run scripts/ops/oci/backup.sh init" >&2
  exit 0
fi
exec pgbackrest "$@"
