# Phase 2 plan: employee portal

_Written 1 December 2026 by the engineering lead. Phase 2 of the workforce
platform (ADR 0016) gives employees a portal. This plan sets the first slice in
detail and sketches the second; the owner approves the scope before slice 2
starts._

## What exists

- **Sign-in:** employees sign in through an HR invitation that needs their
  employee number. **My Work** shows their own payslips (ADR 0017,
  `routes/me.ts`). Former employees keep read-only access until HR disables
  the login.
- **Employee data:**
  - `app.employees` holds only the name, number and status.
  - Payroll identity and bank details sit in
    `app.employee_payroll_details.details` (jsonb: TPIN, NAPSA, NHIMA, bank
    name, branch code, account name and number). Viewing them is audited
    (`employee.sensitive-viewed`).
  - There are **no contact details and no next of kin** anywhere.
- **Notifications:**
  - `app.notifications` holds in-app rows that only the recipient reads.
  - `app.email_outbox` is reached only through security-definer functions
    and drained by the API.
  - The existing kinds are payroll events.
- **Permissions:** the self-service permissions `self.profile.view`,
  `self.payslips.view`, `self.leave.request`, `self.documents.view` and
  `self.notifications.view` exist in the catalogue; only the first two are
  used.
- **Payment data comes from snapshots:** payment files and the payment
  schedule read bank details from each run's immutable input snapshot.
  Finalized payroll never changes when an employee's details change.

## Slice 1: profile completion with HR review, and notifications

_Status, 8 December 2026: built on `feature/employee-profile-requests`
(ADR 0020). Differences from this plan: the migration is
`20261224000000` (a later prefix was needed for ordering); only employees
file requests, so HR edits on someone's behalf wait for P23; employees see
the last four account digits with no reveal; the review queue sits at the
top of People rather than on Overview. Review fixes (ADR 0020): approval
is version-checked, pending requests are withdrawn when the employee is
archived or their login suspended, requests are capped at 10 per member a
day, and HR reads contact details from the person's profile._

### What the employee can do

In My Work, a **Your details** section shows their contact details, next of
kin and bank account. Only the last four digits of the account number are
shown; the employee can reveal the full number with an audited view, as HR
does. Each section has **Suggest a change**, which opens a short form. The
change becomes a **request** that HR reviews; nothing the employee types
changes a live record. While a request is pending the section shows "Waiting
for HR review", and the employee can withdraw it.

| Section      | Fields                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------- |
| Contact      | Personal phone, personal email, residential address (one free-text address, town, province)                          |
| Next of kin  | Full name, relationship, phone; optionally a second person                                                           |
| Bank account | Bank name, branch, account name, account number (bank-neutral; no bank-specific validation beyond digits and length) |

The employee cannot change their legal name, employee number, NRC, TPIN,
NAPSA or NHIMA numbers, employment or pay. Those stay HR or payroll
decisions, and the screen says to ask HR.

### What HR does

HR here means holders of `employee.edit`.

- **Queue:** a **Changes to review** list (also counted on Overview and in
  notifications), plus a panel on each person's profile.
- **Review:** each request shows current and proposed values side by side,
  with approve or reject. A reject needs a short reason, which the employee
  sees.
- **Approving applies the change** in the same transaction, with the
  record's version check.
  - Contact details and next of kin go into the new contact table.
  - Bank details go into `employee_payroll_details` with its version bumped.
- **Bank changes are a payroll-diversion risk.** So:
  - approving one needs `employee.edit` **and** `employee.sensitive.view`;
  - the approver can't be the requester (a member reviewing their own
    request is refused, even an Owner);
  - the employee's sign-in email gets an alert when a bank change is
    requested and again when it is approved or rejected, so a hijacked
    login is noticed.
- **Open runs:** a bank change approved while a run that includes the
  employee is calculated or approved but not finalized makes that run stale.
  - The run must be recalculated before it can be finalized, as with any
    input change; fingerprinting already covers this, so it needs a test.
  - The approval screen warns about this.

### Data

Migration prefix `20261222000000`.

- **`app.employee_contact_details`:** one row per employee, keyed on
  `(company_id, employee_id)`.
  - Typed, CHECK-constrained columns for phone, personal email, address,
    town, province, and next of kin 1 and 2 (name, relationship, phone).
  - Plus `version`.
  - Forced RLS.
  - Read: the employee (own row through `app.current_employee_id()`), or
    holders of `employee.sensitive.view`. Contact details and next of kin
    are personal data, so they are treated like NRC and bank details:
    viewing another person's is audited.
  - Write only through the approval function.
  - No DELETE grant.
- **`app.employee_profile_requests`:**
  - **Columns:**
    - `id`, `company_id`, `employee_id`;
    - `section` (`contact`, `next_of_kin` or `bank`);
    - `proposed` (jsonb, validated per section, size-limited);
    - `status` (`pending`, `approved`, `rejected` or `withdrawn`);
    - `requested_by_membership_id`, `reviewed_by_membership_id`,
      `review_note`;
    - `created_at`, `decided_at`.
  - **Rules:**
    - At most one pending request per employee and section (partial unique
      index).
    - A decided request is immutable (trigger).
    - The `requested_by` membership must be the employee's own login, or an
      HR member acting for them.
  - **RLS:** an employee sees their own; holders of `employee.edit` see the
    company's. Bank proposals are visible only with
    `employee.sensitive.view`.
  - **Stored values:** proposed bank numbers sit in jsonb unencrypted, as
    the live details do today. Field-level encryption (P4) remains the
    planned fix for both.
- **Approval:** reviewed security-definer functions
  `app.decide_profile_request(...)` and `app.withdraw_profile_request(...)`.
  - Each checks the permission, the approver-is-not-requester rule and the
    record versions, applies the change, and appends the audit event, in one
    transaction.
  - `REVOKE ALL ... FROM PUBLIC`.

### API

All under `/api/companies/:companyId`, each with `config.permission` and
`withAuthorizedCompanyTransaction`, CSRF on writes, and strict schemas.

| Method and path                                 | Permission                             | Notes                                                      |
| ----------------------------------------------- | -------------------------------------- | ---------------------------------------------------------- |
| `GET /me/profile`                               | `self.profile.view`                    | Own details (bank number masked), own pending requests     |
| `POST /me/profile/requests`                     | `self.profile.edit` (new)              | Body: section and proposed values; never an employee id    |
| `POST /me/profile/requests/:requestId/withdraw` | `self.profile.edit`                    | Own pending request only; anything else is the same 404    |
| `GET /profile-requests?status=pending`          | `employee.edit`                        | The review queue; bank rows need `employee.sensitive.view` |
| `GET /employees/:employeeId/contact-details`    | `employee.sensitive.view`              | Audited view                                               |
| `POST /profile-requests/:requestId/approve`     | `employee.edit` (+ sensitive for bank) | Version-checked; warns on open runs                        |
| `POST /profile-requests/:requestId/reject`      | `employee.edit` (+ sensitive for bank) | Needs a reason                                             |

The new permission `self.profile.edit` goes to the Employee role and to every
role that already holds `self.profile.view`, through a migration on the
catalogue tables. ADR 0017's role table is updated.

### Notifications

The kinds are new typed values in `notifications.ts`, and the templates are in
`templates.ts`.

- **Params never carry personal values.** They hold the request id and the
  section only. The screen fetches names through RLS when it renders a
  notification. A test checks the params of every new kind.
- **`profile.change-requested`:**
  - in-app to every member who can review it (holders of `employee.edit`,
    and only holders of `employee.sensitive.view` for bank changes);
  - email to the same people through `enqueueEmail`, in the same
    transaction.
- **`profile.change-approved` and `profile.change-rejected`:** in-app and
  email to the employee.
- **`profile.bank-change-alert`:** email to the employee's sign-in address
  when a bank change is requested, approved or rejected, even if they made
  the request themselves.
- **Unchanged:** the outbox, encryption and drain. No SMS or WhatsApp; both
  are out of scope.
- **Notification preferences** (P8) are not in this slice.

### Audit

New typed events: `employee.profile-change-requested`, `-approved`,
`-rejected`, `-withdrawn`, and `employee.contact-details-viewed`. Metadata
holds the request id and section only.

### Tests (negative cases first)

**Integration, through HTTP and directly as the runtime role with
`test/helpers/tenant-context.ts`:**

- **Another employee's data:** employee A can't read employee B's contact
  details, requests or bank details, through any route or by direct SQL. The
  routes return the same 404 as "not found".
- **Spoofing:** A can't create a request for B. A request body carrying
  `employeeId` is rejected (400).
- **Reviewing:** A can't approve or reject any request, their own included.
  Neither can a Manager or an Accountant (403).
  - An HR Manager approving their own request is refused.
  - An HR member without `employee.sensitive.view` can't see or approve a
    bank request.
- **Other companies:** company A's HR gets 404 on company B's request id.
- **Live records:** an employee can't write `employee_contact_details` or
  `employee_payroll_details` directly; the grants deny it.
- **Lifecycle:** a decided request can't be changed. A second pending
  request for the same section is refused (409).
- **Notifications:**
  - only the recipient reads a notification;
  - params hold no personal values;
  - the email outbox stays unreadable by the runtime role;
  - the bank-change alert goes to the employee's sign-in address.
- **Open runs:** approving a bank change makes an open calculated run stale;
  finalization is refused until it is recalculated.
- **Former employees:** an archived employee can't create requests. They keep
  read-only access, per P9.
- **Route access:** the route-access matrix covers every new route
  automatically.

**Web unit tests:** the Your details form, the pending state, withdraw, and
the HR review panel.

**e2e** (`tests/e2e/employee-profile.spec.ts`, 360 px):

1. An employee suggests a bank change.
2. HR receives the notification and approves the change.
3. The employee sees the result.
4. A second employee can't see the first's details.

### UI

- **Built on the shared components and tokens** from the app redesign.
- **Where it goes:** My Work's Your details, the People profile panel, and
  the review queue reached from Overview and notifications.
- **Sequencing:** the UI waits until the redesigned People and My Work
  screens are merged, so it is built once.

### Order of work

1. ADR 0020 (0019 is the report-access ADR): profile change requests, bank-change
   controls, contact-data access.
2. Migration, then the domain and application code, then the routes with
   negative tests.
3. Notifications and email templates with tests.
4. UI, after the app redesign's People and My Work screens are merged.
5. Docs: `payroll-workflows.md` or a new `docs/employee-portal.md`,
   `SECURITY.md` (bank-change controls), and the open questions.

## Slice 2 (deferred): leave and documents

Started only with owner approval and budget.

- **Leave** (ADR 0016):
  - company-defined leave types, entitlements and balances;
  - requests from My Work, approval by a line manager or HR;
  - approved unpaid leave becomes a payroll input only through the approved
    pay-input path.
  - **Blocked on statutory defaults:** S11 (Employment Code Act
    entitlements). Until it is answered, companies enter their own
    entitlements and nothing is prefilled.
- **Documents:**
  - private files per employee (contract, letters), with sharing and
    acknowledgement;
  - needs an ADR on storage (database versus object storage), size limits,
    virus scanning and retention (P5, P16).

## Open questions this plan adds

- **P21:** should a bank change also need a second HR approver, or a
  cooling-off period before it applies? The slice ships with one reviewer
  plus the employee email alert.
- **P22:** next of kin: what lawful basis and notice cover holding a third
  party's details (Data Protection Act 2021)? Is a second next of kin
  needed?
- **P23:** should HR be able to edit contact details directly, without a
  request? The slice routes every change through a request, including HR
  edits made on an employee's behalf, so one audit trail covers all of them.
