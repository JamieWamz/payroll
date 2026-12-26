// The background worker (ADR 0035): sends queued email and applies the daily
// retention rules, with no HTTP listener. It reuses the API's own job
// starters, so the jobs behave exactly as they do in-process. Run it with
// BACKGROUND_JOBS=worker on both the API and the worker.
import { writeFile } from 'node:fs/promises';
import Fastify from 'fastify';

import { loadEnvironment } from './config/environment.js';
import { createLoggerOptions } from './config/logger.js';
import { createPostgresDatabase } from './infrastructure/database.js';
import { createEmailSender } from './modules/notifications/email-sender.js';
import {
  startEmailOutbox,
  startOutboxMonitor,
} from './modules/notifications/outbox.js';
import { startRetention } from './modules/operations/retention.js';
import { createDataKeyring } from './shared/security/data-encryption.js';

/** Written every 30 seconds; the container health check reads its age. */
export const heartbeatFile = '/tmp/worker-heartbeat';

const environment = loadEnvironment();
if (environment.BACKGROUND_JOBS !== 'worker')
  throw new Error(
    'Set BACKGROUND_JOBS=worker for the worker and the API, so the jobs run in one place.',
  );
const database = createPostgresDatabase(environment);
// Fastify only for its logger and close hooks; nothing listens.
const app = Fastify({ logger: createLoggerOptions(environment) });
startEmailOutbox(app, {
  database,
  environment,
  keyring: createDataKeyring(
    environment.DATA_ENCRYPTION_KEY,
    environment.DATA_ENCRYPTION_PREVIOUS_KEYS,
  ),
  sender: createEmailSender(environment),
});
startRetention(app, database, environment.RETENTION_MODE);
startOutboxMonitor(app, database);
app.addHook('onClose', async () => database.close());
await app.ready();

const beat = () =>
  void writeFile(heartbeatFile, String(Date.now())).catch(() =>
    app.log.error('Worker heartbeat could not be written'),
  );
beat();
const heartbeat = setInterval(beat, 30_000);
app.log.info('Worker started');

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    app.log.info({ signal }, 'Worker shutting down');
    void app.close().then(
      () => (process.exitCode = 0),
      () => (process.exitCode = 1),
    );
  });
