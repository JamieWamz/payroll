# Personal data in ZamPayroll

> [!IMPORTANT]
> This is an engineering inventory and a set of **proposals** for the product
> owner and a lawyer. It is not legal advice and draws no conclusion about what
> the Zambia Data Protection Act No. 3 of 2021 requires. Every retention period
> below is a proposal to be confirmed (open questions P5 and P6), and nothing
> here has been implemented as an automatic deletion job.

Written 2026-11-30 from the schema at migration `20261207000000`, `apps/api/src`, and the deployment files. Re-check
it whenever a migration adds a column that holds personal data.

## 1. Whose data

- **Users**: people who sign in (Owners, staff with a role, and employees who
  accepted an invitation). Users are global identities; company access is a
  membership (ADR 0002, 0017).
- **Employees**: people paid by a customer company, whether or not they ever
  sign in.
- **Invitees**: email addresses that received an operator or company
  invitation but may never have registered.

ZamPayroll acts for the customer company, which decides whose payroll it runs;
the controller/processor split, registration with the Data Protection
Commissioner and the hosting region's transfer position are open question P6.

## 2. Inventory

All tables are in the `app` schema of one PostgreSQL database. "RLS" means
forced row-level security scoped to the company (CLAUDE.md, ADR 0017).

| Table                                                    | Personal data                                                                                                                                                  | Protection                                                                                                                                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user_accounts`                                          | email, display name                                                                                                                                            | Global table; runtime reaches other users' rows only through reviewed functions.                                                                                                              |
| `password_credentials`                                   | Argon2id password verifier, failed attempts, lock time                                                                                                         | No runtime table access; security-definer functions only.                                                                                                                                     |
| `sessions`                                               | user id, SHA-256 digests of session and CSRF tokens, timestamps                                                                                                | Digests only; no runtime table access.                                                                                                                                                        |
| `mfa_totp_credentials`, `mfa_recovery_codes`             | TOTP secret (AES-256-GCM, `DATA_ENCRYPTION_KEY`), recovery-code digests                                                                                        | Encrypted / digested; no runtime table access.                                                                                                                                                |
| `mfa_remembered_devices`                                 | user id, SHA-256 digest of the device token, a browser and system name from a fixed list, timestamps                                                           | Digest only; no runtime table access (ADR 0037).                                                                                                                                              |
| `password_reset_requests`                                | user id, token digest, timestamps                                                                                                                              | Digest only; no runtime table access.                                                                                                                                                         |
| `workspace_invitations`, `workspace_invitation_events`   | invitee email, company name, token digest, operator name                                                                                                       | Operator-only (migration role).                                                                                                                                                               |
| `company_invitations`                                    | invitee email, role, linked employee, token digest                                                                                                             | RLS; `users.manage` / `employee.invite`.                                                                                                                                                      |
| `company_memberships`, `membership_roles`                | which user belongs to which company with which role; link to an employee                                                                                       | RLS.                                                                                                                                                                                          |
| `employees`                                              | employee number, given/middle/family name, status                                                                                                              | RLS; company-wide read needs `employee.view`, otherwise the caller's own row.                                                                                                                 |
| `employments`                                            | position title, start and end dates                                                                                                                            | RLS, as above.                                                                                                                                                                                |
| `employee_payroll_details`                               | `details` jsonb: **NRC, TPIN, NAPSA and NHIMA numbers, bank name, account name and number, branch and bank codes**, opening PAYE balances                      | RLS; reading the identifiers needs `employee.sensitive.view` and appends `employee.sensitive-viewed` (group names only, never values). **Not encrypted at field level (P4).**                 |
| `salaries`, `compensation_components`                    | pay amounts and allowances/deductions per employment                                                                                                           | RLS; `compensation.view`.                                                                                                                                                                     |
| `payroll_run_employees`, `payroll_run_components`        | immutable input and result snapshots per employee: name, number, identifiers and bank details as they were at the run, earnings, PAYE, NAPSA, NHIMA, net pay   | RLS; `payroll.view`; employees see only their own lines on finalized runs. Finalized rows are immutable by design (CLAUDE.md).                                                                |
| `payroll_filing_events`                                  | operator notes and references                                                                                                                                  | RLS. Notes are free text: users could type personal data.                                                                                                                                     |
| `employee_import_drafts`                                 | the uploaded workbook (all its columns, which can include NRC, TPIN, bank and salary), mapping state, file name and SHA-256                                    | RLS; the workbook is cleared when the draft expires (120 minutes, `app.purge_expired_import_drafts()`, hourly) or is committed/cancelled.                                                     |
| `employee_import_batches`, `employee_import_batch_items` | file name, per-row action, employee number, `before` values for undo, report                                                                                   | RLS; kept indefinitely today.                                                                                                                                                                 |
| `employee_import_column_memory`                          | normalized header names; for pay item headings their kind, code and name (ADR 0038)                                                                            | RLS.                                                                                                                                                                                          |
| `company_payroll_layouts`                                | an imported sheet's column headings and what fills each column, its file name, who kept it and when (ADR 0038)                                                 | RLS; `reports.view` to read. No people or amounts; the file name is whatever the customer called it.                                                                                          |
| `payroll_comparisons`                                    | an uploaded previous payroll (all its columns: names, employee numbers, pay; possibly identifiers), column choice, summary counts                              | Grid cleared 30 days after upload by `app.purge_expired_payroll_comparisons()` (ADR 0023); readable with `payroll.view`                                                                       |
| `payroll_pay_inputs`                                     | one-off pay or deductions per employee and period: code, amount, note                                                                                          | Never deleted; removal is recorded. Frozen once the period's payroll is finalized (ADR 0024)                                                                                                  |
| `leave_types`                                            | company leave type names and entitlements                                                                                                                      | Not personal data                                                                                                                                                                             |
| `leave_requests`, `leave_adjustments`                    | an employee's leave dates, days, type, their note, decisions and notes, adjustment reasons                                                                     | Never deleted; readable with `leave.view` or by the employee (ADR 0026). Notes may hold health or family reasons: keep them short                                                             |
| `employee_documents`                                     | the uploaded file (contracts, letters, identity documents), title, category, sharing and acknowledgement                                                       | File cleared on removal, metadata kept (ADR 0027); readable with `documents.view`, or by the employee when shared. Retention after employment: P5/P16                                         |
| `payslip_deliveries`                                     | per run and employee: the membership told and the outbox message used                                                                                          | Readable with `payroll.view` through a function that returns status only, no addresses (ADR 0028)                                                                                             |
| `notifications`                                          | recipient membership, kind, params (for example a run code)                                                                                                    | Readable only by the recipient.                                                                                                                                                               |
| `email_outbox`                                           | recipient email address, template, params; one-time tokens in `secret_ciphertext` (encrypted, cleared after sending)                                           | No runtime table access; reviewed functions only. Addresses stay after sending.                                                                                                               |
| `audit_events`                                           | actor user id, company, event type, target id, request id, source IP **fingerprint** (SHA-256, not the address), small flat metadata without secrets or values | Append-only; the runtime cannot read or change it directly. Viewing NRC/TPIN/bank appends `employee.sensitive-viewed`; every payroll document download appends `payroll.document-downloaded`. |
| `company_payroll_settings`                               | employer TPIN, NAPSA and NHIMA numbers                                                                                                                         | RLS. Employer data, not personal for a company; may be personal for a sole trader.                                                                                                            |

Not personal data: statutory configurations and sources, gratuity policies,
roles and permission catalogues, payroll periods, operations settings.

## 3. Who can see it

Roles come from `apps/api/src/modules/identity-access/domain/rbac.ts`:

| Data                                   | Owner, Administrator | HR Manager   | Payroll Manager | Accountant | Manager | Employee (self only)   |
| -------------------------------------- | -------------------- | ------------ | --------------- | ---------- | ------- | ---------------------- |
| Names, numbers, employment             | yes                  | yes          | yes             | no         | no      | own profile            |
| NRC, TPIN, NAPSA, NHIMA, bank (screen) | yes, audited         | yes, audited | yes, audited    | no         | no      | no                     |
| Pay (salary, components)               | yes                  | view         | view and edit   | no         | no      | own finalized payslips |
| Payroll runs and lines                 | yes                  | no           | yes             | view       | no      | own finalized payslips |
| Reports and exports (`reports.view`)   | yes                  | no           | yes             | **yes**    | no      | no                     |
| Audit (`audit.view`)                   | yes                  | no           | no              | no         | no      | no                     |

Point to review: payroll documents (register, payslips, payment and authority
schedules) print employee TPIN, NAPSA and NHIMA numbers and bank account
numbers (`modules/payroll/application/documents.ts`). An Accountant has
`reports.view` but not `employee.sensitive.view`, so they can obtain these
identifiers through downloads, which are audited as `payroll.document-downloaded`
but not as `employee.sensitive-viewed`. This may be intended (accountants file
returns); listed as P-new-D2 in `docs/archive/workstreams/d.md`.

Operators with database access (the migration role or the PostgreSQL
superuser) can read everything, including backups. Their access is outside the
application's audit trail; see `docs/operations-runbook.md`.

## 4. Where it is stored or travels

- **PostgreSQL**: everything above. Staging and production are planned as one
  OCI virtual machine each in Johannesburg, running PostgreSQL themselves
  ([ADR 0034](decisions/0034-oci-deployment-self-managed-postgres.md)); nothing
  is provisioned. Oracle
  [encrypts block volumes at rest](https://docs.oracle.com/en-us/iaas/Content/Block/Concepts/blockvolumeencryption.htm).
  Johannesburg is outside Zambia, and section 70 of the Act is reported to
  require storage in Zambia unless the Minister exempts the data. No real
  employee data goes there until a lawyer has confirmed the position (P6).
- **Backups**: `pg_dump` archives contain every table, including password
  verifiers, encrypted TOTP secrets and all identifiers. `scripts/ops/backup.sh`
  writes them mode 600 outside the repository. On OCI, base backups, WAL and a
  nightly dump are encrypted before they leave the server
  ([backup-and-recovery.md](backup-and-recovery.md)).
- **Email**: the SMTP provider (P2) receives recipient addresses, the
  rendered message text and one-time links. Development writes `.eml`
  files to the git-ignored `.mail-outbox/`.
- **Browser**: the session cookie (HttpOnly, `SameSite=Strict`, `Path=/api`)
  and CSRF cookie; after two-step, if the person keeps "Remember this
  device" ticked, the device cookie (HttpOnly, `SameSite=Strict`,
  `Path=/api/auth`, 30 days); `localStorage` holds only the theme choice. Downloaded
  PDF/CSV files land on the user's device, outside our control.
- **Logs** (stdout/stderr of the API and the web Nginx; Docker keeps 5 × 10 MB
  per container): API lines carry the method, the route _pattern_ (never the
  raw URL, so no company, employee or run ids and no query strings), status,
  duration and a random request id; failures carry only an error class and a
  code. Nginx logs request id, method, status, bytes and duration, and neither
  the URL nor the client address. No bodies, cookies or headers are logged.
  This is tested by `apps/api/test/log-privacy.integration.test.ts`, which
  drives a failed sign-in, a password reset, NRC/TPIN/bank details and a
  payslip PDF and finds none of the fictional values in the output. The host
  Nginx on the OCI VM (`deploy/oci/nginx`) logs time, client address, method,
  status, size, duration and request id, never the URL. Ubuntu's logrotate
  keeps 14 days.

## 5. Proposed retention defaults (for the owner and a lawyer)

**Built 9 December 2026 (ADR 0031), dry run since 13 December 2026:** the
daily job reports what `app.apply_retention()` would remove for the
notification, email outbox, session, password reset and recovery code periods
below. It deletes nothing until `RETENTION_MODE=apply` is set with the
owner's approval (ADR 0031 amendment). The other rows remain proposals for the owner and
a lawyer. The runtime role still has no `DELETE` privilege; the retention
function and the import undo are the only sanctioned runtime deletes.

**Right of access:** employees download their own data from My Work →
**Download my data** (audited). **Correction:** through reviewed requests (ADR 0020) or HR; finalized payslips are corrected forward or reversed (ADR 0025),
never edited.

**Breach response:** follow runbook section 4 (revoke sessions) and section 3
(rotate keys); record what happened, which companies and people are affected
and when it was found. The notification duty and timeline to the Data
Protection Commissioner and to the people affected are open question P18.
Payroll records themselves are not in this table: how long finalized payroll,
payslips and the identifiers in their snapshots must be kept (tax and
employment record-keeping duties) is for the lawyer and accountant, and the
immutability rule means expiry would be anonymisation, not editing.

| Data                                          | Proposed default                                                                                                                               | Reasoning                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Audit events                                  | Keep as long as the payroll records they explain, proposed 7 years after the end of the tax year, then delete                                  | They prove who changed or viewed payroll; useless once the records they explain are gone. |
| Notifications                                 | Delete 12 months after creation (read or not)                                                                                                  | Convenience only.                                                                         |
| Email outbox                                  | Clear `to_address` and `params` 30 days after sending or final failure; delete the row after 90 days                                           | Needed only for delivery troubleshooting. Secrets are already cleared after sending.      |
| Sessions                                      | Delete 30 days after absolute expiry or revocation                                                                                             | Incident review window; digests only.                                                     |
| Remembered devices                            | Delete 30 days after expiry or forgetting (in force, ADR 0037)                                                                                 |
| Password reset requests                       | Delete 30 days after use or expiry                                                                                                             | Same.                                                                                     |
| MFA recovery codes                            | Delete used or replaced codes when a new set is issued                                                                                         | No value after use.                                                                       |
| Import drafts                                 | Workbook cleared after 120 minutes (done); delete the draft row 30 days after it closes                                                        | The workbook is the sensitive part and already expires.                                   |
| Import batches and items (`before`, `report`) | Drop `before` values once undo is no longer possible (first payroll run including the employees), keep counts                                  | `before` holds old personal values only to support undo.                                  |
| Company and workspace invitations             | Delete or anonymise the email 12 months after acceptance, revocation or expiry                                                                 | Accepted invitations are recorded as memberships; the token is already a digest.          |
| Accounts of people who left                   | Per P9: today kept until HR disables the login; propose anonymising user accounts with no active membership after the payroll retention period | Needs the P9 answer.                                                                      |
| Operational logs                              | 30 days in the log store, 90 days at most                                                                                                      | No personal data by design; short retention limits the damage of a mistake.               |
| Backups                                       | Daily for 35 days, monthly for 12 months, encrypted                                                                                            | Restore window versus copies of personal data; restored data must honour later deletions. |

## 6. Open questions

Existing (docs/open-questions.md):

- **P4** Field-level encryption of NRC, passport and bank details, and how to
  search them (keyed hash). Today they are plain jsonb protected by RLS,
  permissions and audit; backups and anyone with database access see them.
- **P5** Retention of audit events, notifications and the email outbox: the
  proposals in section 5.
- **P6** Registration with the Data Protection Commissioner, controller versus
  processor, and whether the data may be stored outside Zambia at all
  (section 70).
- **P7** Owner account recovery when both authenticator and recovery codes are
  lost: today only a database operator can reset it, which is itself an
  unaudited access to personal data (runbook).

New (see `docs/archive/workstreams/d.md`): retention jobs need an ADR because they are
runtime deletes; Accountant access to identifiers through reports; subject
access and correction requests (who handles them, and how corrections interact
with immutable finalized payroll); breach notification duty and timeline; the
outer Nginx access log format.

## 7. The January 2027 hosting arrangement (to confirm with counsel)

Everything in this section is an engineering description for the owner and a
lawyer. **None of it has been confirmed against the Data Protection Act 2021,
the Data Protection Commission's guidance or a lawyer's advice**, and the
Johannesburg arrangement is **not** legally approved. No real customer data
may be loaded until the items marked "confirm" are cleared.

| Topic                    | Arrangement                                                                                                                                                                                                                                                                        | Confirm                                                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| ZamPayroll's role        | **Processor** for customers' employee and payroll data. Processes it on each customer's instructions to run payroll, payslips, leave and documents. **Controller** for its own customer-account and billing records.                                                               | Confirm both roles, and whether the Act requires ZamPayroll's registration as a processor or controller (open question P6).                        |
| Customers' role          | **Controllers** of their employees' data. They decide what is entered, who gets access and how long records are kept. They are responsible for their own lawful basis and notices to employees.                                                                                    | A data-processing agreement in the customer terms setting this out.                                                                                |
| Categories processed     | Section 2: identity (name, NRC, passport, TPIN), contact and next of kin, employment, pay and deductions, bank details, statutory numbers, leave, uploaded documents, sign-in and audit records.                                                                                   | Whether any category is "sensitive" under the Act, and what extra conditions apply.                                                                |
| Where data is stored     | One OCI VM and block volume in **Johannesburg, South Africa** (`af-johannesburg-1`). Email passes through the chosen SMTP provider.                                                                                                                                                | Provider location of the SMTP service.                                                                                                             |
| Where backups are stored | OCI Object Storage in **Johannesburg**, encrypted before it leaves the VM (pgBackRest AES-256; logical dumps to an offline-held key).                                                                                                                                              | Whether a second region is wanted later, and where.                                                                                                |
| Cross-border transfer    | Hosting and backups in South Africa are a transfer of Zambian personal data **outside Zambia**.                                                                                                                                                                                    | The lawful basis (for example contract terms, consent, an adequacy position or Commission authorization), and any notice or registration it needs. |
| Sub-processors           | Oracle (OCI hosting), the SMTP provider, GitHub (source code and container images only, no customer data).                                                                                                                                                                         | List them in the customer terms.                                                                                                                   |
| Retention and deletion   | Operational data: the section 5 periods, running as a **dry run** (nothing deleted). Payroll, audit, documents and invoices: kept until periods are set (P5, P9). Backups: no automatic expiry yet (`backup-and-recovery.md`).                                                     | Periods for payroll and tax records (ZRA), employment records, audit logs and backups.                                                             |
| Breach response          | 1. Contain (revoke sessions, rotate keys: `operations-runbook.md` sections 3 to 5). 2. Assess what data and which customers. 3. Tell affected customers without delay, so they can meet their duties as controllers. 4. Notify the Commission if required. 5. Record the incident. | The Act's notification duty and deadline for processors and controllers (P18).                                                                     |
| Customer data export     | Employees: **My work → Download my data**. Whole company: the operator export (`operations-runbook.md` section 13), delivered encrypted.                                                                                                                                           | Response times for access requests.                                                                                                                |
| Account cancellation     | Cancelling a subscription removes nothing (`operations-runbook.md` section 13). Deletion or anonymisation after the retention period is a future, approved procedure.                                                                                                              | What must be returned or deleted when a customer leaves.                                                                                           |
