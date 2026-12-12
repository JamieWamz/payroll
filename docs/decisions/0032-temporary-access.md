# ADR 0032: Temporary access for implementation partners

- Status: Accepted
- Date: 2026-12-09

## Context

docs/business-context.md plans remote onboarding with "a time-limited,
audited implementation role the customer can grant". Someone setting a
company up (the ZamPayroll team or an accounting firm) needs real access for a
few weeks, and that access must not outlive the job.

## Decision

1. **Any role, with an end date.** Rather than a new role, any non-Owner
   membership can carry `access_expires_at`. The Owner (or an Administrator,
   for roles they may grant) invites the partner with the role the work needs,
   usually Payroll Manager or HR Manager, then limits access in **Team →
   Temporary access** to a day between tomorrow and 30 days ahead (start of
   that day, Lusaka time). It can be removed, shortened or extended within
   the same window; the partner cannot change their own. A member whose own
   access is time-limited cannot invite anyone or change any limit, so a
   partner cannot leave behind a login without an end date (review fix).
   Expired members get no notices or member emails.
2. **Enforced at the resolver.** `app.resolve_company_authorization` treats a
   membership past its end as inactive, so every route and RLS policy refuses
   it at once (403), with no job to run. The membership, its history and its
   audit trail stay.
3. **Audited.** Limiting and removing the limit are audited
   (`team.member-access-limited` with the date, `team.member-access-unlimited`),
   as are suspension and restoration. Everything the partner does is audited
   under their own login like any member.
4. **Two-step sign-in** follows the role (Owner and Administrator require
   it); partners given those roles must set it up.

## Consequences

- An Owner revokes a partner at any time by suspending them (immediate) or
  by setting an end date (automatic).
- Owners themselves cannot be time-limited; a company always keeps one active
  Owner.
