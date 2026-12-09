# ADR 0028: Payslip notices after finalization

- Status: Accepted
- Date: 2026-12-09
- Answers: P8

## Context

Employees should know when their payslip is ready without HR sending
messages by hand. The database email outbox (ADR 0016) already queues mail in
the same transaction as a change and retries with backoff (five attempts).

## Decision

1. **Automatic, in the finalizing transaction.** Finalizing a run calls
   `app.queue_payslip_notices(run)`: for every person in the run with an
   active login it writes one in-app notification (`payslip.ready`) and one
   outbox email (`payslip-ready`), and records a `payslip_deliveries` row for
   everyone in the run. One set-based statement, so batching (ADR 0021)
   holds. A run is queued once; reversed or cancelled runs are refused.
2. **No pay data by email.** The email says the payslip is ready and links to
   sign-in. It carries no amounts and no PDF: email is not a private channel,
   and payslips stay behind sign-in and two-step rules. WhatsApp and
   attached PDFs are not built (no approved provider; see business context).
3. **Status and retry.** `app.payslip_delivery_status(run)` reports per
   person: no login, email pending, sending, sent or failed (with attempts
   and the error category), never addresses. `app.resend_payslip_notices(run)`
   queues a new email for failed ones and for people who got a login after
   finalization (at most ten resends each). Status needs `payroll.view`;
   resending needs `payroll.finalize` and is audited.
4. **People without a login** are listed so HR can invite them; until then
   they get their payslip as before (downloaded by HR).
