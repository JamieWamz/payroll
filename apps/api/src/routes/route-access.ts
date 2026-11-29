import type { FastifyInstance } from 'fastify';

import type { Environment } from '../config/environment.js';
import type { Database } from '../infrastructure/database.js';
import type { Permission } from '../modules/identity-access/domain/rbac.js';
import { withAuthorizedCompanyTransaction } from './tenant-authorization.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Permission every request to this company route needs (ADR 0017). */
    permission?: Permission;
  }
}

const companyRoutePrefix = '/api/companies/:companyId';

export interface CompanyRoute {
  readonly method: string;
  readonly url: string;
  readonly permission: Permission;
}

const registries = new WeakMap<FastifyInstance, CompanyRoute[]>();

/** The company routes registered on an app, for access tests. */
export function companyRoutesOf(app: FastifyInstance): readonly CompanyRoute[] {
  return registries.get(app) ?? [];
}
const readMethods = new Set(['GET', 'HEAD']);

/**
 * Every company route must declare a permission, or the app refuses to start.
 * Before any parsing or validation, the declared permission (and CSRF on
 * writes) is checked, so unauthenticated or unauthorized callers always get
 * 401 or 403 and never a validation message. The handler's own
 * withAuthorizedCompanyTransaction stays the authority for the RLS-scoped work.
 */
export function registerRouteAccessGuard(
  app: FastifyInstance,
  options: { database: Database; environment: Environment },
): void {
  const registry: CompanyRoute[] = [];
  registries.set(app, registry);
  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith(companyRoutePrefix)) return;
    const permission = route.config?.permission;
    const methods = [route.method].flat();
    if (permission === undefined) {
      throw new Error(
        `Company route ${methods.join(',')} ${route.url} must declare config.permission`,
      );
    }
    for (const method of methods)
      if (method !== 'HEAD')
        registry.push({ method, url: route.url, permission });
  });

  app.addHook('onRequest', async (request) => {
    const permission = request.routeOptions.config.permission;
    if (permission === undefined) return;
    const companyId = (request.params as { companyId?: unknown }).companyId;
    await withAuthorizedCompanyTransaction(
      options.database,
      {
        checkOnly: true,
        companyId: typeof companyId === 'string' ? companyId : '',
        environment: options.environment,
        permission,
        request,
        requireCsrf: !readMethods.has(request.method),
      },
      async () => undefined,
    );
  });
}
