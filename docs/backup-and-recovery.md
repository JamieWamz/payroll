# Backup and recovery

How ZamPayroll's PostgreSQL database is backed up on OCI and how it is
restored (ADR 0034). **Recovery is not proven on the target VM until a
restore drill there has passed and its time is recorded below.** Until then,
the recovery time is a target, not a fact.

Commands are marked:

- **Local, safe:** runs on a laptop with fictional data.
- **VM, needs approval:** run on staging or production by the operator, after
  the owner approves that environment.

## What is backed up, where

| Copy                | Tool                                                                                     | Schedule                                                                        | Encryption                                                                   | Where                                                     |
| ------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------- |
| WAL (every change)  | pgBackRest `archive-push`                                                                | Continuously; a segment closes at least every 5 minutes (`archive_timeout=300`) | AES-256-CBC, repository passphrase                                           | OCI Object Storage bucket, Johannesburg                   |
| Full base backup    | `scripts/ops/oci/backup.sh full`                                                         | Sundays 01:00                                                                   | Same                                                                         | Same                                                      |
| Differential backup | `backup.sh diff`                                                                         | Monday to Saturday 01:00                                                        | Same                                                                         | Same                                                      |
| Logical dump        | `scripts/ops/oci/dump-encrypted.sh`                                                      | Daily 02:30                                                                     | OpenSSL CMS (AES-256) to a recipient certificate; the private key is offline | `DUMP_DIR` on the VM, and the `DUMP_BUCKET` bucket if set |
| Integrity check     | `scripts/ops/oci/verify.sh` (`pgbackrest check` and `verify`; fails on any invalid file) | Sundays 04:00                                                                   | n/a                                                                          | n/a                                                       |

Employee documents are stored in PostgreSQL (ADR 0027), so every copy above
includes them. The schedules are systemd timers in `deploy/oci/systemd/`.

**Backup location and the law.** Johannesburg is the approved first location,
subject to legal clearance of the cross-border transfer (audit finding C4,
`docs/data-protection.md`). A second region is a later decision.

## Objectives

| Objective            | Target                           | How it is met                                                         | Status                          |
| -------------------- | -------------------------------- | --------------------------------------------------------------------- | ------------------------------- |
| Recovery point (RPO) | 5 minutes of committed data      | WAL archived at least every 5 minutes                                 | Design; measured by the drill   |
| Recovery time (RTO)  | 4 hours from decision to service | Restore onto a fresh VM from Object Storage, then switch DNS or proxy | **Not yet demonstrated on OCI** |

## Retention: nothing is deleted automatically

No `repo1-retention-*` option is set, so pgBackRest never expires backups.
Logical dumps are never deleted by script. Storage therefore grows until the
owner approves retention. The proposal:

- **pgBackRest:** `repo1-retention-full=4`, keeping about a month of point-in-time recovery.
- **Logical dumps:** 35 days on the VM; 12 monthly copies moved to Archive storage.

Turning this on is a one-line change to `deploy/oci/postgres/pgbackrest.conf`
plus an Object Storage lifecycle rule, and needs the owner's written approval.

## Key management

| Secret                                   | Purpose                                                                 | Live copy                                    | Offline copy                                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PGBACKREST_REPO1_CIPHER_PASS`           | Decrypts every pgBackRest backup and WAL file                           | `/etc/zampayroll/<env>.env` (root, mode 600) | Password manager **and** a sealed paper or USB copy kept with the owner. Losing it makes every backup unreadable. |
| Dump recipient private key               | Decrypts the logical dumps                                              | **Never on the VM**                          | Password manager and the sealed offline copy. The VM holds only the certificate (public).                         |
| `PGBACKREST_REPO1_S3_KEY`, `_KEY_SECRET` | Writes to the backup bucket                                             | Env file                                     | Recreated in the OCI console if lost; no offline copy needed                                                      |
| `DATA_ENCRYPTION_KEY`                    | Opens NRC, TPIN, bank numbers and TOTP secrets inside the restored data | Env file                                     | Password manager and sealed offline copy. A restore without it loses those fields (ADR 0029).                     |

Each environment has its own values; staging never shares a key, passphrase
or bucket with production.

## Restore procedures

### 1. Restore drill (monthly on staging; before go-live on production)

VM, needs approval:

```sh
sudo -E ZAMPAYROLL_ENV_FILE=/etc/zampayroll/production.env \
  /opt/zampayroll/scripts/ops/oci/restore-drill.sh
```

It first notes the live database's WAL position, closes that WAL segment and
waits until it is archived (it changes no data). It then restores the latest
backup into a new volume and network with archiving off. The drill passes
only if:

- the restored copy replayed WAL at least up to that position, so a gap in
  the archive or a damaged backup fails it;
- its schema version matches the live database.

It writes a report with both WAL positions and the record counts to
`/var/lib/zampayroll/restore-drill-*.txt`, alerts on any failure, and prints
the commands to remove the drill copy. Record the time it took in the table
at the end of this document.

### 2. Point-in-time recovery (a mistake at a known time)

VM, needs approval. Never restore over the live volume:

```sh
sudo -E ZAMPAYROLL_ENV_FILE=/etc/zampayroll/production.env \
  /opt/zampayroll/scripts/ops/oci/pitr-prepare.sh \
  --name before-mistake --target-time '2027-01-10 14:05:00+00'
```

The restored server runs as container `<project>-before-mistake` for
inspection. Then either:

- **Copy back what was lost** from it into production through the normal
  application paths. This is preferred; finalized payroll is never edited
  directly.
- **Switch production to it:** stop the stack, point the `postgres_data`
  volume at the restored data, and start again. This is a separate,
  owner-approved step that loses everything after the target time.

### 3. The VM is lost

1. Create a new VM and block volume from `docs/deployment-oci.md`, steps 1 to 4.
2. Copy the env file from the password manager to `/etc/zampayroll/production.env`.
3. Restore into the new data volume with `pgbackrest restore`, as in
   `pitr-prepare.sh`, but on the new VM's `DATA_DIR` with no target time.
4. Start the stack, check `/api/health/ready`, and run
   `scripts/ops/oci/status.sh`.
5. Run `backup.sh init` so the new server archives to the same repository,
   then take a full backup.
6. Point DNS at the new VM's reserved public IP (or move the reserved IP).

Expected data loss: at most 5 minutes, provided archiving was healthy before
the loss. What the health check does and does not catch:

- **Caught within 5 minutes:**
  - the backup repository unreachable or refusing the key (`status.sh`);
  - archiving not switched on (the bootstrap flag is present).
- **Caught by the nightly backup:** archiving failing while the repository
  stays readable, because the backup waits for its WAL and fails.
- **Not monitored yet:** how far archiving lags (review finding OCI-06).
  Until it is, check the archive with `scripts/ops/oci/status.sh` after any
  storage incident.

### 4. Backup storage is unavailable

- **PostgreSQL keeps running** (with `init: true` on the postgres service;
  see ADR 0034). WAL that cannot be archived waits in `pg_wal` on the data
  block volume. pgBackRest's spool holds only its status files.
- **Up to 4 GiB of waiting WAL** (`archive-push-queue-max`), nothing is lost
  and archiving catches up when the bucket returns.
- **Beyond 4 GiB,** pgBackRest drops the oldest waiting WAL to protect the
  database's disk. Point-in-time recovery has a gap until the next full
  backup, so take one (`backup.sh full`) as soon as storage returns.
- **The nightly logical dump still lands in `DUMP_DIR`**, so a recent full
  copy exists either way.
- **Alarms:** `health-check.sh` raises "backup is stale or the repository is
  not ok" at its next run, because `pgbackrest info` cannot reach the
  repository. The archiving failures also appear in the postgres container
  log.

### 5. Decrypting a logical dump (on the offline machine only)

```sh
openssl cms -decrypt -binary -inform DER -inkey dump-recipient.key \
  -in zampayroll-production-20270110T023000Z.dump.cms -out restore.dump
pg_restore --list restore.dump
```

## Local drill (safe to run on a laptop)

`scripts/ops/oci/local-drill.sh` runs everything above against fictional
data. It uses `deploy/oci/compose.production.yaml`, with MinIO standing in
for Object Storage and Mailpit for SMTP:

1. **Stack:** starts it and creates the pgBackRest stanza.
2. **Backups:** takes a full backup, writes marker rows, notes a recovery
   point, writes more, and takes a differential backup.
3. **Integrity:** verifies the repository.
4. **Restores:** restores the latest backup, then the recovery point, each
   into a new volume. It checks the marker counts, that archiving is off,
   and that the live database is untouched.
5. **Worker restart:** restarts the worker with email waiting and checks each
   message is delivered once.
6. **Logical dump:** writes and decrypts an encrypted dump.
7. **Object Storage outage:** stops the stand-in storage while writing, then
   checks the database did not restart, archive failures were counted, the
   health check alerted, and archiving caught up when storage returned.
8. **Archive gap:** switches archiving off with the bootstrap flag, checks
   the health check alerts, writes across the gap, switches it back on, and
   checks the restore drill **fails** because the restored copy stops early.
9. **Damaged backup:** changes 64 bytes of one backup file in storage and
   checks `verify.sh` fails and alerts.

Build the images first:

```sh
docker build -f docker/postgres/Dockerfile -t zampayroll-postgres:local .
docker build -f apps/api/Dockerfile --target api -t zampayroll-api:local .
docker build -f apps/api/Dockerfile --target migrate -t zampayroll-migrate:local .
docker build -f apps/web/Dockerfile --target web -t zampayroll-web:local .
scripts/ops/oci/local-drill.sh            # removes everything it created
scripts/ops/oci/local-drill.sh --keep     # leaves the drill running to inspect
```

The release workflow runs the same drill on GitHub's ARM64 runner before
publishing images.

## Drill record

| Date        | Environment                                    | Kind                                                   | Result             | Restore time                        | Notes                                                                                                                                                                                                                                                                          |
| ----------- | ---------------------------------------------- | ------------------------------------------------------ | ------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 13 Dec 2026 | Local laptop (amd64), MinIO for Object Storage | `local-drill.sh`, everything in "Local drill"          | **Passed**         | Latest: 398 s; point in time: 283 s | Restored copies had the expected rows (200 and 100), archiving off and the live database untouched. Most of each restore is pgBackRest waiting for a WAL segment that does not exist yet at the end of the archive.                                                            |
| 13 Dec 2026 | Local laptop (amd64), MinIO for Object Storage | `local-drill.sh` after the review fixes (steps 1 to 9) | **Passed**         | Latest: 170 s; point in time: 151 s | The restore drill reached the required WAL position. Storage outage: no database restarts, 11 archive failures counted, alert raised, archiving caught up. Archive gap: alert raised and the restore drill failed as intended. Damaged backup: `verify.sh` failed and alerted. |
| _pending_   | Staging (OCI ARM64)                            | `restore-drill.sh`                                     | Not run: no VM yet |                                     |                                                                                                                                                                                                                                                                                |
| _pending_   | Production (OCI ARM64)                         | `restore-drill.sh`                                     | Not run: no VM yet |                                     |                                                                                                                                                                                                                                                                                |
