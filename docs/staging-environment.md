# Staging environment

Staging is a separate, smaller OCI VM that runs exactly the production
release with synthetic data, so every release, migration and restore is
rehearsed before production (ADR 0034). **It is not provisioned yet.**
Whether it runs all the time or only around releases depends on the budget
(`deployment-oci.md`, cost estimate).

## How it differs from production

|                       | Production                                       | Staging                                                                                                                   |
| --------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| VM                    | VM.Standard.A1.Flex, 2 OCPU, 8 GB                | VM.Standard.A1.Flex, 1 OCPU, 6 GB                                                                                         |
| Compose               | `compose.production.yaml`                        | `compose.production.yaml` + `compose.staging.yaml`                                                                        |
| Env file              | `/etc/zampayroll/production.env`                 | `/etc/zampayroll/staging.env` (from `deploy/oci/staging.env.example`)                                                     |
| Project name, volumes | `zampayroll-production_*`                        | `zampayroll-staging_*`                                                                                                    |
| `DEPLOYMENT_ENV`      | `production`                                     | `staging` (same production-mode checks)                                                                                   |
| Hostname, certificate | `app.<domain>`                                   | `staging.<domain>`                                                                                                        |
| Secrets               | Production's own                                 | **All different**: database passwords, `DATA_ENCRYPTION_KEY`, repository passphrase, Object Storage key, SMTP credentials |
| Backup destination    | production bucket, path `/zampayroll/production` | **its own bucket**, path `/zampayroll/staging`                                                                            |
| Data                  | Customers'                                       | **Synthetic only**                                                                                                        |
| Memory limits         | postgres 3 GB, api 1.5 GB, worker 384 MB         | postgres 1 GB, api 768 MB, worker 256 MB                                                                                  |

## Rules

- **Never** restore a production backup, dump or export into staging, and
  never copy production's env file. Staging's credentials cannot read
  production's bucket, and the restore scripts take the repository from the
  env file in use.
- **Test data** comes from the fictional fixtures (`scripts/fixtures/`,
  `tests/e2e/helpers/seed-school.ts`) or is typed in by hand. Use
  `@example.com` addresses, so staging email can never reach a real person.
  Use a separate SMTP sandbox or a provider's test mode.
- Staging runs the same image digests that will go to production, so a
  release is tested exactly as it ships.

## Deploy (needs approval)

Follow `deployment-oci.md` steps 2 to 6 with the staging sizes and names, and
add the staging override to every Compose command:

```sh
cd /opt/zampayroll
sudo docker compose --env-file /etc/zampayroll/staging.env \
  -f deploy/oci/compose.production.yaml -f deploy/oci/compose.staging.yaml up -d --wait
sudo ZAMPAYROLL_ENV_FILE=/etc/zampayroll/staging.env scripts/ops/oci/backup.sh init
```

In the systemd units copied to staging, set
`Environment=ZAMPAYROLL_ENV_FILE=/etc/zampayroll/staging.env`.

## Release rehearsal (every release)

1. Run the release workflow from `staging`, and put the digests into
   `staging.env`.
2. `backup.sh full`, then `up -d --wait`. Migrations run against staging's
   copy of the schema.
3. Smoke test: sign in, run a payroll, import a staff list, download a
   payslip PDF and a payment file.
4. Monthly, and before a release with migrations: `restore-drill.sh`. Record
   the time in `backup-and-recovery.md`.

## Stopping staging to save money

Stop the VM from the OCI console between releases. A stopped A1 instance's
compute is not billed, but its boot and block volumes are. Its backups stay
in its bucket. Start it, wait for `up -d --wait`, and check
`/api/health/ready` before the next rehearsal.
