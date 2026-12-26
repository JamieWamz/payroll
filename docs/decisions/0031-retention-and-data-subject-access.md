# ADR 0031: Retention and data-subject access

- Status: Accepted
- Date: 2026-12-09
- Answers: P16; part of P5 and P17
- Amends: ADR 0015 (second sanctioned runtime delete)

## Context

The Data Protection Act No. 3 of 2021 expects personal data to be kept no
longer than needed and gives people the right to see what is held about
them. docs/data-protection.md proposed retention defaults; purging is a
runtime delete, which ADR 0015 limited to the import undo.

## Decision

1. **`app.apply_retention()`** is the second sanctioned runtime delete. It is
   a reviewed security-definer function with no arguments, run daily by the
   API (`modules/operations/retention.ts`, not under `NODE_ENV=test`):
   - notifications: deleted 12 months after creation;
   - sent or failed email: address and parameters cleared after 30 days, the
     row deleted after 90 days (payslip notices then read "cleared");
   - sessions: deleted 30 days after revocation or expiry;
   - password reset requests: deleted 30 days after use or expiry;
   - used recovery codes: deleted 30 days after use.
     It returns counts, which the API logs without personal data.
2. **Not purged, deliberately.** Audit events, payroll records and their
   snapshots, documents, leave, import history and invitations stay until the
   lawyer and accountant set their periods (P5, P9). Finalized payroll is
   immutable, so its eventual expiry would be anonymisation, which needs its
   own ADR.
3. **Right of access.** An employee downloads everything held about them as
   an employee in that company from **My Work → Download my data**
   (`GET /companies/:companyId/me/data-export`): record, employment history,
   payroll details with identifiers opened, contact details, leave, shared
   documents (metadata) and payslip summaries. Only their own rows (route
   filter and RLS); audited as `employee.data-exported`.
4. **Correction.** Employees correct contact, next-of-kin and bank details
   through reviewed requests (ADR 0020); HR corrects the rest. Finalized
   payslips are never edited: a wrong one is corrected forward or, if
   unfiled, reversed (ADR 0025).

## Consequences

- Retention periods are code, reviewed with each change, and listed in
  docs/data-protection.md.
- Registration with the Data Protection Commissioner and the cross-border
  position for the hosting region (P6) remain the owner's to settle.

## Amendment (13 December 2026): dry run by default

Retention now only reports what it would remove unless `RETENTION_MODE=apply`
is set (ADR 0035). `app.preview_retention()` counts with the same conditions
as `app.apply_retention()` and changes nothing; the job logs
`retention_dry_run`. Turning on `apply` in production waits for the owner's
approval of the retention periods (P5, P9).
