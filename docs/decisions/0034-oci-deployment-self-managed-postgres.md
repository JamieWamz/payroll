# ADR 0034: One OCI ARM64 VM with self-managed PostgreSQL

- Status: Accepted (repository preparation; nothing is provisioned)
- Date: 2026-12-13
- Supersedes: the "OCI Compute + Neon" plan in DEPLOYMENT.md

## Context

The controlled launch in January 2027 runs on Oracle Cloud Infrastructure in
Johannesburg on a budget of USD 25 to 50 a month. The owner approved:

- **Production:** one VM.Standard.A1.Flex (ARM64, 2 OCPUs, 8 GB) running
  Docker Compose, with self-managed PostgreSQL.
- **Proxy and TLS:** host-level Nginx with Let's Encrypt certificates from
  Certbot.
- **Worker:** a separate background worker (ADR 0035).
- **Backups:** pgBackRest with WAL archiving and encrypted off-site copies,
  kept in Johannesburg at first, subject to legal clearance.
- **Staging:** a separate, smaller VM.
- **Storage:** separate boot and database block volumes.
- **Database exposure:** the database reachable only on an internal Docker
  network.

Neon gave point-in-time recovery, encryption and off-host copies for free.
Self-managing PostgreSQL makes those our responsibility.

## Decision

1. **Images.** Four images are published per release, built natively on
   GitHub's ARM64 runner and refused unless `linux/arm64`: `api` (also runs
   the worker), `migrate`, `web` and `postgres` (`docker/postgres/Dockerfile`:
   PostgreSQL 18.4 plus pgBackRest from PGDG). The release job runs the whole
   backup-and-recovery drill on ARM64 before pushing anything, and CI runs
   every test suite, the image builds and the browser workflow on both amd64
   and arm64.
2. **One Compose file.** `deploy/oci/compose.production.yaml` holds every
   service with no development defaults: each setting is required, so a
   missing value stops Compose before anything starts. Staging adds
   `compose.staging.yaml` and its own environment file.
3. **Networks.**
   - `database` (internal, no route out): postgres, migrate, api and worker.
   - `application`: api and web.
   - `outbound`: the worker, for SMTP.
   - `backup`: postgres, for pgBackRest to reach Object Storage.

   Only the web container publishes a port, on `127.0.0.1`, and the host
   Nginx is the only public listener (80 and 443).

4. **Storage.** PostgreSQL data and the pgBackRest spool are bind volumes on
   the database block volume (`DATA_DIR`), separate from the boot volume.
   Employee documents live in PostgreSQL (ADR 0027), so they are covered by
   the same volume and backups.
5. **Backups.**
   - **Continuous WAL archiving:** `archive_timeout` of 5 minutes, pushed
     asynchronously from a spool.
   - **Base backups:** weekly full and nightly differential, compressed and
     AES-256 encrypted by pgBackRest before they leave the VM.
   - **Logical copy:** a nightly `pg_dump`, encrypted with OpenSSL CMS to a
     recipient certificate whose private key is kept offline.
   - **Integrity:** `pgbackrest check` and `verify` run weekly.
   - **No expiry:** no backup is deleted automatically until the owner
     approves retention.
     `archive_command` is a small wrapper (`docker/postgres/zampayroll-pgbackrest.sh`)
     that fails closed: it always hands WAL to pgBackRest, except while a
     bootstrap flag exists. The first initialization creates that flag
     (otherwise it would wait on a repository that does not exist yet; the
     local drill caught this), `backup.sh init` removes it, and the health
     check alerts while it exists. A deleted or missing file therefore never
     stops archiving silently (review finding OCI-03).
   - **PostgreSQL is not PID 1.** The postgres service runs with `init: true`.
     As PID 1 the postmaster adopts pgBackRest's background archive process
     and treats its failure as a crash, restarting the database about every
     10 seconds while Object Storage is unreachable (review finding OCI-01,
     reproduced and fixed in the local drill).
6. **Restores never touch the live database.** `pitr-prepare.sh` restores
   into a new volume, on a network of its own, with `archive_mode=off`;
   switching production to a restored copy is a separate, approved step.
7. **Monitoring.** No monitoring stack is added. A five-minute systemd timer
   runs `health-check.sh`, which checks:
   - disk, memory and container health;
   - API readiness;
   - the email outbox;
   - backup age;
   - failed sign-ins;
   - error log lines.

   It alerts through a webhook or OCI Notifications, plus OCI's free
   instance metrics.

## Consequences

- Recovery point: at most 5 minutes of committed data while archiving works.
  The recovery time target is 4 hours, but it is not proven until a drill on
  the target VM records it.
- The VM is a single point of failure. Losing it means restoring from Object
  Storage onto a new VM (docs/backup-and-recovery.md).
- Backup storage grows without bound until retention is approved. The disk
  alarm and the Object Storage bill show when to decide.
- `DEPLOYMENT.md`'s Neon instructions no longer apply. The Neon role
  bootstrap (`deploy/neon/`) is kept only for reference.
