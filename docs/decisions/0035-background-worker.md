# ADR 0035: A separate background worker

- Status: Accepted
- Date: 2026-12-13
- Amends: ADR 0016 (one API process), ADR 0031 (retention runs as a dry run by default)

## Context

The API process sends queued email (the database outbox, ADR 0016) and runs
the daily retention job (ADR 0031) on timers. On the production VM (ADR 0034:
2 ARM cores, 8 GB) a long payroll calculation or PDF batch shares the event
loop with those timers, a restart of the API to release a fix also stops
email, and nothing reports when email is stuck. The approved deployment for
January 2027 runs the jobs in their own container.

## Decision

1. **Same code, separate process.** `apps/api/src/worker.ts`
   (`dist/worker.js` in the API image) starts the outbox sender, the outbox
   monitor and the retention job, with no HTTP listener. It reuses the
   existing job functions unchanged. `BACKGROUND_JOBS=worker` on both the API
   and the worker moves the jobs out of the API; the default, `in-process`,
   keeps development and the existing Compose stack as they were. The worker
   refuses to start unless `BACKGROUND_JOBS=worker`.
2. **No new datastore or queue.** The outbox stays a PostgreSQL table. The
   worker connects as the runtime role (`zampayroll_app`) and reaches the
   outbox and retention only through the existing security-definer
   functions, so its privileges are the API's, not more.
3. **Job safety.**
   - Locking: `app.claim_email_batch` takes rows with `FOR UPDATE SKIP LOCKED`
     and gives each a 120-second lease; two processes never claim the same
     message at the same time.
   - One message per claim, with SMTP timeouts totalling at most 50 seconds
     (`smtpUrlWithTimeouts`), so a lease cannot expire while that message is
     still being sent. A test drains the outbox from two processes at once and
     checks every email is sent exactly once.
   - Retries: exponential backoff, five attempts, then `failed` with an audit
     event (`notification.email-failed`) and only an error code.
   - Recovery: a message claimed by a process that dies becomes due again
     when its lease ends. `app.complete_email` ignores a message that is no
     longer `sending`, so a late completion cannot overwrite a newer one.
   - Residual risk: if the process dies after the SMTP server accepted a
     message but before it is marked sent, that one message is sent again
     after the lease. SMTP offers no idempotency key; this at-least-once
     window is accepted and documented.
4. **Monitoring.** `app.email_outbox_status()` returns counts and ages only
   (pending, sending, failed in 24 hours, expired leases, oldest waiting
   time). The worker logs it every five minutes as `email_outbox_status`, at
   warning level when anything failed or email waited over 15 minutes. The
   worker writes `/tmp/worker-heartbeat` every 30 seconds; its container
   health check fails when that is older than two minutes.
5. **Retention never deletes by default.** `RETENTION_MODE` is `dry-run`
   unless set to `apply` deliberately. A dry run calls
   `app.preview_retention()`, which counts with the same conditions as
   `app.apply_retention()` and changes nothing, and logs
   `retention_dry_run`. A test checks the preview matches what applying
   removes. Production starts in dry-run until the owner approves retention
   periods (open questions P5 and P9).

## Consequences

- Production runs two containers from the API image (api and worker) and
  about 384 MB more memory.
- A worker that is down only delays email and retention; the API keeps
  working, and queued email is sent when the worker returns.
- Running both the API and the worker with `in-process` jobs is safe (the
  locking above) but wasteful; the production Compose file sets `worker` on
  both.
