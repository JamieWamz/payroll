# ADR 0017: Role-based access and employee data access

## Status

Accepted, 29 November 2026. Supersedes the role lists in ADR 0002 and the
team-access migration.

## Context

Until now, access worked like this:

- There were four role codes (`owner`, `payroll-operator`, `payroll-reviewer`,
  `report-reader`).
- Their permission lists were copied into three security-definer functions and
  stored per company in `app.role_permissions`.
- "Approve" and "finalize" shared `payroll.finalize`.
- RLS isolated companies but not people. Any member who could read the
  workforce could read every employee.

Employees are now getting their own login, and that changes the model in three
ways:

- A member may be allowed to see only themselves (Employee) or their direct
  reports (Manager).
- NRC, passport and bank details and salaries are personal data under the Data
  Protection Act 2021. Who sees them must be limited, and every view recorded.
- Owners and Administrators can change everything, so a password alone is not
  enough protection for their accounts.

## Decision

### One central catalogue

The catalogue lives in three global tables, readable but not writable by the
runtime role:

- `app.permission_catalogue`
- `app.standard_roles`
- `app.standard_role_permissions`

There is no `is_admin` flag. A role is a code, and permissions come only from
the catalogue.

- **Company roles:** `app.roles` keeps company-scoped rows, so existing foreign
  keys hold, but `code` must be a standard code.
- **Resolution:** `app.resolve_company_authorization` resolves permissions
  through `roles.code`.
- **Code mirror:** `modules/identity-access/domain/rbac.ts` holds the same
  catalogue for code and tests, and an integration test fails if the two
  differ.

Permissions:

| Area                          | Keys                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Company                       | `company.view`, `company.edit`                                                                                                                    |
| Team                          | `users.manage`, `users.manage-admins`                                                                                                             |
| Billing and audit             | `billing.manage`, `audit.view`                                                                                                                    |
| Employees                     | `employee.view`, `employee.edit`, `employee.sensitive.view`, `employee.invite`                                                                    |
| Pay                           | `compensation.view`, `compensation.edit`                                                                                                          |
| Payroll                       | `payroll.view`, `payroll.create`, `payroll.approve`, `payroll.finalize`                                                                           |
| Reports and rules             | `reports.view`, `payments.export` (ADR 0019), `statutory.view`, `statutory.verify`                                                                |
| Leave and documents (Phase 2) | `leave.view`, `leave.approve`, `documents.upload`, `documents.view`                                                                               |
| Self-service                  | `self.profile.view`, `self.profile.edit` (ADR 0020), `self.payslips.view`, `self.leave.request`, `self.documents.view`, `self.notifications.view` |

Roles:

| Role            | Permissions                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Owner           | All                                                                                                                        |
| Administrator   | All except `billing.manage` and `users.manage-admins`                                                                      |
| HR Manager      | `company.view`, `employee.*`, `compensation.view`, `leave.*`, `documents.*`, `self.*`                                      |
| Payroll Manager | `company.view`, `employee.*`, `compensation.*`, `payroll.*`, `reports.view`, `payments.export`, `statutory.view`, `self.*` |
| Manager         | `leave.view`, `leave.approve`, `self.*`                                                                                    |
| Accountant      | `company.view`, `payroll.view`, `reports.view`, `statutory.view`, `self.*`                                                 |
| Employee        | `self.*`                                                                                                                   |

Notes on the matrix:

- `payments.export` was added on 1 December 2026 (ADR 0019, owner decision on
  P12): only Owner, Administrator and Payroll Manager download files with
  bank account numbers. Accountants keep tax numbers in reports.

- The Payroll Manager prepares, approves and finalizes payroll; the owner chose
  this. The two-person split stays possible through role assignment, and a
  company-level "approver must differ from preparer" setting is an open
  question.
- An HR Manager can view pay and sensitive details, but can't change pay or run
  payroll.
- The Manager's leave permissions apply only to direct reports. The link to
  direct reports arrives with leave in Phase 2. Until then, a Manager sees only
  their own records.
- `self.*` permissions do nothing unless the membership is linked to an
  employee. Once the employee is archived, only `self.profile.view` and
  `self.payslips.view` remain (read-only access to their own past payslips)
  until HR disables the login; see "Former employees" below.

### Guard rails

These are enforced in security-definer functions, and the API checks them
first so it can return clear messages:

- Only an Owner (`users.manage-admins`) may grant or revoke Owner or
  Administrator.
- A company always keeps at least one active Owner.
- Nobody can change their own roles or suspend their own membership.

### Migrating existing roles

| Before             | After           | Behaviour change                                      |
| ------------------ | --------------- | ----------------------------------------------------- |
| `owner`            | Owner           | None, apart from MFA becoming required                |
| `payroll-operator` | Payroll Manager | Gains approve and finalize                            |
| `payroll-reviewer` | Payroll Manager | Gains preparing payroll and editing employees and pay |
| `report-reader`    | Accountant      | Gains viewing statutory rules                         |

Pending invitations are migrated the same way. The old `app.role_permissions`
rows stay as history, unused.

### Employee data access

**The link.** `app.company_memberships.employee_id` (nullable, unique per
company, composite foreign key) links a login to an employee in that company.
It is set only when an employee invitation is accepted. An archived employee
keeps read-only access to their own records until HR disables the login.

**Session-scoped settings.** `resolve_company_authorization` (security definer)
sets three transaction-local settings:

- `app.current_membership_id`
- `app.current_employee_id`
- `app.current_permissions`

The policies read them through `app.has_permission(key)` and
`app.current_employee_id()`. When nothing is set, access is denied.

**RLS policies,** layered on top of `company_id = app.current_company_id()`:

The policies are `RESTRICTIVE`, so they add to the tenant policies rather
than replace them. Reading company-wide data needs `company.view`, which every
company role holds and Employee and Manager don't. Fine-grained read rules
(for example, Accountants not reading employee records) stay in the routes;
RLS draws the line between company-wide and self-only access.

- **Employee-owned rows** (employee, employments, salaries, components, payroll
  details):
  - Read with `company.view`, or when the row belongs to
    `app.current_employee_id()`.
  - Write only with the matching edit permission (`employee.edit` or
    `compensation.edit`).
- **Payroll results** (runs, result lines, components, periods):
  - Read with `company.view`, or for the employee's own lines on
    **finalized** runs only. Small security-definer helpers check run status
    and ownership, so the policies don't recurse.
  - Draft, calculated and approved results are never visible to the employee.
  - Write only with `payroll.create`, `payroll.approve` or `payroll.finalize`
    (periods: `payroll.create`).
- **Company-wide tables** (rules, settings, gratuity, imports, invitations,
  filing register): read with `company.view`; write with the matching edit
  permission.
- **Membership links:** a trigger stops the runtime role from setting or
  changing `company_memberships.employee_id`; only invitation acceptance
  (a security-definer function) links a login to an employee.
- **Notifications:** visible only to the recipient.

The route layer checks the same permissions first, and returns 403 instead of
an empty result. Hiding navigation in React is a convenience, never a control.

**Threat model.** These policies protect against a missing `WHERE`, a wrong
route permission or a new route that forgets its check. They don't protect
against a compromised runtime that can set its own settings. That is the same
assumption the tenant boundary already makes with `app.current_company_id`.

### Sensitive fields

When a response includes NRC, passport, TPIN or bank fields, the request
appends an `employee.sensitive-viewed` audit event. The event names the
employee and the field groups returned, never the values. Field-level
encryption of these values is planned with the Phase 2 profile work, using the
`DATA_ENCRYPTION_KEY` from ADR 0016.

### Account security

- **MFA:**
  - TOTP (RFC 6238) is required for any account holding Owner or Administrator
    in an active company. The secret is encrypted with AES-256-GCM, and there
    are 10 single-use recovery codes, stored as digests.
  - `resolve_company_authorization` refuses an Owner or Administrator
    membership on a session that hasn't verified MFA, so a promotion takes
    effect on the next request.
- **Password reset:**
  - Tokens are single-use and expire after 30 minutes. Only their digests are
    stored, and requests always get a generic response.
  - Completing a reset revokes every session for that account.
- **Sessions:** people can list their own sessions and sign out everywhere
  else. Changing the password revokes the other sessions.

### Invitations (security review, 30 November 2026)

- **Lifetime:** company and employee invitations last 48 hours. A database
  CHECK holds new rows to that; older 7-day rows keep their expiry.
  Workspace invitations (ZamPayroll's own, for new companies) keep 7 days.
- **Tokens:** single use, stored only as SHA-256 digests, carried in the URL
  fragment so browsers don't send them to the server, encrypted in the email
  outbox and cleared once sent. Request logs record the method only.
- **Employee number:** accepting an employee invitation also needs the
  employee number the employer assigned, compared without case or surrounding
  spaces. A wrong or missing number gets the same 404 as an invalid token. The
  check runs in its own transaction, so wrong guesses count even though the
  request fails. After five wrong numbers the invitation stops working, and
  each wrong guess appends `team.invitation-number-rejected`. The email says a
  number is needed but never contains it; the employer passes it on
  separately.
- **Role ceiling:** nobody may grant a role unless they hold its grant
  permission **and** every permission the role carries. `canGrantRole` checks
  this in the API, and `app.can_grant_role` checks it again in the invitations
  RLS policy, so a route mistake can't let an HR Manager create an
  Administrator invitation.
- **Rate limits:** creating and revoking invitations is limited to 10 per
  minute per client. Sign-in is limited per client address (5 per minute)
  **and** per normalized account email (10 per 15 minutes, in memory, per API
  process). Unknown emails are counted the same way, so the limit reveals
  nothing about which accounts exist.
- **What responses reveal:** reset requests always get the same 202. Creating
  an invitation can say an address already belongs to the company, which the
  inviter can see in the team list anyway. The accept screen distinguishes
  "wrong password for your existing account" from "choose a new password";
  only the holder of a valid token (and employee number) can reach it, and the
  inviter already knows the address.

### Employee payslips (30 November 2026)

Employees read their own finalized payslips through three self routes under
`/companies/:companyId/me/payslips` (list, detail, PDF), all with
`self.payslips.view`. Company-scoped paths stay, because every tenant route,
the route guard and the access matrix depend on them, and one login can
belong to several companies.

- **Whose payslips:** always the session's employee. Queries filter on
  `app.current_employee_id()` and finalized runs explicitly, not only through
  RLS: Owners and Administrators also hold `self.*` and can read every line
  through `company.view`. Without a linked employee the list is empty.
- **One answer for "not yours":** a colleague's payslip, the employee's own
  unfinalized month, another company's payslip and a random id all return the
  same 404, so guessing ids reveals nothing.
- **What employees see:** basic salary, allowances, PAYE, NAPSA and NHIMA
  (employee shares), other deductions, gross, taxable income, total
  deductions and net pay, built from the run's immutable snapshots. Employer
  contributions, employer cost, NRC, TPIN, NAPSA, NHIMA and bank numbers are
  left out of the JSON. The PDF reuses the payroll PDF generator without the
  employer contributions section; it keeps the employee's own TPIN, NAPSA and
  NHIMA numbers, as Zambian payslips usually do (open question S12).
- **Audit:** viewing one's own payslip on screen isn't audited; each PDF
  download appends `payroll.document-downloaded` with `kind=own-payslip`.

### Former employees (30 November 2026)

The owner chose this default; it is open question P9. An archived employee's
login keeps read-only access to their own profile and finalized payslips, so
a leaver can still fetch their payslips. HR (`employee.invite`) disables the
login from the employee's profile through `app.disable_employee_login`, which
suspends an employee-only membership, revokes any waiting invitation for that
employee and appends `team.employee-login-disabled`. A login that also holds a
staff role is refused (409) and stays with Team (`users.manage`). Membership
rows now have their own restrictive policy: company-wide reads need
`company.view`, otherwise only your own row is visible, and writes need
`users.manage`.

### Verification

- A route access test collects every `/companies/:companyId/...` route through
  Fastify's `onRoute` hook, so new routes are covered without being listed. For
  each route it asserts:
  - 401 without a session
  - 403 for a member of another company
  - 403 without CSRF on writes
  - 403 for an Employee-only member, except on self routes
- Cross-employee tests run at both the route and SQL level: as employee A, B's
  rows come back as zero rows or 403.

## Consequences

- Adding a permission or role takes a migration plus a change to `rbac.ts`, and
  the parity test enforces both.
- Every tenant route has to name a permission from the catalogue.
- Owners and Administrators need an authenticator app. Since December 2026 so
  do HR Managers, Payroll Managers and Accountants, who see company-wide pay
  and bank data (ADR 0007 amendment).
- Policies now call small STABLE functions. These are cheap, but row-heavy
  queries should keep company-wide permission checks out of per-row subqueries.
