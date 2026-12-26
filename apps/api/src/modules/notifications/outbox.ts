import { randomUUID } from 'node:crypto';

import type { FastifyInstance } from 'fastify';

import { documentBrand } from '../../config/brand.js';
import type { Environment } from '../../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../../infrastructure/database.js';
import type { DataKeyring } from '../../shared/security/data-encryption.js';
import type { EmailSender } from './email-sender.js';
import {
  emailTemplates,
  renderEmail,
  type EmailTemplate,
} from './templates.js';

const secretPurpose = 'email-outbox-secret';

export interface QueuedEmail {
  /** Null for account mail (password reset) that belongs to no company. */
  readonly companyId: string | null;
  readonly to: string;
  readonly template: EmailTemplate;
  readonly params?: Readonly<Record<string, string>>;
  /** A one-time token for the link; stored encrypted until the email is sent. */
  readonly secret?: string;
}

/** Queues an email inside the caller's transaction, so it commits with it. */
export async function enqueueEmail(
  transaction: TenantTransaction,
  keyring: DataKeyring,
  email: QueuedEmail,
): Promise<void> {
  await transaction.query(
    'SELECT app.enqueue_email($1, $2, $3, $4, $5::jsonb, $6)',
    [
      randomUUID(),
      email.companyId,
      email.to,
      email.template,
      JSON.stringify(email.params ?? {}),
      email.secret === undefined
        ? null
        : keyring.encrypt(email.secret, secretPurpose),
    ],
  );
}

interface ClaimedEmail {
  id: string;
  to_address: string;
  template: string;
  params: Record<string, unknown>;
  secret_ciphertext: string | null;
  attempts: number;
}

export interface OutboxDependencies {
  readonly database: Database;
  readonly sender: EmailSender;
  readonly keyring: DataKeyring;
  readonly environment: Environment;
}

/**
 * Sends due messages once. Failures retry with backoff up to five attempts;
 * only an error code is recorded, never the address or the message text.
 */
export async function processEmailOutbox(
  dependencies: OutboxDependencies,
  batchSize = 10,
  /** Checked before each claim; false stops cleanly (shutdown). */
  keepGoing: () => boolean = () => true,
): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  // One message per claim: its 120-second lease always outlasts one send
  // (SMTP timeouts total at most 50 s), so a second process can never pick
  // up a message that is still being sent (ADR 0035).
  for (let index = 0; index < batchSize && keepGoing(); index += 1) {
    const message = (
      await dependencies.database.withSystemTransaction(
        async (transaction) =>
          (
            await transaction.query<ClaimedEmail>(
              'SELECT * FROM app.claim_email_batch($1, $2)',
              [1, 120],
            )
          ).rows,
      )
    )[0];
    if (!message) break;
    let errorCode: string | null = null;
    try {
      if (!(emailTemplates as readonly string[]).includes(message.template))
        throw Object.assign(new Error('Unknown template'), {
          code: 'unknown_template',
        });
      const params = Object.fromEntries(
        Object.entries(message.params).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      );
      const secret =
        message.secret_ciphertext === null
          ? undefined
          : dependencies.keyring.decrypt(
              message.secret_ciphertext,
              secretPurpose,
            );
      const rendered = renderEmail(
        message.template as EmailTemplate,
        params,
        secret,
        {
          productName: documentBrand.productName,
          webOrigin: dependencies.environment.WEB_ORIGIN,
        },
      );
      await dependencies.sender.send({ to: message.to_address, ...rendered });
      sent += 1;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      errorCode =
        typeof code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(code)
          ? code
          : 'send_failed';
      failed += 1;
    }
    await dependencies.database.withSystemTransaction((transaction) =>
      transaction.query('SELECT app.complete_email($1, $2, $3, $4)', [
        message.id,
        errorCode === null,
        errorCode,
        randomUUID(),
      ]),
    );
  }
  return { sent, failed };
}

/** Polls the outbox from the API process and stops when the app closes. */
export function startEmailOutbox(
  app: FastifyInstance,
  dependencies: OutboxDependencies,
): void {
  let current: Promise<void> | undefined;
  let stopping = false;
  const tick = () => {
    if (current || stopping) return;
    current = processEmailOutbox(dependencies, 10, () => !stopping)
      .then(({ failed }) => {
        if (failed > 0)
          app.log.warn({ failed }, 'Some emails could not be sent yet');
      })
      .catch(() => app.log.error('Email outbox run failed'))
      .finally(() => {
        current = undefined;
      });
  };
  const timer = setInterval(
    tick,
    dependencies.environment.EMAIL_OUTBOX_POLL_MS,
  );
  timer.unref();
  // On shutdown, claim nothing new and finish the message being sent, so a
  // restart never leaves one waiting out its lease (ADR 0035).
  app.addHook('onClose', async () => {
    stopping = true;
    clearInterval(timer);
    await current;
  });
}

/** Counts and ages only: no addresses, templates or companies. */
export interface EmailOutboxStatus {
  pending: number;
  sending: number;
  failedLast24Hours: number;
  leaseExpired: number;
  oldestWaitingSeconds: number;
}

export async function emailOutboxStatus(
  database: Database,
): Promise<EmailOutboxStatus> {
  return database.withSystemTransaction(
    async (transaction) =>
      (
        await transaction.query<{ status: EmailOutboxStatus }>(
          'SELECT app.email_outbox_status() AS status',
        )
      ).rows[0]!.status,
  );
}

/** How long email may wait before the monitor warns. */
export const outboxWaitWarningSeconds = 15 * 60;

/**
 * Logs the outbox's state every five minutes: a warning when email is
 * failing or waiting too long, so log alarms can pick it up (ADR 0035).
 */
export function startOutboxMonitor(
  app: FastifyInstance,
  database: Database,
): void {
  const check = () =>
    void emailOutboxStatus(database)
      .then((status) => {
        const unhealthy =
          status.failedLast24Hours > 0 ||
          status.oldestWaitingSeconds > outboxWaitWarningSeconds;
        app.log[unhealthy ? 'warn' : 'info'](
          { event: 'email_outbox_status', ...status },
          unhealthy ? 'Email outbox needs attention' : 'Email outbox status',
        );
      })
      .catch(() =>
        app.log.error(
          { event: 'email_outbox_status_failed' },
          'Email outbox status check failed',
        ),
      );
  const timer = setInterval(check, 5 * 60 * 1000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
