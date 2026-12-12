# ADR 0030: Recovering an account that lost two-step sign-in

- Status: Accepted
- Date: 2026-12-09
- Answers: P7

## Context

Owners and Administrators must use two-step sign-in. Someone who loses both
their authenticator and their recovery codes cannot sign in. A company has
exactly one Owner, so nobody inside the company can vouch for them, and until
now the only way back was hand-written SQL by a database operator, with no
record and no notice to the person.

## Decision

1. **Operator step, not self-service.** Recovery stays with the operator (the
   ZamPayroll team), because an email-only or in-company reset would let
   whoever controls the mailbox, or an Administrator, take over the Owner.
2. **Identity check first, recorded outside the database.** The runbook
   (section 8) requires a video call with the person holding their NRC, a
   call-back to the company number on record, and, for an Owner, a second
   company signatory or the company's PACRA documents. The case reference
   (no personal details) is what the system records.
3. **One reviewed function.** `app.operator_reset_two_step(email, case)`:
   removes the two-step credential (the next sign-in must set it up again),
   marks unused recovery codes as used, revokes every session, writes
   `identity.two-step-reset-by-operator` to each of the person's companies'
   audit logs with the case reference, and emails the person. It is revoked
   from PUBLIC and from the runtime role; only the operator connection runs it,
   through `npm run access:workspace -- reset-two-step --email … --reference …
--confirm identity-checked`.
4. **The password is not reset.** If the password is also lost, the person
   uses the normal password reset after this step.

## Consequences

- Each Owner sees the reset in their audit log and by email, so a reset they
  did not ask for is visible at once.
- Losing an authenticator still costs a support call; that is deliberate.
