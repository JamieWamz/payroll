# Deploying ZamPayroll on Oracle Cloud (OCI)

The repository is prepared for one ARM64 VM in Johannesburg running Docker
Compose with self-managed PostgreSQL (ADR 0034) and a separate background
worker (ADR 0035). **Nothing has been provisioned or deployed.** Every
command below is marked:

- **Local, safe:** a laptop with fictional data.
- **Needs approval:** run against OCI, staging or production only after the
  owner has approved that step. Provisioning costs money and production holds
  real personal data.

Related: [backup-and-recovery.md](backup-and-recovery.md),
[staging-environment.md](staging-environment.md),
[operations-runbook.md](operations-runbook.md),
[production-security-checklist.md](production-security-checklist.md).

## Architecture

```text
Internet ──443/80──> host Nginx (TLS, limits) ──127.0.0.1:8080──> web container
                                                                     │ /api
                                                                     v
                        worker ──SMTP──> mail provider              api
                          │                                          │
                          └──────── database network (internal) ─────┤
                                                                     v
                                    postgres + pgBackRest ──HTTPS──> Object Storage
                                    (block volume)                   (encrypted backups)
```

| Service    | Image                                        | Networks                               | Published        | Purpose                                           |
| ---------- | -------------------------------------------- | -------------------------------------- | ---------------- | ------------------------------------------------- |
| postgres   | `postgres` (PostgreSQL 18.4 plus pgBackRest) | database (internal), backup (outbound) | none             | Data, WAL archiving                               |
| migrate    | `migrate`                                    | database                               | none             | One-shot migrations before the API starts         |
| api        | `api`                                        | database, application                  | none             | Fastify API (`BACKGROUND_JOBS=worker`)            |
| worker     | `api` (`node dist/worker.js`)                | database, outbound                     | none             | Email outbox, outbox monitor, retention (dry run) |
| web        | `web`                                        | application                            | `127.0.0.1:8080` | React files, page headers, `/api` proxy           |
| Host Nginx | Ubuntu package                               | host                                   | 80, 443          | TLS, redirects, per-address limits                |

## ARM64 compatibility

| Item                                                                                         | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Status                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base images `node:24.18.0-bookworm-slim`, `postgres:18.4-bookworm`, `nginx:1.29.1-alpine`    | Multi-architecture manifests (linux/arm64 included)                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Declared by the publishers                                                                                                                                                          |
| `@node-rs/argon2` (native)                                                                   | `linux-arm64-gnu` package in the lockfile; the release job hashes and verifies a password inside the built ARM64 image                                                                                                                                                                                                                                                                                                                                                                                     | Checked by the release job before every publish                                                                                                                                     |
| `esbuild`, `rolldown`, `lightningcss` (native, build time only)                              | `linux-arm64` packages in the lockfile; they run during the ARM64 image builds                                                                                                                                                                                                                                                                                                                                                                                                                             | Checked when CI builds on `ubuntu-24.04-arm`                                                                                                                                        |
| `@napi-rs/canvas` (pulled in by PDF.js)                                                      | Removed from the API image; reading PDF text does not use it (ADR 0022)                                                                                                                                                                                                                                                                                                                                                                                                                                    | Not loaded on any architecture                                                                                                                                                      |
| PDF generation (`pdfkit`), PDF reading (`pdfjs-dist`), `fflate`, `saxes`, `pg`, `nodemailer` | Plain JavaScript                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | No native code                                                                                                                                                                      |
| pgBackRest 2.60.1                                                                            | PGDG publishes arm64 packages for bookworm                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Built in the ARM64 release job                                                                                                                                                      |
| Whole application on ARM64                                                                   | CI run [49088659132](https://github.com/JamieWamz/payroll/actions/runs/49088659132) (13 Dec 2026, commit `2f016dd`) on `ubuntu-24.04-arm`: format, lint, typecheck, 521 unit tests, the build, the api/migrate/web images, migrations, the PostgreSQL integration suite, the healthy Compose stack and the browser suite (18 passed, 5 opt-in skipped: sign-in, two-step, payroll calculation and finalization, Excel/Word imports, payslip and receipt PDFs, exports, leave, billing). The same on amd64. | **Proven in CI.** Not yet run: the release job (ARM64 image publish and `local-drill.sh` on ARM64, including the pgBackRest image), which runs on the first release from `staging`. |

**Testing images on ARM64 by hand** (needs an ARM64 machine, such as the
staging VM or an Apple-silicon Mac):

```sh
docker image inspect --format '{{.Os}}/{{.Architecture}}' ghcr.io/OWNER/REPO/api@sha256:...  # must say linux/arm64
scripts/ops/oci/local-drill.sh   # after tagging the four images as zampayroll-*:local
```

## Resource allocation for 8 GB (2 OCPUs)

| Container                              | Memory limit        | CPU limit | Notes                                                                                                           |
| -------------------------------------- | ------------------- | --------- | --------------------------------------------------------------------------------------------------------------- |
| postgres                               | 3 GB                | 1.5       | `shared_buffers=1GB`, `effective_cache_size=2GB`, `work_mem=16MB`, `maintenance_work_mem=256MB`, 60 connections |
| api                                    | 1.5 GB              | 2         | Node heap 1 GB, plus up to two 128 MB import workers and PDF rendering                                          |
| worker                                 | 384 MB              | 0.5       | Node heap 256 MB                                                                                                |
| web                                    | 128 MB              | 1         | Nginx serving static files                                                                                      |
| migrate                                | 512 MB              | 1         | Runs only at release                                                                                            |
| Nightly `pg_dump`                      | inside postgres     |           | Uses postgres's allowance                                                                                       |
| OS, Docker, host Nginx, systemd timers | about 1 GB reserved |           |                                                                                                                 |
| Page cache headroom                    | about 1.5 GB        |           | PostgreSQL relies on it                                                                                         |

- **CPU:** limits overlap on purpose, because the A1 OCPU is one physical
  core and the load is bursty. A payroll for 5,000 people took about 22 s on
  a developer laptop (`docs/performance.md`); measure it on the VM during
  staging.
- **When to grow:** if memory stays under 10% available or the API restarts
  on its limit, add memory first (A1 memory is cheap) before adding OCPUs.

## Monthly cost estimate (USD)

Prices come from Oracle's public price list API (`apexapps.oracle.com/pls/apex/cetools/api/v1/products/?currencyCode=USD`,
last updated 10 December 2026, retrieved 13 December 2026). Free allowances
come from Oracle's [Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
page. Johannesburg is assumed to use global pricing; **verify in the OCI cost
estimator before provisioning.** A month is 730 hours.

| Item                                  | Size                                                                    | Free allowance                                                                                                        | Price beyond it                                                                     | Estimate                                                                                                          |
| ------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Production VM, A1                     | 2 OCPU, 8 GB: 1,460 OCPU-h and 5,840 GB-h                               | Price list: first 3,000 OCPU-h and 18,000 GB-h a month. An Always Free-only tenancy gets 1,500 and 9,000 (docs page). | $0.01 per OCPU-h, $0.0015 per GB-h                                                  | **$0**                                                                                                            |
| Staging VM, A1                        | 1 OCPU, 6 GB: 730 OCPU-h and 4,380 GB-h                                 | Shares the same allowance                                                                                             | Same                                                                                | **$0** on pay-as-you-go (2,190 and 10,220 in total). About $6.90 on an Always Free-only tenancy (690 OCPU-h over) |
| Boot and block volumes                | Prod 50 GB boot + 50 GB data; staging 50 GB boot = 150 GB               | 200 GB combined (Always Free)                                                                                         | $0.0255 per GB storage + $0.0017 per VPU per GB (Balanced, 10 VPU) = $0.0425 per GB | **$0** up to 200 GB                                                                                               |
| Object Storage (backups)              | Month 1 about 10 to 30 GB (base backups, WAL, logical dumps)            | 10 GB Standard (20 GB on an Always Free-only tenancy), 50,000 requests                                                | $0.0255 per GB Standard, $0.0026 per GB Archive, $0.0034 per 10,000 requests        | **$0 to $0.60**, growing with no retention                                                                        |
| Outbound data transfer                | Well under 100 GB                                                       | 10 TB a month                                                                                                         | $0.05 per GB (Middle East and Africa)                                               | **$0**                                                                                                            |
| Monitoring, Notifications             | Instance metrics, alarms, a few emails                                  | 500 M ingestion data points; 1 M HTTPS and 1,000 email notifications                                                  | $0.0025 per M points; $0.02 per 1,000 emails                                        | **$0**                                                                                                            |
| Email (OCI Email Delivery, if chosen) | Invitations, resets, payslip notices: under 3,000 a month for the pilot | 3,000 a month                                                                                                         | $0.085 per 1,000                                                                    | **$0** at pilot scale                                                                                             |
| Domain                                | One `.com` or `.co.zm`                                                  | n/a                                                                                                                   | Registrar's price, not checked here                                                 | **About $1 to $2** (estimate; verify with the registrar)                                                          |
| **Total**                             |                                                                         |                                                                                                                       |                                                                                     | **About $1 to $3 a month**, plus staging's $6.90 if the tenancy stays Always Free-only                            |

What this means for the USD 25 to 50 budget:

- **Free-tier assumptions:**
  - The tenancy's home region must be Johannesburg, because Always Free
    compute must be in the home region. The home region is chosen at sign-up
    and cannot be changed.
  - Upgrading to pay-as-you-go keeps the free allowances and avoids the
    reclamation of idle Always Free instances (Oracle reclaims an A1 instance
    whose CPU, network and memory stay under 20% for 7 days).
- **Capacity limits:**
  - A1 capacity in Johannesburg is often unavailable ("Out of host
    capacity"). Try at quiet hours, or keep a paid shape as a fallback.
  - The 200 GB block allowance holds production and staging at the sizes
    above, but no more.
- **Costs that grow with use:** Object Storage (backups without retention),
  email volume above 3,000 a month, and outbound data.
- **Minimum viable setup:** production VM, block volume, one backup bucket,
  host Nginx, a webhook or OCI Notifications for alerts, and OCI Email
  Delivery. Staging can be started for releases and stopped in between.
- **Defer until revenue justifies it:**
  - a second backup region (USD 0.0255 per GB for the copy, plus a
    data-protection review);
  - a paid uptime monitor;
  - a managed database;
  - a load balancer;
  - a larger VM.

## Step by step

### 1. Accounts and decisions (owner)

- **OCI tenancy** with Johannesburg as the home region, upgraded to
  pay-as-you-go with a budget alarm at USD 25.
- **Domain** and DNS access.
- **SMTP provider** (OCI Email Delivery is the cheapest; verify that it is
  available in Johannesburg) with SPF, DKIM and DMARC records.
- **Legal clearance** for hosting and backups in South Africa
  (`docs/data-protection.md`). No real customer data before it.

### 2. Provision (needs approval)

- One VM.Standard.A1.Flex, 2 OCPU and 8 GB, Ubuntu 24.04 (aarch64), with a
  50 GB boot volume and a reserved public IP.
- One 50 GB block volume (Balanced), attached and mounted at `/srv/zampayroll`.
- One Object Storage bucket (Standard, private, no public access) for
  pgBackRest, and optionally one for logical dumps. Create a Customer Secret
  Key for a user that may only write those buckets.
- Network security list: allow 22 from your own IP only, and 80 and 443 from
  anywhere.

### 3. Harden the VM (needs approval)

```sh
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades nginx certbot python3 curl
sudo dpkg-reconfigure -plow unattended-upgrades
# SSH: key only, no root login
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo systemctl reload ssh
# Docker Engine and the Compose plugin from Docker's apt repository (arm64)
# https://docs.docker.com/engine/install/ubuntu/
sudo mkdir -p /srv/zampayroll/postgres /srv/zampayroll/pgbackrest-spool /srv/zampayroll/dumps /etc/zampayroll /var/www/letsencrypt
sudo chmod 700 /etc/zampayroll /srv/zampayroll/dumps
```

Ubuntu images on OCI ship an iptables ruleset. Allow 80 and 443 there too,
because the security list alone is not enough.

### 4. Code and settings (needs approval)

```sh
sudo git clone https://github.com/OWNER/REPO.git /opt/zampayroll   # tagged release
sudo cp /opt/zampayroll/deploy/oci/production.env.example /etc/zampayroll/production.env
sudo chmod 600 /etc/zampayroll/production.env
sudoedit /etc/zampayroll/production.env   # every REPLACE value; image digests from the release summary
```

Generate secrets on the VM and never paste them into chat, tickets or the
repository (`production-security-checklist.md`). Then validate:

```sh
cd /opt/zampayroll && sudo docker compose --env-file /etc/zampayroll/production.env \
  -f deploy/oci/compose.production.yaml config --quiet
```

### 5. TLS with Certbot (needs approval)

```sh
sudo cp deploy/oci/nginx/zampayroll-limits.conf /etc/nginx/conf.d/
sudo cp deploy/oci/nginx/zampayroll-acme-bootstrap.conf /etc/nginx/sites-available/zampayroll.conf
sudo sed -i 's/app.example.invalid/app.YOUR-DOMAIN/' /etc/nginx/sites-available/zampayroll.conf
sudo ln -sf /etc/nginx/sites-available/zampayroll.conf /etc/nginx/sites-enabled/ && sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/letsencrypt -d app.YOUR-DOMAIN \
  --deploy-hook 'systemctl reload nginx' --agree-tos -m ops@YOUR-DOMAIN --no-eff-email
sudo cp deploy/oci/nginx/zampayroll.conf /etc/nginx/sites-available/zampayroll.conf
sudo sed -i 's/app.example.invalid/app.YOUR-DOMAIN/g' /etc/nginx/sites-available/zampayroll.conf
sudo nginx -t && sudo systemctl reload nginx
sudo certbot renew --dry-run                       # renewal test
systemctl list-timers | grep certbot               # automatic renewal is installed by the package
```

Turn on HSTS only after every page works over HTTPS and the dry-run renewal
passes. Use `max-age=300` for a week, then a year
(`production-security-checklist.md`).

### 6. First start (needs approval)

```sh
cd /opt/zampayroll
sudo docker compose --env-file /etc/zampayroll/production.env -f deploy/oci/compose.production.yaml pull
sudo docker compose --env-file /etc/zampayroll/production.env -f deploy/oci/compose.production.yaml up -d --wait
curl -fsS https://app.YOUR-DOMAIN/api/health/ready
sudo ZAMPAYROLL_ENV_FILE=/etc/zampayroll/production.env scripts/ops/oci/backup.sh init
sudo ZAMPAYROLL_ENV_FILE=/etc/zampayroll/production.env scripts/ops/oci/backup.sh full
sudo cp deploy/oci/systemd/zampayroll-*.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now zampayroll-{backup-full,backup-diff,dump,verify,health}.timer
sudo ZAMPAYROLL_ENV_FILE=/etc/zampayroll/production.env scripts/ops/oci/restore-drill.sh
```

The migrate service runs `npm run db:migrate` once before the API starts, and
the API does not start if it fails. Record the restore drill's time in
`backup-and-recovery.md` before declaring the system recoverable.

### 7. Releases and rollback (needs approval)

1. Run the "Release images" workflow from `staging`. It runs CI on amd64 and
   arm64, builds ARM64 images, runs the local drill, and publishes the
   digests.
2. Deploy to staging (`staging-environment.md`), test, then run the workflow
   from `main` for production.
3. Back up before the release: `backup.sh full`.
4. Put the new digests into the env file, then `docker compose pull` and
   `up -d --wait`. Migrations run first.
5. **Roll back the application only:** put the previous digests back and run
   `up -d --wait`. This is only safe if the release notes say the schema is
   backward compatible.
6. **A migration ran and must be undone:** never run down migrations on
   staging or production. Release a reviewed forward fix. If data is damaged,
   follow "Point-in-time recovery" in `backup-and-recovery.md`.

### 8. Monitoring

- **Health timer:** the `zampayroll-health` timer runs `health-check.sh`
  every 5 minutes and alerts through `ALERT_WEBHOOK_URL` and/or
  `ALERT_TOPIC_OCID`. Add one of them to the env file.
- **OCI agent:** enable it on the VM for CPU, memory and disk metrics, with
  OCI alarms on CPU above 90% for 15 minutes and memory above 90%.
- **Uptime:** an OCI Health Check (or any free external monitor) polling
  `https://app.YOUR-DOMAIN/api/health/ready`.
- **What alarms:**
  - failed backups, a stale backup or a failed verification;
  - the database, API or worker unhealthy;
  - disk above 75%;
  - email failing or waiting over 15 minutes;
  - more than 50 failed sign-ins in 15 minutes;
  - more than 10 error lines in 5 minutes.
