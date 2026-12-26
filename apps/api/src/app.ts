import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
  LogController,
} from 'fastify';

import type { Environment } from './config/environment.js';
import { safeError } from './config/logger.js';
import { createRequestIdGenerator } from './config/request-id.js';
import { registerSecurityHeaders } from './config/security-headers.js';
import { trustImmediatePrivateProxy } from './config/trusted-proxy.js';
import type { Database } from './infrastructure/database.js';
import type { PasswordBlocklist } from './modules/identity-access/security/index.js';
import { DomainError } from './shared/domain/domain-error.js';
import { authenticationRoutes } from './routes/authentication.js';
import { companyWorkforceRoutes } from './routes/company-workforce.js';
import { compensationRoutes } from './routes/compensation.js';
import { gratuityPolicyRoutes } from './routes/gratuity-policies.js';
import { bankingRoutes } from './routes/banking.js';
import { teamRoutes } from './routes/team.js';
import { billingRoutes } from './routes/billing.js';
import { publicSettingsRoutes } from './routes/public-settings.js';
import { meRoutes } from './routes/me.js';
import { employeeLoginRoutes } from './routes/employee-logins.js';
import { accountSecurityRoutes } from './routes/account-security.js';
import { mfaRoutes } from './routes/mfa.js';
import { notificationRoutes } from './routes/notifications.js';
import { profileRequestRoutes } from './routes/profile-requests.js';
import {
  createDataKeyring,
  type DataKeyring,
} from './shared/security/data-encryption.js';
import {
  createEmailSender,
  type EmailSender,
} from './modules/notifications/email-sender.js';
import {
  startEmailOutbox,
  startOutboxMonitor,
} from './modules/notifications/outbox.js';
import { startRetention } from './modules/operations/retention.js';
import { registerExpensiveRequestLimit } from './routes/expensive-request-limit.js';
import { registerRouteAccessGuard } from './routes/route-access.js';
import { employeeImportRoutes } from './routes/employee-import.js';
import { employeeImportWizardRoutes } from './routes/employee-imports.js';
import { workspaceSetupRoutes } from './routes/workspace-setup.js';
import { healthRoutes } from './routes/health.js';
import { payrollPeriodRoutes } from './routes/payroll-periods.js';
import { employeeDocumentRoutes } from './routes/employee-documents.js';
import { leaveRoutes } from './routes/leave.js';
import { payInputRoutes } from './routes/pay-inputs.js';
import { payrollComparisonRoutes } from './routes/payroll-comparisons.js';
import { payrollRunRoutes } from './routes/payroll-runs.js';
import { payrollDetailsRoutes } from './routes/payroll-details.js';
import { payrollDocumentRoutes } from './routes/payroll-documents.js';
import { payrollLayoutRoutes } from './routes/payroll-layouts.js';
import { bankPaymentRoutes } from './routes/bank-payments.js';
import { payrollPolicyRoutes } from './routes/payroll-policy.js';
import { operationsRoutes } from './routes/operations.js';
import { statutoryConfigurationRoutes } from './routes/statutory-configurations.js';

interface BuildAppOptions {
  database: Database;
  environment: Environment;
  /** Overrides for tests; the outbox poller never runs under NODE_ENV=test. */
  emailSender?: EmailSender;
  keyring?: DataKeyring;
  logger?: FastifyServerOptions['logger'];
  passwordBlocklist?: PasswordBlocklist;
  /** One "Request completed" line per request; off by default under NODE_ENV=test. */
  requestLogging?: boolean;
}

export async function buildApp({
  database,
  environment,
  emailSender,
  keyring = createDataKeyring(
    environment.DATA_ENCRYPTION_KEY,
    environment.DATA_ENCRYPTION_PREVIOUS_KEYS,
  ),
  logger = false,
  passwordBlocklist,
  requestLogging = environment.NODE_ENV !== 'test',
}: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: 1_048_576,
    genReqId: createRequestIdGenerator(environment),
    logController: new LogController({
      disableRequestLogging: true,
    }),
    logger,
    // See trusted-proxy.ts: one private hop (the bundled web Nginx), never
    // the left-most X-Forwarded-For entry, which the client writes itself.
    trustProxy: environment.TRUST_PROXY ? trustImmediatePrivateProxy : false,
  });

  // Route pattern, never the raw URL: paths carry company, employee and run
  // ids, and query strings can carry search terms or emails.
  if (requestLogging) {
    app.addHook('onResponse', async (request, reply) => {
      request.log.info(
        {
          method: request.method,
          route: request.routeOptions.url ?? 'unmatched',
          statusCode: reply.statusCode,
          durationMs: Math.round(reply.elapsedTime),
        },
        'Request completed',
      );
    });
  }

  await registerSecurityHeaders(app, environment);
  await app.register(cors, {
    credentials: true,
    origin: environment.WEB_ORIGIN,
  });
  await app.register(cookie);

  app.setErrorHandler(
    async (error: FastifyError, request, reply): Promise<void> => {
      const statusCode =
        error instanceof DomainError
          ? 400
          : error.statusCode !== undefined && error.statusCode < 500
            ? error.statusCode
            : 500;

      request.log[statusCode >= 500 ? 'error' : 'warn'](
        { failure: safeError(error), statusCode, requestId: request.id },
        'Request failed',
      );

      await reply.status(statusCode).send({
        error: statusCode === 500 ? 'Internal Server Error' : error.name,
        message:
          statusCode === 500 ? 'An unexpected error occurred' : error.message,
        statusCode,
      });
    },
  );

  registerExpensiveRequestLimit(app, environment.EXPENSIVE_REQUESTS_PER_MINUTE);
  registerRouteAccessGuard(app, { database, environment });
  await app.register(bankingRoutes, {
    database,
    environment,
    keyring,
    prefix: '/api',
  });
  await app.register(teamRoutes, {
    database,
    environment,
    keyring,
    prefix: '/api',
  });
  await app.register(meRoutes, {
    database,
    environment,
    keyring,
    prefix: '/api',
  });
  await app.register(employeeLoginRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(notificationRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(publicSettingsRoutes, { environment, prefix: '/api' });
  await app.register(billingRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(profileRequestRoutes, {
    database,
    environment,
    prefix: '/api',
    keyring,
  });
  // With BACKGROUND_JOBS=worker the worker process runs these (ADR 0035).
  if (
    environment.NODE_ENV !== 'test' &&
    environment.BACKGROUND_JOBS === 'in-process'
  ) {
    startEmailOutbox(app, {
      database,
      environment,
      keyring,
      sender: emailSender ?? createEmailSender(environment),
    });
    startRetention(app, database, environment.RETENTION_MODE);
    startOutboxMonitor(app, database);
  }
  await app.register(employeeImportRoutes, {
    database,
    environment,
    prefix: '/api',
    keyring,
  });
  await app.register(employeeImportWizardRoutes, {
    database,
    environment,
    prefix: '/api',
    keyring,
  });
  await app.register(workspaceSetupRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(healthRoutes, { database, prefix: '/api' });
  await app.register(authenticationRoutes, {
    database,
    environment,
    ...(passwordBlocklist === undefined ? {} : { passwordBlocklist }),
    prefix: '/api',
  });
  await app.register(mfaRoutes, {
    database,
    environment,
    keyring,
    prefix: '/api',
  });
  await app.register(accountSecurityRoutes, {
    database,
    environment,
    keyring,
    ...(passwordBlocklist === undefined ? {} : { passwordBlocklist }),
    prefix: '/api',
  });
  await app.register(companyWorkforceRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(compensationRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(gratuityPolicyRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(payrollPeriodRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(statutoryConfigurationRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(payrollRunRoutes, {
    database,
    environment,
    prefix: '/api',
    keyring,
  });
  await app.register(payrollComparisonRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(payInputRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(leaveRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(employeeDocumentRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(payrollDetailsRoutes, {
    database,
    environment,
    prefix: '/api',
    keyring,
  });
  await app.register(payrollDocumentRoutes, {
    database,
    environment,
    prefix: '/api',
    keyring,
  });
  await app.register(payrollLayoutRoutes, {
    database,
    environment,
    prefix: '/api',
    keyring,
  });
  await app.register(bankPaymentRoutes, {
    database,
    environment,
    prefix: '/api',
    keyring,
  });
  await app.register(payrollPolicyRoutes, {
    database,
    environment,
    prefix: '/api',
  });
  await app.register(operationsRoutes, {
    database,
    environment,
    prefix: '/api',
  });

  app.addHook('onClose', async () => {
    await database.close();
  });

  return app;
}
