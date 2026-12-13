#!/bin/sh
# archive_command wrapper for ZamPayroll (ADR 0034), called exactly like
# pgBackRest: zampayroll-pgbackrest --stanza=zampayroll archive-push %p
#
# WAL goes to pgBackRest only once `scripts/ops/oci/backup.sh init` has
# created the stanza and switched archiving on with a marker in the data
# directory. Before that (first initialization, when no base backup exists
# for WAL to apply to) WAL is accepted without archiving, so initialization
# never waits on a repository that does not exist yet.
set -eu
if [ -f "$PGDATA/zampayroll-archiving-enabled" ]; then
  exec pgbackrest "$@"
fi
exit 0
