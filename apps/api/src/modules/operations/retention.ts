import type { FastifyInstance } from 'fastify';

import type { Database } from '../../infrastructure/database.js';

/** ADR 0031: how often retention runs, and the first run after start. */
export const retentionIntervalMs = 24 * 60 * 60 * 1000;
const firstRunDelayMs = 10 * 60 * 1000;

/** Applies the retention periods once; returns counts only. */
export async function applyRetention(
  database: Database,
): Promise<Record<string, number>> {
  return database.withSystemTransaction(
    async (transaction) =>
      (
        await transaction.query<{ result: Record<string, number> }>(
          'SELECT app.apply_retention() AS result',
        )
      ).rows[0]!.result,
  );
}

/** What retention would remove now; changes nothing. */
export async function previewRetention(
  database: Database,
): Promise<Record<string, number>> {
  return database.withSystemTransaction(
    async (transaction) =>
      (
        await transaction.query<{ result: Record<string, number> }>(
          'SELECT app.preview_retention() AS result',
        )
      ).rows[0]!.result,
  );
}

/**
 * Runs retention daily from whichever process runs background jobs (the API
 * or the worker, ADR 0035); stops when the app closes. In "dry-run" mode, the
 * default, it only logs what it would remove.
 */
export function startRetention(
  app: FastifyInstance,
  database: Database,
  mode: 'dry-run' | 'apply',
): void {
  const run = () =>
    void (
      mode === 'apply' ? applyRetention(database) : previewRetention(database)
    )
      .then((counts) =>
        app.log.info(
          {
            event: mode === 'apply' ? 'retention_applied' : 'retention_dry_run',
            ...counts,
          },
          mode === 'apply'
            ? 'Retention applied'
            : 'Retention dry run: nothing was removed',
        ),
      )
      .catch(() =>
        app.log.error({ event: 'retention_failed' }, 'Retention run failed'),
      );
  const first = setTimeout(run, firstRunDelayMs);
  const timer = setInterval(run, retentionIntervalMs);
  first.unref();
  timer.unref();
  app.addHook('onClose', async () => {
    clearTimeout(first);
    clearInterval(timer);
  });
}
