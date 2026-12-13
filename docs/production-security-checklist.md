# Production security checklist

Tick every item before real customer data is loaded. Items marked
**(owner)** need the owner or a lawyer; the rest are engineering.

## Before launch

- [ ] **(owner)** Data Protection Commissioner registration, privacy notice,
      customer data-processing terms and the South Africa hosting basis
      settled (`data-protection.md`). No real customer data before this.
- [ ] Branch protection on `main`, `staging` and `development`. Production
      images are built only by the release workflow from protected branches.
- [ ] GitHub environments `staging` and `production` with a required reviewer
      and a deployment-branch rule (`production-readiness.md`). The release
      workflow refuses to publish without them.
- [ ] The health check shows no "WAL archiving is not switched on" alert
      after `backup.sh init`.
- [ ] `SELF_SIGNUP=invitation-only` in production. Workspaces come from
      operator invitations only.
- [ ] `RETENTION_MODE=dry-run` until the owner approves retention periods.
- [ ] Every secret below generated on the VM, stored only in the env file
      (root, mode 600) and the password manager, with the offline copy done.
- [ ] SSH key-only, no root login, port 22 open to the operator's address only.
- [ ] Unattended security upgrades on. The Docker and Nginx packages come
      from their official repositories.
- [ ] `nginx -t` passes. HTTP redirects to HTTPS, and `certbot renew --dry-run`
      passes.
- [ ] HSTS turned on only after the two items above: `max-age=300` for a
      week, then `max-age=31536000`.
- [ ] `docker compose config` passes. PostgreSQL has no published port
      (`ss -tlnp` shows only 22, 80, 443 and 127.0.0.1:8080).
- [ ] Backups initialized, first full backup taken, and `verify.sh` passes.
      **A restore drill on this VM passed**, with its time recorded.
- [ ] Health timer running and a test alert received through the alert hook.
- [ ] SPF, DKIM and DMARC published for the mail domain, and a password-reset
      email received.
- [ ] Owners, Administrators, HR Managers, Payroll Managers and Accountants
      enrol in two-step sign-in at first sign-in (enforced by the app).
- [ ] Support email set (`SUPPORT_EMAIL`) and monitored.

## Secrets: what, where, how

| Secret                                                          | Generate (on the VM)                                                                                                                                               | Live location                                | Offline recovery copy                                            | Rotation                                                                                                      |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`, `MIGRATION_DB_PASSWORD`, `APP_DB_PASSWORD` | `openssl rand -base64 33`                                                                                                                                          | env file                                     | Password manager                                                 | `operations-runbook.md`, "Rotating database role passwords". Editing the env file alone does not rotate them. |
| `DATA_ENCRYPTION_KEY`                                           | `printf 'k2027a:%s' "$(openssl rand -base64 32)"`                                                                                                                  | env file                                     | Password manager **and** sealed offline copy                     | Add the old key to `DATA_ENCRYPTION_PREVIOUS_KEYS` (runbook section 3)                                        |
| `PGBACKREST_REPO1_CIPHER_PASS`                                  | `openssl rand -base64 48`                                                                                                                                          | env file                                     | Password manager **and** sealed offline copy                     | Never in place: a new repository with a new passphrase, keeping the old until it expires                      |
| Object Storage Customer Secret Key                              | OCI console, for a user limited to the backup bucket                                                                                                               | env file                                     | Not needed (recreate)                                            | Yearly, or at once if exposed                                                                                 |
| Dump recipient key pair                                         | `openssl req -x509 -newkey rsa:4096 -nodes -days 3650 -subj '/CN=ZamPayroll dumps' -keyout dump-recipient.key -out dump-recipient.pem`, **on the offline machine** | Only `dump-recipient.pem` (public) on the VM | `dump-recipient.key` in the password manager and the sealed copy | Before the certificate expires                                                                                |
| `SMTP_URL` credentials                                          | The provider's console                                                                                                                                             | env file                                     | Password manager                                                 | When staff change, or yearly                                                                                  |
| OCI API keys for people                                         | OCI console                                                                                                                                                        | The operator's laptop only                   | Not needed                                                       | 90 days                                                                                                       |
| Session and CSRF tokens                                         | Random per sign-in, digests stored                                                                                                                                 | Database                                     | n/a                                                              | Expire on their own                                                                                           |

Rules:

- Never commit an env file, paste a secret into chat, email or a ticket, or
  put one on a command line, where it would be visible in `ps`. The scripts
  read values from the env file inside the process.
- The sealed offline copy (paper in an envelope, or an encrypted USB key)
  holds `DATA_ENCRYPTION_KEY`, `PGBACKREST_REPO1_CIPHER_PASS` and the dump
  private key. Keep it with the owner, away from the laptop that holds the
  password manager. Without the first two, backups cannot be read.
- Staging and production never share a value.

## What Nginx does not cover

Nginx limits requests per address and terminates TLS. It does not replace
the application's own controls:

- per-route and per-account limits, plus per-session limits on downloads;
- CSRF and session expiry;
- role permissions and two-step sign-in;
- tenant isolation in three layers;
- audit logging.

The same holds for any CDN placed in front later.
