#!/bin/sh
# First initialization only (ADR 0034). In the OCI image, marks the new
# database as "archiving not switched on yet", so the temporary server the
# entrypoint runs here never waits on a backup repository that does not exist.
# `scripts/ops/oci/backup.sh init` removes the flag once the pgBackRest stanza
# exists; until then the health check alerts. Images without the archive
# wrapper (local development) are left unchanged.
set -eu
if [ -x /usr/local/bin/zampayroll-pgbackrest ]; then
  touch "$PGDATA/zampayroll-archiving-bootstrap"
fi
