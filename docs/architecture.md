# ZamPayroll Architecture

Customers can self-register an owner account and their first workspace. Company
owners invite staff, while an operator-issued workspace invitation remains
available for assisted onboarding. See [account and invitation access](invite-only-access.md)
for the API, database and operational boundaries.

## Status and scope

This document distinguishes the completed Phase 1 repository foundation and
the current Phase 2 domain work from future payroll architecture. Sections
marked **Future** describe constraints for later phases; they do not claim that
a feature, domain model, statutory rule, or security control has been
implemented.

> [!IMPORTANT]
> The live workspace now exposes monthly calculation, review/finalization,
> payslips, reports, audited manual filings, CSV employee imports and team access.
> A dated 2026 rules preset creates reviewable drafts; company verification is
> required before use. Historical snapshots remain immutable. The phase notes
> below describe the original architecture; see [Payroll workspace operations](payroll-workflows.md)
> for current behavior and integration limitations.

The sequencing and security decisions for Phase 2 are recorded in
[ADR 0001](decisions/0001-phase-2-domain-boundaries.md). Authentication details
are recorded in
[ADR 0002](decisions/0002-authentication-security-foundation.md), and workforce
details are recorded in
[ADR 0003](decisions/0003-workforce-foundation.md).
Compensation and payroll-period decisions are recorded in
[ADR 0004](decisions/0004-compensation-payroll-period-foundation.md).
Statutory evidence and verification decisions are recorded in
[ADR 0005](decisions/0005-statutory-configuration-evidence.md).
Payroll-run orchestration and finalization decisions are recorded in
[ADR 0006](decisions/0006-payroll-run-lifecycle.md).
Authentication runtime decisions are recorded in
[ADR 0007](decisions/0007-authentication-runtime.md).
Tenant-authorized company and workforce HTTP decisions are recorded in
[ADR 0008](decisions/0008-tenant-authorized-company-workforce-http.md).
Tenant-authorized compensation HTTP decisions are recorded in
[ADR 0009](decisions/0009-tenant-authorized-compensation-http.md).
Tenant-authorized payroll-period HTTP decisions are recorded in
[ADR 0010](decisions/0010-tenant-authorized-payroll-period-http.md).
Configurable Zambian calculation decisions are recorded in
[ADR 0011](decisions/0011-configurable-zambian-monthly-calculator.md).
Tenant-authorized statutory-configuration HTTP decisions are recorded in
[ADR 0012](decisions/0012-tenant-authorized-statutory-configuration-http.md).

## Current Phase 2 boundary

Phase 2 began with framework-independent value objects and an immutable
payroll-calculation contract. A pure calculator now implements configured
monthly progressive PAYE and contribution mechanics. It accepts only the
reviewed calculation version and rounding policy, requires explicit treatment
for every earning code, and uses cumulative PAYE and month-to-date NAPSA
context. There is no active default configuration, calculate route, or
finalization route.

The current persistence slice adds global user accounts plus company-scoped
companies, memberships, roles, assignments, and permission identifiers. Every
tenant table has forced row-level security. The runtime database adapter sets a
validated company identifier locally inside one transaction; missing context
sees no tenant records, and commit or rollback clears the setting before the
pooled connection can be reused. Global user accounts remain invisible to the
runtime role until the authentication architecture owns their access.

The authentication runtime exposes registration, login, session restoration,
and logout. It applies Argon2id verification, injectable password blocking,
generic credential failures, endpoint throttling, bounded lockout, opaque
server-side sessions, separate idle/absolute expiry, SameSite cookies, and a
double-submit CSRF check for logout. Narrow security-definer functions provision
the first owner atomically and access credential/session records while direct
runtime table access remains revoked. Successful registration, login, and
logout and denied login attempts emit append-only audit events.

The tenant authorization runtime opens row-level-security scope from a parsed
company URL identifier, then resolves the opaque session, active company
membership, active roles, and current permissions inside that same transaction.
State-changing routes additionally validate the CSRF cookie/header/digest and
append their success audit event atomically. Company read/name-update; employee
list/create/detail/update/archive; and employment-create/end routes now use
this boundary. Compensation history, salary create/end, and allowance or
deduction create/end routes use the same boundary. Client identity or
permission headers are never accepted. Payroll-period list/create routes apply
the same controls with `payroll.view` and `payroll.create` respectively.
Statutory-configuration read/create/verify/retire routes apply the boundary
with `statutory.view` and `statutory.verify`. Permission names come from the
central catalogue described below.

The workforce foundation stores only company-scoped employee numbers, names,
lifecycle state, position titles, and inclusive employment dates. Pure domain
behavior rejects overlapping employment histories and prevents archival while
an employment remains open. Composite database references prevent an
employment from pointing at another company's employee; forced RLS hides both
tables without transaction tenant context. The database also permits at most
one open employment period per employee. No national identifier, bank detail,
contact detail, statutory identifier, or employee route exists.

The compensation foundation adds employment-bound, effective-dated monthly
ZMW salaries plus positive fixed-per-period allowances and deductions. Domain
checks and serialized database triggers reject overlapping salary periods and
matching component periods. Component records deliberately contain no guessed
taxability behavior. Authorized HTTP workflows expose history and explicit
creation/end-dating with optimistic concurrency and append-only audit events.
Explicit regular and off-cycle payroll periods carry a
separate payment date; regular periods cannot overlap within one company.
Authorized APIs expose bounded period history and creation. These tables also
force tenant RLS and deny runtime hard deletes.

The statutory-configuration foundation stores effective-dated draft,
verified, and retired evidence versions. Verification requires source records
from ZRA, NAPSA, and NHIMA, explicit reviewer attestation, plus an active
company membership and timestamp.
Database and domain rules prevent applicable-period overlap and prevent any
verified parameters or sources from being rewritten. Authorized APIs expose
bounded history, detail, draft creation, verification, retirement, and sourced
reference data. Reference values are configuration aids and never become active
defaults. Research status is maintained in the [statutory source register](statutory-source-register.md).

The payroll-run foundation creates a draft against one period and a verified
configuration that covers that period. It stores selected-employee input and
result snapshots plus normalized calculation breakdown lines. The pure run
orchestrator calls an injected calculator and rejects incomplete employee
batches, changed references, non-ZMW or negative results, and totals that do
not reconcile. Review calculations can be replaced before finalization;
database and domain lifecycle guards make finalized runs, snapshots, and
components immutable. The injected calculator now has a configuration-driven
Zambian monthly implementation, but run HTTP orchestration and an approved 2026
configuration remain closed.

Payroll calculation/finalization, report, and payslip HTTP routes remain closed
until current company membership, RBAC, tenant context, CSRF enforcement, and
append-only audit are integrated and tested for each command.
Client-provided user or company headers are not an authentication mechanism and
will not be introduced as a temporary shortcut.

## Current system

ZamPayroll is an npm-workspace repository with two application packages and a
PostgreSQL service:

- `apps/web`: React/Vite presentation shell, built to static files and served
  by an unprivileged Nginx container. Every request except the small public
  settings check goes through `api.ts`, which limits each wait (150 seconds for
  a change, longer than Nginx's 120) and says when a change may still have been
  saved. An error on one page is caught there (`ui/ErrorBoundary.tsx`), so the
  rest of the app keeps working. Nginx compresses the built files, which
  browsers may keep, and has the page itself checked on every visit, so a
  release is picked up at once. API answers are never compressed.
- `apps/api`: a Fastify process containing HTTP, configuration, logging,
  health-check, and database-adapter foundations.
- PostgreSQL: persistent storage with bootstrap, migration, and runtime roles.
- `migrate`: a one-shot API-image target that applies ordered SQL migrations
  before the API starts.

The API is intentionally a modular-monolith foundation. It is one deployable
backend process and one database, with internal boundaries expected to carry
domain ownership later. The repository does not introduce microservices,
message brokers, or distributed transactions.

### Compose topology

```mermaid
flowchart LR
  browser[Browser or local client]

  subgraph edge[edge network]
    web[Nginx web\nport 8080]
    api[Fastify API\nport 3000]
  end

  subgraph database[internal database network]
    migrate[one-shot migrate job]
    postgres[(PostgreSQL 18\nnamed volume)]
  end

  browser -->|127.0.0.1:8080| web
  browser -.->|optional direct 127.0.0.1:3000| api
  web -->|/api proxy| api
  api -->|zampayroll_app| postgres
  migrate -->|zampayroll_migrator| postgres
```

The base `database` network is internal and PostgreSQL has no host-published
port. `compose.dev.yaml` attaches PostgreSQL to an additional non-internal
`dev_database` network and publishes its port on `127.0.0.1` for host-only
development. The `edge` network connects only the web and API services.

Host port bindings are loopback-only. TLS termination, ingress, orchestration,
backups, monitoring, and production secret delivery are deployment concerns
that are not provided by this Phase 1 Compose stack.

### Startup and readiness

Current Compose startup is ordered by health and completion conditions:

1. PostgreSQL initializes its data directory and restricted roles.
2. PostgreSQL is healthy only when it accepts an authenticated TCP query and
   both application roles exist.
3. The one-shot migration service applies migrations as
   `zampayroll_migrator`.
4. The API starts only after migrations complete successfully.
5. The web container starts only after the API reports ready.

The health signals have intentionally different meanings:

| Signal                  | Meaning                                                                                                                      |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health/live`  | The Fastify process can answer a request; no database dependency is checked.                                                 |
| `GET /api/health/ready` | PostgreSQL is reachable, the session is exactly `zampayroll_app`, the `app` schema exists, and that role has schema `USAGE`. |
| `GET /health` on web    | Nginx can answer locally.                                                                                                    |

Readiness returns `503` with a minimal response when the dependency check
fails. Database connection details and errors are not returned to the client.
An idle PostgreSQL client error is converted to a fixed operational log event
so connection details are not deliberately included in that event.

### Database security boundaries

The current roles and schemas separate bootstrap, DDL, and runtime access:

| Identity/schema                              | Current responsibility                                                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_USER` (default `zampayroll_admin`) | Initial cluster/database bootstrap and container health query. It is not used by the API or migration job.                                                          |
| `zampayroll_migrator`                        | Login role that owns application DDL, creates migration metadata, and applies version-controlled migrations.                                                        |
| `zampayroll_app`                             | Restricted login used by the API and database integration tests. It cannot create schemas, application tables, or temporary tables.                                 |
| `app`                                        | Version-controlled tenant, identity, credential, session, audit, workforce, compensation, payroll-period, statutory-evidence, and payroll-run snapshot foundations. |
| `zampayroll_internal`                        | Migration-tool metadata. The runtime role cannot access it.                                                                                                         |
| `public`                                     | Default public access and schema creation are revoked.                                                                                                              |

The migrator's default privileges grant the runtime role table
`SELECT`/`INSERT`/`UPDATE`, sequence `USAGE`/`SELECT`, and function `EXECUTE`
for future objects in `app`. Runtime `DELETE` is revoked. Public function
execution is revoked for future objects. Table grants are still filtered by
forced row-level security policies.

The tenant setting is defense in depth, not proof of authorization. A process
holding the runtime database credential can set a custom PostgreSQL setting,
so future application services must derive the company from a live,
authenticated membership and must never trust a client-selected company ID.
The database policies then limit the impact of application mistakes and reject
cross-tenant references after that application-level decision.

Migrations are timestamped SQL, ordered, transaction-wrapped, and protected by
an advisory lock. The migration identity and runtime identity use separate
connection URLs and passwords.

### Configuration and process boundaries

- `.env.example` documents local inputs; `.env` is ignored by Git.
- The API validates environment values at startup with Zod, including URL,
  enum, numeric-bound, and boolean validation.
- Host and Compose database URLs are separate because their network hostnames
  differ.
- The API pool has bounded size and connection, idle, and statement timeouts.
- Database TLS can be enabled with certificate verification; the local default
  is disabled.
- Fastify applies Helmet, a configured CORS origin, a one-megabyte request-body
  limit, structured logging, generic server-error responses, and graceful
  shutdown.
- Runtime API, migration, and web containers use read-only filesystems,
  unprivileged users, dropped Linux capabilities, and
  `no-new-privileges`. PostgreSQL persists to a named volume.

These controls are a starting baseline. Authentication routes, credential and
session access services, authorization enforcement, application-level tenant
resolution, encryption/key management, application audit integration, backup
recovery, rate limiting, and production deployment policy remain future work.

## Access control and account security (ADR 0016, ADR 0017)

**Roles and permissions.** Seven standard roles (Owner, Administrator, HR
Manager, Payroll Manager, Manager, Accountant, Employee) and their permissions
live in three global tables: `app.permission_catalogue`,
`app.standard_roles` and `app.standard_role_permissions`. The runtime role
can only read them. `modules/identity-access/domain/rbac.ts` mirrors them, and
`rbac-catalogue.integration.test.ts` fails if the two differ. Company roles in
`app.roles` must use a standard code. Only an Owner grants or removes Owner or
Administrator, a company keeps at least one active Owner, and nobody changes
their own role (`app.change_membership_role`).

**Every company route declares a permission.** Routes under
`/api/companies/:companyId` set `config.permission`, and the app refuses to
start if one doesn't. An `onRequest` guard checks the session, membership,
permission and CSRF (on writes) before any parsing, so unauthorized callers
always get 401 or 403. The handler's `withAuthorizedCompanyTransaction` then
runs the work inside the RLS scope and must check the same permission.
`route-access-matrix.integration.test.ts` collects every company route from
the running app and proves the 401/403 cases for each.

**Employee self-access.** A login is linked to an employee per company
through `company_memberships.employee_id`, set only when an employee
invitation is accepted. `resolve_company_authorization` sets
`app.current_permissions`, `app.current_membership_id` and
`app.current_employee_id` for the transaction. Restrictive RLS policies then
require `company.view` for company-wide reads, or limit the caller to their
own employee's rows; writes need the matching edit permission. Employees see
their own payroll lines only on finalized runs. With nothing set, everything
is denied. Direct runtime-role test code uses
`test/helpers/tenant-context.ts` to set a full company scope explicitly.

**Self routes** (`routes/me.ts`, `self.*` permissions): `GET …/me`,
`GET …/me/payslips`, `GET …/me/payslips/:payslipId` and its `/pdf`. They
never take an employee id from the client; queries filter on
`app.current_employee_id()` and `run.status = 'finalized'` explicitly as well
as through RLS, because Owners and Administrators hold `self.*` and can read
every line company-wide. Every payslip the caller can't have (a colleague's,
an unfinalized month, another company's, a random id) gets the same 404. The
employee view (`modules/payroll/application/employee-payslip.ts`) is built
from the run's snapshots and leaves out employer contributions and identity
numbers; the PDF reuses `payrollPdf` with `audience: 'employee'`.

**Profile change requests** (`routes/profile-requests.ts`, ADR 0020):
`GET …/me/profile` and `POST …/me/profile/requests` take the employee from
the session; the RLS insert policy also requires it. HR's queue, detail,
approve and reject routes sit under `…/profile-requests`. A change is applied
only by the security-definer `app.decide_profile_request`; withdrawals go
through `app.withdraw_profile_request`. The runtime role cannot UPDATE or
DELETE requests and can only read contact details.
`app.profile_change_reviewers` returns reviewer membership ids and
`app.enqueue_member_email` queues the three profile emails without exposing
addresses. Neither function appends audit events; the routes append the
typed `employee.profile-change-*` and `employee.contact-details-viewed`
events.

**Account security.**

- Password reset by email: single-use tokens stored as digests, a 30-minute
  expiry, a generic answer whatever the address, and every session revoked
  when the reset completes.
- Password change needs the current password and signs out other sessions.
- People can list their own sessions and sign out everywhere else.
- Two-step sign-in (TOTP, RFC 6238) is required for Owners and
  Administrators and optional for others. Secrets are AES-256-GCM encrypted
  with `DATA_ENCRYPTION_KEY`; recovery codes are stored as digests. The
  resolver reports whether two-step is required and passed, and company
  access is refused until it is. `MFA_ENFORCEMENT=off` is accepted only with
  `NODE_ENV=test`.
- Setup shows the authenticator link as a QR code drawn in the browser
  (`ui/QrCode.tsx`, `uqr`). After a correct code a person may have this
  browser remembered for 30 days (ADR 0037): an HttpOnly `zampayroll_device`
  cookie for `/api/auth`, its digest in `app.mfa_remembered_devices`. At
  sign-in, after the password, a usable device of the same person passes
  the second step; devices older than the last password change or
  authenticator setup no longer count.

**Notifications.** In-app notifications are rows only the recipient reads
(`app.notifications`). Email goes through `app.email_outbox`, which the
runtime role reaches only through `enqueue_email`, `claim_email_batch` and
`complete_email`. The API process drains it on a timer, retrying up to five
times with backoff. One-time tokens are stored encrypted and cleared once the
message is sent or abandoned. Senders: SMTP (`SMTP_URL`) or, in development
only, `.eml` files in the git-ignored `MAIL_OUTBOX_DIR`.

**Audit.** TypeScript appends only event types from the typed list in
`routes/audit.ts`, with flat metadata that never holds secret-like keys or
personal values. These are appended inside security-definer functions:

| Event                                                                                                                                                                       | When                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `authentication.registration`, `authentication.login`, `authentication.logout`                                                                                              | Sign-up, sign-in (succeeded or denied) and sign-out                                              |
| `authentication.password-reset-requested`, `authentication.password-reset-completed`, `authentication.password-changed`, `authentication.sessions-revoked`                  | Password and session changes                                                                     |
| `authentication.mfa-device-remembered`, `authentication.mfa-remembered-device-used`, `authentication.mfa-devices-forgotten`                                                 | Remembered devices (ADR 0037)                                                                    |
| `authentication.mfa-enrolled`, `authentication.mfa-verified`, `authentication.mfa-failed`, `authentication.mfa-recovery-used`, `authentication.mfa-recovery-codes-replaced` | Two-step sign-in                                                                                 |
| `team.invitation-accepted`, `team.role-changed`                                                                                                                             | Team changes                                                                                     |
| `team.invitation-number-rejected`, `team.employee-login-disabled`                                                                                                           | A wrong employee number on an employee invitation (count only); HR disabling an employee's login |
| `notification.email-failed`                                                                                                                                                 | An email gave up after five attempts (error code only)                                           |

**Former employees.** When an employee is archived, their login keeps
read-only access to their own profile and finalized payslips
(`self.profile.view`, `self.payslips.view`); every other self-service
permission stops. HR (`employee.invite`) can disable an employee-only login
from the employee's profile (`POST …/employees/:employeeId/login/disable`,
through `app.disable_employee_login`). Logins with staff roles are changed
from Team. Membership rows are readable company-wide only with
`company.view` (otherwise just your own) and writable only with
`users.manage`.

Opening an employee's NRC, TPIN, NAPSA, NHIMA or bank details appends
`employee.sensitive-viewed` with the field groups shown, and every payroll
document or bank-instruction download appends `payroll.document-downloaded`. Keeping
an imported sheet's payroll layout appends `payroll.layout-saved`, and
stopping it `payroll.layout-stopped` (ADR 0038).

## Internal modular-monolith direction — Future

Future backend code should remain in one deployable API unless a measured need
justifies another process. Each module should own its application behavior and
domain model while depending on other modules through explicit interfaces.
Presentation and infrastructure code may call domain/application code; domain
code must not depend on HTTP, React, Fastify, PostgreSQL, or Docker.

Current and candidate module boundaries are:

| Module                  | Future ownership                                                                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity and access     | Users, secure sessions, two-step sign-in, the central role catalogue, invitations, and company-scoped authorization                                                                            |
| Notifications           | In-app notifications and the email outbox behind a channel interface (SMS and WhatsApp later)                                                                                                  |
| Company                 | Company profile, payroll settings, and statutory identifiers                                                                                                                                   |
| Workforce               | Employees and effective-dated employment lifecycle (foundation implemented; workflows remain closed)                                                                                           |
| Compensation            | Effective-dated salaries, allowances, and deductions with authorized history and lifecycle workflows                                                                                           |
| Payroll                 | Authorized period creation/history, run snapshot/finalization foundations, and isolated configurable monthly arithmetic; run HTTP orchestration, corrections, and reversals remain future work |
| Statutory configuration | Effective-dated PAYE, NAPSA, and NHIMA rule sets with source metadata                                                                                                                          |
| Documents and reporting | Payslips, statutory schedules, and configurable bank exports                                                                                                                                   |
| Audit                   | Append-oriented records of security-sensitive and payroll-sensitive actions                                                                                                                    |

Cross-module database access should not bypass module invariants. APIs must
validate untrusted inputs, application services must authorize company-scoped
operations, and the database must enforce durable invariants where practical.

## Payroll calculation boundary

The payroll calculation engine is an isolated, deterministic domain
component. It must not depend on the UI, HTTP requests, wall-clock time,
database connections, or mutable global state.

It accepts employee/employment facts, compensation,
deductions, a payroll period, and an explicitly selected statutory
configuration. It will return a complete calculation breakdown containing
gross pay, taxable income, PAYE, NAPSA, NHIMA, other deductions, net pay, and
applicable employer contributions.

The following constraints apply:

- Money representation, rounding order, and boundary behavior must be explicit
  and tested.
- Statutory configurations must have identifiers, effective date ranges,
  parameters, authoritative source/reference metadata, and tests.
- A calculation must retain the exact configuration version and inputs needed
  to reproduce its result.
- Statutory rates must be verified against authoritative Zambian sources. They
  must never be guessed, copied from an unverified example, or scattered as
  constants across the application.
- Results should be immutable values; persistence and presentation should
  consume them without recalculating them differently.

The immutable contract and configurable monthly calculation mechanics exist.
No rules become operational until they are stored as a reviewed, verified,
effective-dated configuration and pinned into a payroll run.

## Finalization and audit boundary — Future

A finalized payroll run must become immutable. No ordinary update path may
silently rewrite its input, configuration version, breakdown, or totals.
Corrections and reversals must be explicit, separately authorized workflows
that preserve the original result and create an auditable relationship to the
new record.

Application audit integration must capture important company, employee,
configuration, calculation, finalization, correction, user, and authorization
events without copying unnecessary payroll or authentication secrets into
logs. Audit records must include reliable actor, tenant, event, target, and
time context.

Append-only storage and authenticated company, workforce, compensation, and
payroll-period audit integration exist. Payroll calculation and finalization
events remain closed with those HTTP workflows.

## Testing strategy

Current tests cover environment validation, API health behavior, the frontend
foundation, pure domain values, the database adapter, and live PostgreSQL
privileges when `TEST_DATABASE_URL` is supplied. With both test database URLs,
the integration suite also verifies forced RLS, tenant visibility, transaction
context cleanup, composite cross-tenant references, lifecycle/value
constraints, restricted deletes, global-user deny defaults, credential/session
table denial, tenant-checked audit appends, workforce tenant isolation,
cross-company employment rejection, compensation ownership, effective-date
containment, overlap protection, payroll-period overlap rules, and runtime
delete denial. Security unit tests cover the password policy contract,
Argon2id parameters, opaque tokens, authorization, and bounded metadata.
Workforce and compensation tests cover normalized values, inclusive date
semantics, history overlap, termination, guarded archival, and period
scheduling. The root quality gate runs formatting, linting, type checking,
tests, and builds.

Calculation domain tests cover zero and low income, normal salaries,
allowances, deductions, progressive boundaries, adjustable percentages,
contribution caps, cumulative/off-cycle context, PAYE refunds, malformed
configurations, reconciliation, and finalized-run immutability. Future tests
must add every approved special case and statutory boundary.
API and database tests must accompany validation, authorization, persistence,
and migration work.

## Architectural decision discipline

Keep this document synchronized with implemented architecture. A future claim
becomes a current capability only when code, migrations, authorization, error
handling, tests, security review, and user/developer documentation are all in
place. Significant decisions should record their context, trade-offs, and
consequences rather than relying only on code comments.
