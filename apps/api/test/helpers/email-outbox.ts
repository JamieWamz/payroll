import {
  processEmailOutbox,
  type OutboxDependencies,
} from '../../src/modules/notifications/outbox.js';

/**
 * Sends every email that is due now, however many there are. The outbox is
 * shared by the whole database and hands out at most 50 at a time, oldest
 * first, so one pass can miss a test's own email when other suites have left
 * theirs queued. Failed emails wait for their next attempt, so this ends.
 */
export async function drainEmailOutbox(
  dependencies: OutboxDependencies,
): Promise<void> {
  for (let pass = 0; pass < 100; pass++) {
    const { sent, failed } = await processEmailOutbox(dependencies, 50);
    if (sent + failed === 0) return;
  }
  throw new Error('The email outbox did not empty');
}
