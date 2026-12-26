# Deployment

ZamPayroll is deployed to **one ARM64 Oracle Cloud VM in Johannesburg** with
Docker Compose, self-managed PostgreSQL with pgBackRest backups, a separate
background worker and host-level Nginx with Let's Encrypt (ADR 0034, ADR
0035). Nothing is provisioned yet. The earlier "OCI Compute + Neon" plan is
superseded; `deploy/neon/` is kept only for reference.

| Read                                                                           | For                                                                                                                         |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| [docs/deployment-oci.md](docs/deployment-oci.md)                               | Architecture, ARM64 compatibility, resources, cost estimate, provisioning, TLS, first start, releases, rollback, monitoring |
| [docs/backup-and-recovery.md](docs/backup-and-recovery.md)                     | Backups, RPO and RTO, key management, restores, the local drill, the drill record                                           |
| [docs/staging-environment.md](docs/staging-environment.md)                     | The staging VM and release rehearsal                                                                                        |
| [docs/operations-runbook.md](docs/operations-runbook.md)                       | Day-to-day operations: key rotation, incidents, email, worker, retention, billing, company export and closure               |
| [docs/production-security-checklist.md](docs/production-security-checklist.md) | What must be true before real data, and how every secret is handled                                                         |
| [docs/data-protection.md](docs/data-protection.md)                             | Personal data, the hosting arrangement and what counsel must confirm                                                        |

Local development is in the [README](README.md#local-development) and
[RUN.md](RUN.md).

## Environments and branches

Use `feature/*` → `development` → `staging` → `main`.

- `development` is local/integration work and uses `DEPLOYMENT_ENV=development`.
- `staging` deploys to the staging OCI VM ([docs/staging-environment.md](docs/staging-environment.md))
  and uses `DEPLOYMENT_ENV=staging`, `NODE_ENV=production`.
- `main` is the intentional production release branch for the production OCI
  VM and uses `DEPLOYMENT_ENV=production`, `NODE_ENV=production`.

Create the `development` and `staging` branches in GitHub before relying on the
workflow. CI runs on those branches, `main`, feature branches, and their pull
requests. The manual **Release images** workflow only permits `staging` or
`main`; it runs CI on amd64 and arm64, builds linux/arm64 images, runs the
backup-and-recovery drill on ARM64, and publishes immutable GHCR images, but
does not deploy a server. Apply `.github/branch-protection.json` to `development`,
`staging`, and `main` through GitHub administration.

`DEPLOYMENT_ENV` prevents accidentally running a staging/production-labelled
server with development Node settings. Production mode also rejects an HTTP
`WEB_ORIGIN` or insecure session cookies.

## Container hardening

What the development `compose.yaml` and the images do, and how each point was
checked (2026-11-30). The OCI file `deploy/oci/compose.production.yaml` applies
the same controls, with the limits in
[docs/deployment-oci.md](docs/deployment-oci.md#resource-allocation-for-8-gb-2-ocpus),
PostgreSQL on an internal network with no published port, and every setting
required. "Verified" means run on this machine; "CI" means the CI job
exercises it; "reviewed" means read only.

| Control                       | postgres                                                       | migrate                 | api                              | web                     | Checked                                                                                                              |
| ----------------------------- | -------------------------------------------------------------- | ----------------------- | -------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Non-root process              | entrypoint drops to `postgres`                                 | `USER node`             | `USER node`                      | `USER nginx`, port 8080 | reviewed (Dockerfiles)                                                                                               |
| Read-only root filesystem     | yes, tmpfs `/var/run/postgresql` and `/tmp`                    | yes, tmpfs `/tmp`       | yes, tmpfs `/tmp`                | yes, tmpfs `/tmp`       | postgres verified (fresh init, healthy, restart); others CI                                                          |
| `no-new-privileges`           | yes                                                            | yes                     | yes                              | yes                     | postgres verified; others CI                                                                                         |
| Capabilities                  | default (entrypoint needs chown/setuid)                        | all dropped             | all dropped                      | all dropped             | reviewed                                                                                                             |
| Memory / CPU / process limits | 1 GB, 2 CPUs, 200 pids                                         | 512 MB, 1 CPU, 100 pids | 768 MB, 2 CPUs, 200 pids         | 128 MB, 1 CPU, 100 pids | `docker compose config` verified; postgres limits verified with `docker inspect`; api/web CI                         |
| Health check                  | roles exist                                                    | n/a (one-shot)          | `/api/health/ready` (Dockerfile) | `/health` (Dockerfile)  | CI waits for `healthy`                                                                                               |
| Restart policy                | `unless-stopped`                                               | `no`                    | `unless-stopped`                 | `unless-stopped`        | reviewed                                                                                                             |
| Log rotation                  | json-file 5 × 10 MB                                            | same                    | same                             | same                    | postgres verified with `docker inspect`                                                                              |
| Published ports               | none in `compose.yaml`; `127.0.0.1` only in `compose.dev.yaml` | none                    | `127.0.0.1`                      | `127.0.0.1`             | `docker compose config` verified                                                                                     |
| Secrets in images             | none                                                           | none                    | none                             | none                    | reviewed: `.dockerignore` excludes `.env*` (except the example); secrets arrive as environment variables at run time |

The API limit leaves room for the main heap plus two spreadsheet parser workers
(128 MB old generation each, `import/limits.ts`). Override with
`API_MEMORY_LIMIT`, `API_CPUS`, `POSTGRES_MEMORY_LIMIT` and `POSTGRES_CPUS`.
Images were not rebuilt locally for this review (memory constraints); CI builds
and starts them on every run.

Not done, recommended before production: pin base images by digest
(`node:24.18.0-bookworm-slim@sha256:…`, `nginx:1.29.1-alpine@sha256:…`) and
renew them deliberately; scan images in the release job; keep secrets out of
the environment of `docker inspect` by using Docker secrets or a root-only env
file on the VM.

HSTS: the API sends `Strict-Transport-Security` only in staging and production
and only when `X-Forwarded-Proto` says HTTPS, which Fastify believes only with
`TRUST_PROXY=true`. Static pages come from the web Nginx, which does not send
HSTS; the host Nginx config (`deploy/oci/nginx/zampayroll.conf`) carries the
HSTS lines, commented out until HTTPS is verified. The API header baseline is
in SECURITY.md.

## People and access (before inviting staff)

- **Two-step sign-in.** Owners, Administrators, HR Managers, Payroll Managers
  and Accountants must set up an authenticator app at their first sign-in,
  because they can see pay and bank data. Tell them before inviting them.
  Managers and Employees sign in with a password; two-step is optional for
  them under **Password and sign-in**.
- **Passwords.** At least 8 characters with a letter, a number and a symbol
  (or both capital and small letters), in any script; or a passphrase of 15
  characters or more. Common words, place names and keyboard runs are refused.
- **Recovery.** Someone who loses both their phone and their recovery codes is
  reset by an operator (ADR 0030); see [runbook section 8](docs/operations-runbook.md#8-two-step-sign-in-recovery-adr-0030).

## Go-live gate

Production is published only on the owner's explicit written authorization,
after:

- every item in [docs/production-security-checklist.md](docs/production-security-checklist.md) is ticked;
- staging has rehearsed the release ([docs/staging-environment.md](docs/staging-environment.md));
- a restore drill has passed on the target VM, with its time recorded in
  [docs/backup-and-recovery.md](docs/backup-and-recovery.md);
- alarms have been tested;
- `DATA_ENCRYPTION_KEY` and the backup passphrase have offline copies;
- [docs/external-dependencies.md](docs/external-dependencies.md) has been reviewed.
