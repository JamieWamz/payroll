import type { FastifyRequest } from 'fastify';

import type { Environment } from '../config/environment.js';
import type {
  Database,
  TenantTransaction,
} from '../infrastructure/database.js';
import {
  createAuthorizationPrincipal,
  digestSecurityToken,
  parseOpaqueSecurityToken,
  parseSecurityTokenDigest,
  requirePermission,
  securityTokenMatchesDigest,
  type AuthorizationPrincipal,
} from '../modules/identity-access/security/index.js';
import type { Permission } from '../modules/identity-access/domain/rbac.js';
import { DomainError } from '../shared/domain/domain-error.js';
import { parseEntityId } from '../shared/domain/entity-id.js';
import { ApiError } from './api-error.js';
import { csrfCookieName, sessionCookieName } from './authentication-cookies.js';

interface CompanyAuthorizationRecord {
  csrfTokenDigest: string;
  membershipId: string | null;
  mfaRequired: boolean;
  mfaVerified: boolean;
  permissionKeys: string[];
  sessionId: string;
  userAccountId: string;
}

interface AuthorizeCompanyRequestOptions {
  /** Access pre-check only: skips the payroll write lock. */
  checkOnly?: boolean;
  companyId: string;
  environment: Environment;
  permission: Permission;
  requireCsrf?: boolean;
  request: FastifyRequest;
}

export const twoStepRequiredMessage =
  'Two-step sign-in is required. Enter the code from your authenticator app.';

export async function withAuthorizedCompanyTransaction<Result>(
  database: Database,
  options: AuthorizeCompanyRequestOptions,
  operation: (
    transaction: TenantTransaction,
    principal: Readonly<AuthorizationPrincipal>,
  ) => Promise<Result>,
): Promise<Result> {
  const declared = options.request.routeOptions.config.permission;
  if (declared !== undefined && declared !== options.permission) {
    // A handler must check the same permission its route declares.
    throw new Error(
      `Route declares ${declared} but its handler checks ${options.permission}`,
    );
  }
  const companyId = parseEntityId(options.companyId, 'Company');
  const sessionToken = options.request.cookies[sessionCookieName];
  if (sessionToken === undefined) {
    throw new ApiError(401, 'Authentication is required');
  }

  let tokenDigest: string;
  try {
    tokenDigest = digestSecurityToken(parseOpaqueSecurityToken(sessionToken));
  } catch {
    throw new ApiError(401, 'Authentication is required');
  }

  return database.withTenantTransaction(companyId, async (transaction) => {
    const result = await transaction.query<CompanyAuthorizationRecord>(
      `
        SELECT
          session_id AS "sessionId",
          user_account_id AS "userAccountId",
          membership_id AS "membershipId",
          csrf_token_digest AS "csrfTokenDigest",
          permission_keys AS "permissionKeys",
          mfa_required AS "mfaRequired",
          mfa_verified AS "mfaVerified"
        FROM app.resolve_company_authorization($1, $2, $3)
      `,
      [tokenDigest, companyId, options.environment.SESSION_IDLE_TTL_SECONDS],
    );
    const authorization = result.rows[0];
    if (authorization === undefined) {
      throw new ApiError(401, 'Authentication is required');
    }
    if (authorization.membershipId === null) {
      throw new ApiError(403, 'Company access is forbidden');
    }
    // Owners, Administrators and anyone who turned two-step on must pass it
    // in this session before reaching company data (ADR 0017).
    if (
      options.environment.MFA_ENFORCEMENT === 'required' &&
      authorization.mfaRequired &&
      !authorization.mfaVerified
    ) {
      throw new ApiError(403, twoStepRequiredMessage);
    }

    if (options.requireCsrf === true) {
      validateCsrf(options.request, authorization.csrfTokenDigest);
    }

    const principal = createAuthorizationPrincipal({
      companyId,
      membershipId: authorization.membershipId,
      permissionIdentifiers: authorization.permissionKeys,
      sessionId: authorization.sessionId,
      userAccountId: authorization.userAccountId,
    });

    try {
      requirePermission(principal, options.permission);
    } catch (error) {
      if (
        error instanceof DomainError &&
        error.code === 'FORBIDDEN_OPERATION'
      ) {
        throw new ApiError(403, 'Company access is forbidden');
      }
      throw error;
    }

    // Serialize company mutations with payroll calculation/finalization. This also
    // covers new compensation rows, which row locks alone cannot protect.
    if (options.requireCsrf === true && options.checkOnly !== true) {
      await acquireCompanyPayrollLock(transaction, companyId);
    }
    return operation(transaction, principal);
  });
}

/**
 * How long a company write waits for another payroll step (a calculation can
 * take about 20 s at 5,000 employees) before answering "payroll is busy".
 * It stays below the default statement timeout so the wait ends as a clear
 * 409, never as a cancelled statement (P31).
 */
export const payrollLockWaitMs = 4_000;

export const payrollBusyMessage =
  'Payroll is busy with another step for this company. Try again in a moment.';

async function acquireCompanyPayrollLock(
  transaction: TenantTransaction,
  companyId: string,
): Promise<void> {
  try {
    // set_config(..., true) is SET LOCAL: it ends with the transaction.
    const previous = (
      await transaction.query<{ previous: string }>(
        "SELECT pg_catalog.current_setting('lock_timeout') AS previous, pg_catalog.set_config('lock_timeout', $1, true)",
        [`${payrollLockWaitMs}ms`],
      )
    ).rows[0]!.previous;
    await transaction.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`${companyId}:payroll`],
    );
    // Later row locks keep the configured behaviour.
    await transaction.query(
      "SELECT pg_catalog.set_config('lock_timeout', $1, true)",
      [previous],
    );
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    // 55P03 lock_not_available; 57014 query_canceled (statement timeout).
    if (code === '55P03' || code === '57014') {
      throw new ApiError(409, payrollBusyMessage);
    }
    throw error;
  }
}

function validateCsrf(request: FastifyRequest, digest: string): void {
  const cookie = request.cookies[csrfCookieName];
  const header = readSingleHeader(request.headers['x-csrf-token']);

  if (
    cookie === undefined ||
    header === undefined ||
    cookie !== header ||
    !securityTokenMatchesDigest(header, parseSecurityTokenDigest(digest))
  ) {
    throw new ApiError(403, 'CSRF validation failed');
  }
}

function readSingleHeader(value: string | string[] | undefined) {
  return typeof value === 'string' ? value : undefined;
}
