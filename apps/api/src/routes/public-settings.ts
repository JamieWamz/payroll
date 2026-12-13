import type { FastifyPluginAsync } from 'fastify';

import type { Environment } from '../config/environment.js';

/**
 * What the signed-out screens need to know: whether sign-up is open and how
 * to reach support. Public, cacheable, and free of anything secret.
 */
export const publicSettingsRoutes: FastifyPluginAsync<{
  environment: Environment;
}> = async (app, options) => {
  app.get('/public/settings', async (_request, reply) =>
    reply.header('cache-control', 'public, max-age=300').send({
      selfSignup: options.environment.SELF_SIGNUP,
      support:
        options.environment.SUPPORT_EMAIL || options.environment.SUPPORT_PHONE
          ? {
              email: options.environment.SUPPORT_EMAIL ?? null,
              phone: options.environment.SUPPORT_PHONE ?? null,
            }
          : null,
    }),
  );
};
