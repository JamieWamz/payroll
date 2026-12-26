# Operations runbook

For the person operating a ZamPayroll deployment. It covers backups and
restores, key and password rotation, incident steps, stuck email and logs.
Deployment itself is in [DEPLOYMENT.md](../DEPLOYMENT.md); what personal data
exists and where is in [data-protection.md](data-protection.md).

Never paste a connection string, password, key or token into a ticket, chat or
shell history. The scripts below print none.

**On the OCI VM (ADR 0034)**, backups, restores and drills use pgBackRest and
`scripts/ops/oci/`: see [backup-and-recovery.md](backup-and-recovery.md), and
[deployment-oci.md](deployment-oci.md) for deploying, releasing and rolling
back. Sections 1 and 2 below cover the local Compose stack. Their Neon
instructions are superseded by ADR 0034.

**Operator commands on OCI.** The database is reachable only inside Docker's
internal network, so on the VM run the operator commands in this runbook
through `scripts/ops/oci/operator.sh`, which knows them as `workspace-access`,
`billing`, `bank-formats` and `company-export`. It uses a one-off container
from the deployed API image, for example:
`sudo ZAMPAYROLL_ENV_FILE=/etc/zampayroll/production.env scripts/ops/oci/operator.sh billing issue-invoice ...`

## 1. Backups

### Local or Compose PostgreSQL

```sh
scripts/ops/backup.sh                       # database in DATABASE_URL
scripts/ops/backup.sh --database zampayroll --out /secure/backups
```

The script runs `pg_dump --format=custom` inside the Compose `postgres`
container as `POSTGRES_USER` over the container's local socket, so no password
travels on a command line. It writes `<database>-<UTC time>.dump` with mode
600 in a mode 700 directory (default `~/zampayroll-backups`, outside the
repository so a dump can never be committed), checks the archive with
`pg_restore --list`, and prints its size and SHA-256. A backup contains every
table, including password verifiers, encrypted TOTP secrets and employee
NRC/TPIN/bank details: treat it as the most sensitive file you hold.

### Neon staging and production

Neon keeps its own point-in-time history (check the plan's retention window);
that protects against operator mistakes but lives in the same provider. Also
take a logical backup to storage you control, from a machine that is allowed
to reach Neon, with the migration role (it owns the schema):

Keep the password out of the command line (where `ps` and
`/proc/<pid>/cmdline` show it to every local user) by giving `pg_dump` a
connection service plus a password file, both readable only by the backup
account:

```ini
# ~/.pg_service.conf (mode 600): no password here
[zampayroll-production]
host=<neon-endpoint-host>
port=5432
dbname=<database>
user=zampayroll_migrator
sslmode=verify-full
```

```text
# ~/.pgpass (mode 600): host:port:database:user:password
<neon-endpoint-host>:5432:<database>:zampayroll_migrator:<password from the secrets store>
```

```sh
umask 077
pg_dump --format=custom --compress=6 --no-password \
  --file "zampayroll-$(date -u +%Y%m%dT%H%M%SZ).dump" \
  "service=zampayroll-production"
```

`PGSERVICEFILE` and `PGPASSFILE` can point to other paths, for example a
root-only secrets mount. `sslmode=verify-full` needs the system CA bundle
(`sslrootcert=system` on libpq 16 or later). Use a `pg_dump` of the same major
version as the server (18). Never paste the connection URL into the command,
since it carries the password.

### Suggested schedule (proposal for the owner)

- Before every migration or release: one backup, kept until the next release
  is confirmed healthy (DEPLOYMENT.md checklist).
- Daily: one logical backup, kept 35 days.
- Monthly: the first daily backup of the month, kept 12 months.
- Storage: encrypted at rest (for example `age` or `gpg` to a key held
  offline), off the database host and off the Neon account, access limited to
  two named people. Record each backup's SHA-256.
- Retention of backups is also a data-protection question (data-protection.md,
  P5); restored data must honour deletions made after the backup was taken.

## 2. Restore drill

Restore into a scratch database, never over the live one, at least monthly and
after every schema change:

```sh
scripts/ops/backup.sh --database zampayroll_ws_d
scripts/ops/restore.sh --file ~/zampayroll-backups/zampayroll_ws_d-<time>.dump \
  --target zampayroll_restore_drill
diff <(scripts/ops/row-counts.sh zampayroll_ws_d) \
     <(scripts/ops/row-counts.sh zampayroll_restore_drill)
```

`restore.sh` creates the target if it does not exist, prepared like
`docker/postgres/init` (no `PUBLIC` connect, roles' search paths), refuses a
target that already holds the `app` schema, and refuses the application
database (the one in `DATABASE_URL`, or `POSTGRES_DB`) unless
`--allow-main-database` is given. It restores in a single transaction and
stops at the first error, then prints per-table row counts (as the superuser,
so row-level security hides nothing).

After a drill, also:

1. Point a local API at the scratch database (`DATABASE_URL` with the
   `zampayroll_app` role) and check `/api/health/ready`, sign-in and one payroll
   document download.
2. Record the time the restore took and the backup's age: those are your
   measured recovery time and recovery point.
3. Drop the scratch database (`DROP DATABASE zampayroll_restore_drill;` as the
   admin user) once the drill is recorded; it holds real data if the backup did.

**Drill performed for this runbook** (2026-11-30, local Compose PostgreSQL
18.4): see "Restore drill record" in `docs/archive/workstreams/d.md` for the commands,
timings and the row-count comparison.

### Restoring over the live database (real incident only)

1. Stop the API (`docker compose stop api web`) so nothing writes.
2. Take a fresh backup of the current state, even if it is damaged.
3. `scripts/ops/restore.sh --file <backup> --target <live db> --allow-main-database`
   (drops and recreates every object in one transaction).
4. Run `npm run db:migrate` with the image matching the backup's schema, start
   the API, check health, sign-in and the latest payroll runs.
5. Finalized payroll after the backup point is lost and must be re-entered
   through the normal workflow; never patch payroll tables by hand.

## 3. Rotating `DATA_ENCRYPTION_KEY`

`DATA_ENCRYPTION_KEY` (`<key-id>:<32 bytes base64>`) encrypts TOTP secrets,
the one-time tokens in pending outbox emails and, since ADR 0029, employees'
NRC, TPIN and bank account numbers, with AES-256-GCM. **Losing every copy of a
key loses those identifiers**: keep the keys in the secrets manager with a
backup separate from the database backups. Each ciphertext
starts with its key id, and the keyring
(`apps/api/src/shared/security/data-encryption.ts`) decrypts with any key it
holds while encrypting only with the current one.

`DATA_ENCRYPTION_PREVIOUS_KEYS` (comma-separated, same format) lists retired
keys that may still be needed for decryption. To rotate:

1. Generate a new key with a new id:
   `node -e "console.log('k2:'+require('crypto').randomBytes(32).toString('base64'))"`
   (run it where the output goes straight into the secrets store).
2. Set `DATA_ENCRYPTION_KEY` to the new key and add the old one to
   `DATA_ENCRYPTION_PREVIOUS_KEYS`. Restart the API. New values use `k2`; old
   TOTP secrets and pending emails still decrypt.
3. Keep the old key listed for as long as any value uses it. Outbox tokens
   expire within hours, but **TOTP secrets keep their key id until the user
   sets up two-step sign-in again**; there is no re-encryption job yet
   (docs/archive/workstreams/d.md). Find remaining users of a key id as the database
   admin: `SELECT count(*) FROM app.mfa_totp_credentials WHERE secret_ciphertext LIKE 'k1.%';`
   Sealed employee identifiers also keep their key id until the employee's
   details are saved again:
   `SELECT count(*) FROM app.employee_payroll_details WHERE details::text LIKE '%enc:v1:k1.%';`
   Finalized payroll snapshots are never rewritten, so **a key that sealed any
   finalized payroll must stay in `DATA_ENCRYPTION_PREVIOUS_KEYS` for as long
   as that payroll is kept** (check `app.payroll_run_employees.input_snapshot`
   the same way).
4. Remove the old key only when those counts are zero (or after asking those
   users to set up two-step sign-in again).

If a key is **compromised**, rotate as above, then ask every user with a TOTP
credential under the old key id to set it up again, and revoke their sessions
(section 4). Removing a key without that makes those users' two-step sign-in
fail; those users recover through section 8.

## 4. Revoking sessions in an incident

Sessions are opaque random tokens; the database keeps only SHA-256 digests,
idle expiry 30 minutes and absolute expiry 8 hours by default.

- One user: a password reset (`/api/auth/password-reset`) revokes every session
  of that user. HR can also disable an employee login.
- Everyone, immediately (suspected token theft), as the database admin:

  ```sql
  UPDATE app.sessions SET revoked_at = statement_timestamp()
  WHERE revoked_at IS NULL;
  ```

  Every user must sign in again. Record who ran it and why, because direct
  database changes are outside the application's audit trail.

- Also consider rotating `DATA_ENCRYPTION_KEY` (section 3) and the database
  passwords (section 5) if the host was compromised, and preserve logs first.

Personal-data incidents also need the owner's and a lawyer's assessment of
notification duties (data-protection.md, P6).

## 5. Rotating database role passwords

Role passwords live in PostgreSQL, not in `.env`: changing `.env` alone does
nothing once the data volume exists. For each role (`zampayroll_app`,
`zampayroll_migrator`, the admin user):

1. Generate a password (`openssl rand -hex 32`) into the secrets store.
2. As the admin user, without echoing it:

   ```sh
   docker compose --env-file .env -f compose.yaml -f compose.dev.yaml exec postgres \
     sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "\\password zampayroll_app"'
   ```

   `\password` prompts twice and sends only a SCRAM verifier, so the password
   never appears in the server log or `pg_stat_activity`.

   (On Neon, reset the role password in the console or API.)

3. Update every URL that embeds it (`DATABASE_URL`, `COMPOSE_DATABASE_URL`,
   `TEST_DATABASE_URL`, … or the production secrets), URL-encoding reserved
   characters, and restart the API (or run the next migration with the new
   migrator URL).
4. Check `/api/health/ready`. Existing connections keep working until they
   close, so a stale URL shows up only on the next restart: restart once more
   to be sure.

## 6. Stuck outbox email

The API drains `app.email_outbox` every `EMAIL_OUTBOX_POLL_MS` (5 s). A failed
send goes back to `pending` with `next_attempt_at` 2, 4, 8 and 16 minutes
later and a `last_error_code` (an error class, never message text); a message
left in `sending` by a crashed API is claimed again. After the fifth failure
the row becomes `failed`, its one-time token is erased and the audit trail gets
`notification.email-failed`; such a row cannot be resent, so the person has to
ask again (new reset or invitation). The API logs
`Some emails could not be sent yet` with the count only.

As the database admin:

```sql
SELECT status, count(*), max(attempts), min(next_attempt_at)
FROM app.email_outbox GROUP BY status;
SELECT id, template, attempts, last_error_code, next_attempt_at
FROM app.email_outbox WHERE status <> 'sent' ORDER BY created_at LIMIT 20;
```

- `ECONNECTION`, `ETIMEDOUT`, `EAUTH` and similar: fix `SMTP_URL` or the
  provider, restart the API; pending rows are retried automatically.
- `Encrypted value cannot be read` shows as `send_failed` after a key change
  without `DATA_ENCRYPTION_PREVIOUS_KEYS`: add the old key back (section 3).
- Password-reset and invitation emails carry links that expire (30 minutes for
  a reset); after a long outage ask the person to request a new one rather
  than forcing old rows through.
- In development without `SMTP_URL`, messages are `.eml` files in
  `MAIL_OUTBOX_DIR` (`.mail-outbox/`).

## 7. Logs

- **API**: JSON lines on stdout (pino), level from `LOG_LEVEL` (`info` in
  production; never `debug`/`trace` with real payroll traffic). One
  `Request completed` line per request with method, route pattern, status,
  duration and request id; failures as `Request failed` with an error class.
  No URLs with ids, query strings, bodies, cookies or headers (tested).
- **Web Nginx**: access lines on stdout with request id, method, status, bytes
  and duration; errors on stderr. The same request id is returned to the
  browser as `X-Request-Id` and, with `TRUST_PROXY=true`, used by the API, so
  a user-reported id finds the matching API line and audit events.
- **Docker**: the json-file driver keeps 5 × 10 MB per container
  (`compose.yaml`); `docker compose logs api` reads them. Ship them to a log
  store with a retention of 30 days (data-protection.md) for anything longer.
- **Outer OCI Nginx**: its own access log, by default with client IP and full
  URL; configure its format and rotation on the VM.
- **Audit trail**: `app.audit_events` in the database, not in logs.

## 8. Two-step sign-in recovery (ADR 0030)

Use this only when someone has lost both their authenticator and their
recovery codes. Never reset on the strength of an email or a phone call alone.

1. **Open a case** in the support log with a reference such as
   `CASE-2026-0042`. Record what was checked, not the documents themselves.
2. **Check identity**:
   - a video call with the person showing their NRC, matching the name on
     the account;
   - a call-back to the company's phone number on record (not one the caller
     gives you);
   - for an **Owner**, also a second company signatory on the call, or the
     company's PACRA registration naming them as director.
3. **Reset** from the operator machine with the operator connection:
   ```sh
   npm run access:workspace --workspace @zampayroll/api -- reset-two-step \
     --email person@example.com --reference CASE-2026-0042 --confirm identity-checked
   ```
   It removes the two-step credential, uses up old recovery codes, signs the
   person out everywhere, writes the case reference to their companies' audit
   logs and emails them.
4. **Tell the person** to sign in and set up two-step sign-in again at once,
   and to store the new recovery codes safely. If they also lost the password,
   they use **Forgot password** first.
5. Close the case.

## 9. Billing: invoices and payments (ADR 0033)

No payment provider is connected, so an operator issues invoices and records
payments from the operator machine with the operator connection
(`DATABASE_MIGRATION_URL`). Every command prints only its own result; a
refusal names the rule (for example "the payment is more than the invoice
balance"). Commands run as
`npm run billing --workspace @zampayroll/api -- <command> [options]`.

1. **Once per environment, set the seller** (printed on every invoice and
   receipt; new values apply to invoices issued afterwards):
   ```sh
   npm run billing --workspace @zampayroll/api -- set-seller \
     --name "Seller legal name" --address "Plot, road, town" \
     --email billing@example.com --tpin 1000000000 --phone "+260 ..." \
     --payment-instructions "Bank, account name and number; mobile money number"
   ```
2. **Add a plan** (its price never changes; a new price is a new plan, and
   `retire-plan --code <code>` stops it being offered):
   ```sh
   npm run billing --workspace @zampayroll/api -- add-plan \
     --code standard-2027 --name "Standard" --monthly-price 450.00
   ```
3. **Subscribe a company** (by its company code; `--billing-email` adds an
   accounts address that also receives invoices and receipts):
   ```sh
   npm run billing --workspace @zampayroll/api -- subscribe \
     --company-code acme --plan standard-2027 --billing-email accounts@example.com
   ```
4. **Issue an invoice** for whole months from the 1st (default 1 month, due
   in 14 days). The Owner and the billing email get it by email at once:
   ```sh
   npm run billing --workspace @zampayroll/api -- issue-invoice \
     --company-code acme --period-start 2027-01-01 --months 3 --due-days 14 \
     --operator "Your name"
   ```
5. **Record a payment** when it reaches the account, with the bank or
   mobile-money reference. A receipt is issued and emailed; the payment that
   settles the balance marks the invoice paid. Partial payments are fine.
   ```sh
   npm run billing --workspace @zampayroll/api -- record-payment \
     --invoice INV-2027-00001 --amount 1350.00 --method mobile-money \
     --reference MP240101.1234.A12345 --received-on 2027-01-05 --operator "Your name"
   ```
   Methods: `bank-transfer`, `mobile-money`, `card`, `cash`, `other`.
6. **Void** an invoice issued in error, only while nothing has been paid
   against it, then issue the right one:
   ```sh
   npm run billing --workspace @zampayroll/api -- void-invoice \
     --invoice INV-2027-00002 --reason "Wrong period" --operator "Your name"
   ```

Invoices and receipts are never edited. A payment recorded against the wrong
invoice, or a refund, needs a credit note, which does not exist yet: record
the case and ask engineering. Overdue invoices are shown as overdue to the
Owner; nothing is suspended automatically.

## 10. Bank Format Library: reviewing submissions (ADR 0036)

Companies can offer an uploaded bank layout (structure only) to the shared
library. Nothing is listed for other companies until an operator approves
it. Run from the operator machine with the operator connection
(`DATABASE_MIGRATION_URL`):
`npm run bank-formats --workspace @zampayroll/api -- <command> [options]`.

1. **List pending submissions:** `submissions`.
2. **Inspect one** (headings, mappings and rules; no company values):
   `show --submission <id>`. Check that headings name a real bank product,
   that no fixed text holds anything company-specific, and that the mandatory
   fields are mapped. Ask the bank or the customer for the source template
   if in doubt.
3. **Approve** under a stable key for that bank product; a later approval
   under the same key becomes the next version:
   ```sh
   npm run bank-formats --workspace @zampayroll/api -- approve \
     --submission <id> --key examplebank-bulk-salary-csv --operator "Your name"
   ```
   Approval validates the structure again, refuses any heading, fixed text
   or name holding a long number or email address, and lists it as
   Structurally validated. Or **reject** with a reason the company sees:
   `reject --submission <id> --reason "..." --operator "Your name"`.
4. **Bank tested** only with evidence that the bank accepted a file in this
   layout (for example the bank's confirmation reference from a customer's
   recorded acceptance). A valid CSV is not evidence:
   `bank-tested --format <id> --evidence "..." --operator "Your name"`.
5. **Deprecate** a format the bank no longer accepts:
   `deprecate --format <id> --operator "Your name"`. Companies already using
   it keep their pinned copy; it is no longer offered to new companies.
6. `formats` lists every library format and its status.

## 11. The background worker and email (ADR 0035)

On OCI the `worker` container sends email and runs retention;
`BACKGROUND_JOBS=worker` is set for both the API and the worker.

- **Status:** `docker compose ... ps worker` should say `healthy`. The worker
  writes a heartbeat every 30 seconds, and the health check fails after 2
  minutes without one.
- **What it reports:** every 5 minutes it logs `email_outbox_status` (pending,
  sending, failed in 24 hours, oldest waiting time), at warning level when
  something failed or waited over 15 minutes. `health-check.sh` alarms on the
  same.
- **Restarting it is safe** (`docker compose ... restart worker`):
  - a message claimed by a stopped worker becomes due again when its
    120-second lease ends;
  - each message is claimed alone, so two workers never send the same one.
  - **One exception:** a message accepted by the SMTP server in the instant
    before a crash may be sent twice. This is accepted and documented.
- **Failed email:** after five attempts a message is `failed`, with an audit
  event (`notification.email-failed`) and an error code. Fix the cause (SMTP
  credentials, provider outage), then ask the sender to repeat the action.
  For payslips, use **Resend** on the run.

## 12. Retention: dry run until approved (ADR 0031)

`RETENTION_MODE=dry-run` (the default) logs `retention_dry_run` once a day
with what would be removed: notifications over 12 months old, sent email over
30 and 90 days old, old sessions, reset requests, used recovery codes and
remembered devices.
Nothing is deleted. Payroll, audit records, documents and invoices are never
in scope. To apply it:

1. The owner approves the periods in writing (open questions P5 and P9).
2. Read a week of `retention_dry_run` lines and check the counts.
3. Set `RETENTION_MODE=apply` in the env file, then `up -d` the api and the worker.

## 13. Company data export and closure

**Export** a customer's data (Data Protection Act access, a customer leaving,
or a lawyer's request). VM, needs approval:

```sh
cd /opt/zampayroll
sudo ZAMPAYROLL_ENV_FILE=/etc/zampayroll/production.env \
  ZAMPAYROLL_EXPORT_DIR=/srv/zampayroll/exports \
  scripts/ops/oci/operator.sh company-export \
  --company-code acme --out /exports/acme-CASE-2027-0004 --reference CASE-2027-0004
```

Locally or from an operator checkout with the operator connection:
`npm run company:export --workspace @zampayroll/api -- --company-code acme
--out /secure/acme --reference CASE-2027-0004`.

- **What it writes:** every tenant table as JSON Lines, document files, a
  members list and `manifest.json` with SHA-256 checksums, from one read-only
  snapshot. It appends one `company.data-exported` audit event.
- **What it leaves out:** passwords, tokens, digests and secrets. NRC, TPIN
  and bank numbers stay sealed unless `--open-identifiers` is given, which
  needs `DATA_ENCRYPTION_KEY`.
- **Handing it over:** encrypt the folder before it leaves the VM, for
  example `tar c acme | openssl cms -encrypt ... customer-cert.pem` or a
  password-protected archive whose password goes by phone. Delete the plain
  copy after delivery.

**Closing an account** never deletes payroll history, invoices or receipts:

1. `billing cancel-subscription --company-code acme --operator "Name"`
   (`npm run billing`, section 9). No further invoices are issued. Settle or
   void any that are open.
2. Export the data (above) if the customer wants it.
3. The Owner removes team members. HR disables employee logins
   (`POST …/employees/:id/login/disable`) so former staff lose access.
4. Records stay for the statutory retention period, still to be set (P5).
   Anonymising or deleting them later is a separate, approved procedure that
   does not exist yet. Nothing is deleted automatically.
