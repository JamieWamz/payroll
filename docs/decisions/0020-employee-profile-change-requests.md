# ADR 0020: Employee profile change requests

- Status: Accepted
- Date: 2026-12-08
- Amends: ADR 0016 (platform modules), ADR 0017 (role table)
- Plan: [docs/archive/phase-2-plan.md](../archive/phase-2-plan.md), slice 1

## Context

Phase 2 gives employees a portal. The first slice lets them keep their own
contact details, next of kin and bank account up to date. Until now nobody
held contact details or next of kin, and only HR could change bank details.

Letting an employee change where their pay goes is the main risk. If
someone takes over an employee's login, they can redirect that person's
pay (payroll diversion). The same takeover could also change a phone number
to cut off the warnings.

## Decision

1. **Nothing an employee types changes a live record.** An employee
   suggests a change to one section (`contact`, `next_of_kin` or `bank`).
   It is stored as a pending row in `app.employee_profile_requests`, and HR
   approves or rejects it. Only the reviewed security-definer function
   `app.decide_profile_request` applies a change. Withdrawals go through
   `app.withdraw_profile_request`. The runtime role may only SELECT and
   INSERT requests (through RLS), and may only SELECT contact details. It
   has no UPDATE or DELETE on either table.
2. **Employees only ask for themselves.** The RLS insert policy requires
   `self.profile.edit`. The employee must be `app.current_employee_id()`
   and the requester must be `app.current_membership_id()`, both set from
   the session. The request body is strict, so an `employeeId` (or any
   other field) is a 400.
3. **Reviewers.**
   - **Who reviews:** holders of `employee.edit`. A bank request is visible
     to them and decidable only with `employee.sensitive.view` as well;
     without it, the request is "not found".
   - **No self-review:** nobody reviews their own request, and nobody
     reviews a change to their own details, even an Owner. The function
     enforces both, and a CHECK constraint also refuses a reviewer who is
     the requester.
   - **Rejections:** a rejection needs a reason, which the employee sees.
   - **Decided requests:** a decided request never changes. A trigger
     enforces this, so it holds for the migrator role too.
   - **One at a time:** there is at most one pending request per employee
     and section, and at most 10 requests per member in 24 hours (each one
     emails the reviewers).
   - **What the reviewer saw:** approval sends the version of the record
     shown in the "Now" column, and is refused (409) if the record changed
     since, for example by a direct payroll-details edit.
   - **When access ends:** archiving the employee or suspending the login
     that made a request (HR's **Disable login**, or Team) withdraws its
     pending requests, and the function refuses to approve one for an
     inactive employee or requester. A pending bank change from a hijacked
     login therefore stops when HR disables that login (migration
     `20261225000000`).
4. **Bank changes are approved like any other change, with alerts.**
   - **Alerts:** the employee's sign-in address gets an email when a bank
     change is requested, approved or rejected, so a hijacked login is
     noticed.
   - **Account numbers:** the employee sees only the last four digits of
     the number on record and of their own proposal.
   - **Applying a change:** approving replaces the bank name, branch code,
     account name and account number in `employee_payroll_details`, bumps
     its version, and clears `bankCode`. The bank code belonged to the old
     bank, and payroll sets it again.
   - **Open runs:** a run that includes the employee and is calculated or
     approved, not cancelled and not finalized goes stale. The input fingerprint changes,
     so approval and finalization refuse it until it is recalculated. The
     review screen and the approve response say how many open runs are
     affected.
   - **Formats:** the bank fields are bank-neutral, with no bank-specific
     validation beyond 5–20 digits (ADR 0019). The database checks this,
     the required bank fields and every field's length too.
5. **Contact details and next of kin are personal data**, like NRC and bank
   details.
   - **Where they live:** `app.employee_contact_details`, one row per
     employee, with typed and length-limited columns.
   - **Who reads them:** the employee themselves, or holders of
     `employee.sensitive.view`, from **Show contact details** on the
     person's profile.
   - **Audit:** HR viewing them (the contact-details route or a request's
     values) appends `employee.contact-details-viewed`. Viewing a bank
     request's values appends `employee.sensitive-viewed` (fields `bank`).
6. **Notifications carry no personal values.**
   - **In-app:** the kinds are `profile.change-requested`,
     `profile.change-approved` and `profile.change-rejected`. Their params
     are the request id and section only.
   - **Email:** the templates are `profile-change-requested`,
     `profile-change-decided` and `profile-bank-change-alert`. Their params
     are the section, the decision or event, and the company name.
   - **Addresses:** the runtime role cannot read members' email addresses.
     Two definer functions cover what it needs:
     `app.profile_change_reviewers(section, employee)` returns reviewer
     membership ids only, and `app.enqueue_member_email` queues one of the
     three profile templates to an active member of the current company.
7. **New permission `self.profile.edit`**, granted to every role that has
   `self.profile.view` (all seven).
   - **Former employees:** it stops when an employee is archived. The
     authorization resolver keeps only `self.profile.view` and
     `self.payslips.view` for archived employees (P9). Archived employees
     can still read their details but cannot suggest changes; the trigger
     also refuses requests for an archived employee.

## API

| Method and path                                 | Permission                                           |
| ----------------------------------------------- | ---------------------------------------------------- |
| `GET /me/profile`                               | `self.profile.view`                                  |
| `POST /me/profile/requests`                     | `self.profile.edit`                                  |
| `POST /me/profile/requests/:requestId/withdraw` | `self.profile.edit`                                  |
| `GET /profile-requests?status=`                 | `employee.edit` (queue: name, number, section)       |
| `GET /profile-requests/:requestId`              | `employee.edit` + `employee.sensitive.view` (values) |
| `POST /profile-requests/:requestId/approve`     | `employee.edit` (+ sensitive for bank)               |
| `POST /profile-requests/:requestId/reject`      | `employee.edit` (+ sensitive for bank)               |
| `GET /employees/:employeeId/contact-details`    | `employee.sensitive.view`                            |

All are under `/api/companies/:companyId`. Every response is `no-store`.
A request the caller cannot have gets the same 404.

## Deliberately not in this slice

- **HR filing a change for an employee** (P23): the insert policy allows
  only self-requests. Holders of `compensation.edit` (Payroll Manager and
  above) keep editing payroll details, bank details included, directly on
  the profile, as before. Contact details and next of kin have no direct
  edit path yet; they come only from approved requests.
- **Revealing the full account number to the employee** (an audited view):
  the employee sees the last four digits only.
- **A second approver or a cooling-off period for bank changes** (P21).
- **Notification preferences** (P8), SMS and WhatsApp.

## Consequences

- Payroll stays correct by construction. Finalized runs read bank details
  from their immutable snapshots, and open runs go stale.
- A reviewer team of one (an Owner alone) cannot approve their own changes
  through this flow. They can still edit their own payroll and bank details
  on the profile (audited), but not their own contact details or next of
  kin until HR edits arrive (P23).
- Proposed bank numbers are stored unencrypted in jsonb, like the live
  details. Field-level encryption (P4) remains the planned fix for both.
