# ADR 0016: Workforce-platform architecture

## Status

Accepted, 29 November 2026.

## Context

ZamPayroll is a payroll product for Zambian small businesses. Customers also
need the work around payroll: employee self-service, leave, documents,
onboarding, loans, expenses and timesheets. Many of these feed payroll (unpaid
leave, loan instalments, approved overtime, reimbursements). Separate apps
would duplicate employee records and access rules, and would break the
evidence trail payroll depends on.

Constraints carried forward:

- one API process and one PostgreSQL database
  ([architecture.md](../architecture.md))
- forced RLS with `company_id` on every tenant row
- immutable finalized payroll
- bigint minor units for money
- statutory rules only from verified configuration

## Decision

### One modular monolith, with the employee at the centre

`app.employees` is the root every module hangs off. A module may reference an
employee by `(company_id, employee_id)`. It may not copy employee attributes it
doesn't own.

| Module                                                         | Owns                                                                     | Feeds payroll through                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------ |
| auth (`identity-access`)                                       | Accounts, sessions, MFA, memberships, roles, invitations                 |                                      |
| employees (`workforce`)                                        | Employee, employment history, personal and statutory details, login link | Employment dates and status          |
| payroll (`payroll`, `compensation`, `statutory-configuration`) | Salaries, components, periods, runs, results, statutory configuration    | Core engine                          |
| leave (Phase 2)                                                | Leave types, entitlements, balances, requests, approvals                 | Approved unpaid leave as a pay input |
| documents (Phase 2)                                            | Private files, sharing, acknowledgement                                  |                                      |
| attendance (Phase 3)                                           | Timesheets, approved overtime                                            | Approved overtime hours              |
| expenses (Phase 3)                                             | Claims, receipts, approvals                                              | Approved reimbursements              |
| loans (Phase 3)                                                | Loans, advances, instalment schedules                                    | Instalment deductions                |
| notifications                                                  | Notification records, deliveries, channels                               |                                      |
| reports                                                        | Payslips, registers, schedules, bank files                               | Reads finalized runs only            |
| compliance                                                     | Industry checks, filing register                                         | Reads finalized runs only            |
| billing (deferred)                                             | Subscription, invoices                                                   |                                      |
| audit                                                          | Append-only events, sensitive-field access log                           |                                      |

Each module keeps the existing layout:

- `modules/<module>/domain`: pure rules
- `application`: orchestration
- `routes/`: Fastify adapters

Modules talk to each other through domain functions and SQL inside the same
transaction, not through HTTP or events. There is no new service, queue or
datastore.

### How other modules reach payroll

Modules never write payroll tables. A module that affects pay publishes
**approved pay inputs** for a period, such as an instalment, overtime hours or
unpaid days. Payroll preparation reads them and snapshots them into the run.
This keeps the rest of the system in place:

- a run's inputs stay immutable and reproducible
- corrections stay a payroll concern
- the calculator stays pure

The pay-input table and its contract are designed in Phase 1. Phase 3 modules
plug into it.

### Notifications are a module, not a side effect

A business change records its notification in the same transaction.

- In-app notifications are rows the recipient reads.
- Email is a database outbox drained by an in-process poller using
  `FOR UPDATE SKIP LOCKED`, retried with backoff.
- Senders sit behind a `NotificationChannel` interface. Email ships with a file
  sender for local development and tests, and an SMTP sender. SMS and WhatsApp
  are future channels.

The outbox is a table in the existing database, not a new datastore or queue.

### Encryption at rest

A single `DATA_ENCRYPTION_KEY` (AES-256-GCM, with a key id stored next to each
ciphertext) is introduced for TOTP secrets.

The same helper is used later for field-level encryption of NRC, passport and
bank details, which is tracked in [open-questions.md](../open-questions.md).
Rotating the key means adding a new key id and re-encrypting in the background.

### Deferred (Phase 4: design hooks only)

| Area                                | Hook already in place                                                                                                                              |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Benefits                            | Compensation components and statutory treatments already model taxable and non-taxable earnings                                                    |
| Performance                         | Employee-centred references; Manager role and direct-report links (Phase 2)                                                                        |
| Analytics                           | Reports read finalized runs only; no new datastore                                                                                                 |
| PWA                                 | Phone-first web app; manifest and icons exist; offline is out of scope                                                                             |
| Accounting and banking integrations | Review-file exports and `integration-source-register.md`; no live adapter without a provider specification ([architecture.md](../architecture.md)) |
| Multi-company                       | Users are global identities with per-company memberships; the company switcher exists                                                              |

## Consequences

- One transaction can change an employee, record the audit event and queue the
  notification, so they commit or fail together.
- Every new module adds its tables under the same RLS and grant rules. Each
  migration revokes DELETE and PUBLIC execute, and the route access test in
  ADR 0017 covers its routes automatically.
- The API process now runs a background poller. It must stop cleanly on
  shutdown, and only one copy of a message is ever claimed, thanks to the row
  lock.
- Leave, attendance, expenses and loans can't change pay until the Phase 1
  pay-input contract exists.
