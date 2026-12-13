# ADR 0029: Sealed employee identifiers at rest

- Status: Accepted
- Date: 2026-12-09
- Answers: P4 (which fields, and how they are searched)

## Context

NRC, TPIN and bank account numbers are the identifiers most useful to a
fraudster and most harmful to employees if a database copy leaks (a stolen
backup, a mistaken export, an over-privileged operator). Storage encryption
by the hosting provider protects disks, not a dump read with valid
credentials. The import wizard must still find an existing employee by NRC or
TPIN.

## Decision

1. **Fields.** `nrc`, `tpin` and `accountNumber` in
   `employee_payroll_details.details`, and `accountNumber` in a bank change
   request's `proposed`. Other identifiers (NAPSA and NHIMA numbers, bank and
   branch names) stay plain: they are needed on statutory working schedules
   and carry less risk. Revisit with P6.
2. **Format.** `enc:v1:<key id>.<iv>.<tag>.<ciphertext>`: AES-256-GCM through
   the existing keyring (`DATA_ENCRYPTION_KEY`, ADR 0016), with the field name
   as authenticated data so a value cannot be moved to another field. The
   API seals before writing and opens after reading; the database never sees
   the key.
3. **Search.** NRC and TPIN also get a blind index (`nrcIndex`, `tpinIndex`):
   HMAC-SHA256 of the normalized value under a key derived from each
   encryption key with HKDF. The import lookup sends the indexes under every
   configured key, so rotation does not break matching.
4. **Payroll snapshots.** New runs copy the identifiers into the input
   snapshot exactly as stored, sealed, so preparing again gives the same
   fingerprint (approval staleness still works) and snapshots are protected
   too. Payslips, registers, statutory schedules, payment files and the annual
   working paper open them when they are generated.
5. **Existing data.** Plain values written before this change still read
   correctly and are sealed the next time the record is saved, or all at once
   with `npm run access:workspace --workspace @zampayroll/api -- reseal-identifiers`
   (operator connection, real `DATA_ENCRYPTION_KEY` required). Saving a value
   that has not changed keeps its ciphertext, so a calculated run is not made
   stale by an unchanged save. **Finalized
   snapshots are never rewritten** (immutability outranks this); they rely on
   storage encryption and on the database access controls.
6. **Approval of bank changes.** The API seals the proposed account number;
   `app.decide_profile_request` copies it unchanged. The request check accepts
   a sealed value (the API validated the digits first).

## Consequences

- **The key is now needed to read payroll identifiers.** Losing
  `DATA_ENCRYPTION_KEY` loses every sealed NRC, TPIN and account number.
  Store it in the secrets manager with its own backup, separate from database
  backups (docs/operations-runbook.md section 3).
- Without a configured key, development and tests use a per-process key:
  sealed values written by one process cannot be read by the next. Set
  `DATA_ENCRYPTION_KEY` in `.env` for a persistent local database.
- Uploaded import files and comparison grids hold whatever the customer
  uploaded, plain, until they expire (24 hours, 30 days).
- SQL can no longer filter on these fields except by blind index.
