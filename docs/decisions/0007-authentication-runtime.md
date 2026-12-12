# ADR 0007: Cookie session authentication runtime

- Status: Accepted
- Date: 2026-09-04

## Context

Business workflows cannot safely open until the API can establish a user
identity without trusting client-supplied identity or tenant headers. Global
account, credential, and session tables are intentionally hidden from normal
runtime SQL, so authentication needs a narrow database boundary as well as
HTTP controls.

## Decision

- Expose registration, login, session restoration, and logout under
  `/api/auth`.
- Validate and normalize account and company inputs through the domain layer,
  require a minimum-length non-blocklisted password, and store only an Argon2id
  verifier.
- Create a company's first user, owner membership, owner role, and fixed MVP
  permission set atomically through a security-definer database function.
- Store opaque session and CSRF token digests only. Send the session token in an
  HttpOnly, SameSite=Strict cookie and the independently generated CSRF token in
  a readable SameSite=Strict cookie and response body.
- Require both the CSRF cookie and matching `X-CSRF-Token` header for logout.
  The same check will be required for later state-changing business routes.
- Apply separate idle and absolute session expiration, bounded by validated
  environment settings. Sliding activity can extend only the idle boundary and
  never the absolute boundary.
- Return one generic response for unknown accounts, bad passwords, locked
  accounts, and inactive accounts. Verify a dummy Argon2id hash for unknown
  accounts to reduce a simple timing distinction.
- Lock a known credential for fifteen minutes after five consecutive failures,
  rate-limit public registration and login endpoints, and audit successful
  registration/login/logout plus denied login attempts.
- Keep direct runtime access to credential, session, and audit tables revoked.
  Grant only the reviewed security-definer functions needed by the API.
- Do not infer tenant authorization from the session alone. Session restoration
  returns only active company memberships; later tenant routes must resolve the
  requested company to one of those memberships and load permissions inside
  the tenant transaction.

## Consequences

- Authentication requests now exist, but company, workforce, compensation,
  payroll, and reporting commands remain closed until authorization and audit
  middleware are complete.
- Password-reset tokens, email delivery, session management screens, MFA, and
  account invitations remain later authentication work.
- `SESSION_COOKIE_SECURE` is false for loopback HTTP development. It must be set
  to true behind production HTTPS; the repository still does not provide TLS
  termination.
- The built-in blocklist is a small local baseline. A maintained compromised-
  password source can be injected through the existing `PasswordBlocklist`
  contract without changing route behavior.

## Amendment (12 December 2026): session refresh never waits

Each request used to refresh its session row inside its own transaction and
keep that row lock until the transaction ended, so parallel requests from one
person queued behind each other and a slow one made the rest fail with a
statement timeout. `resolve_company_authorization` and
`resolve_authenticated_session` now read the session with a plain snapshot
read and refresh it with `FOR UPDATE SKIP LOCKED`: if another transaction
holds the row, it is already refreshing or revoking the same session, so the
refresh is skipped (migration `20261231000900_session_refresh_skip_locked`).
A request that starts after a logout or reset commits is still refused.
`session-refresh-concurrency.integration.test.ts` holds the row and checks
that requests are answered within the statement timeout.

## Amendment (12 December 2026): 8-character complex passwords

Owner decision: 15 characters was too long for the people who use the product.
A new password may now be 8 to 128 code points (after NFC). Under 15 it must
be complex: a letter, a number, and at least one of a symbol or space, both
capital and small letters, or a letter from a script without case (Chinese,
Arabic and others); and at least 5 different characters. Letters and numbers
count in any script, so Latin, Cyrillic and Chinese passwords are treated
alike. A passphrase of 15 or more needs no particular characters, as before,
so existing passphrases stay valid and nobody is asked to change theirs.

Because short "complex" passwords are mostly predictable ("Password1!",
"Zambia2026!"), the built-in blocklist now also refuses a password whose core,
after undoing common character swaps and dropping the digits and symbols at its
ends, is a common word or two (including Zambian places and payroll terms), a
keyboard or alphabet run, a repeated unit, or has fewer than 4 letters.

Trade-off, recorded for the owner: NIST SP 800-63B-4 asks for 15 characters
when a password is the only factor and 8 when it is used with a second factor,
and discourages composition rules. To keep the 8-character option safe, every
role that can see company-wide pay or bank data must use two-step sign-in:
Owner, Administrator, HR Manager, Payroll Manager and Accountant (migration
`20261231001000_two_step_for_pay_data_roles.sql`, `requiresMfa` in `rbac.ts`).
Managers (leave only) and Employees (their own records) may sign in with the
password alone; for them the lockout (5 failures, 15 minutes), per-account rate
limits and Argon2id remain the protection.
