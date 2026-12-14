import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { Environment } from '../config/environment.js';
import type { TenantTransaction } from '../infrastructure/database.js';
import {
  createOpaqueSecurityToken,
  digestSecurityToken,
  parseOpaqueSecurityToken,
} from '../modules/identity-access/security/session-token.js';

/**
 * ADR 0037: "Don't ask for a code on this device for 30 days". The browser
 * keeps a random token in an HttpOnly cookie that only the sign-in routes
 * receive; the database keeps its SHA-256 digest. The password is still
 * needed at every sign-in.
 */
export const rememberedDeviceCookieName = 'zampayroll_device';
export const rememberedDeviceDays = 30;
const cookiePath = '/api/auth';

/** The digest of the device token this browser sent, if it is well formed. */
export function presentedDeviceDigest(
  request: FastifyRequest,
): string | undefined {
  const value = request.cookies[rememberedDeviceCookieName];
  if (value === undefined) return undefined;
  try {
    return digestSecurityToken(parseOpaqueSecurityToken(value));
  } catch {
    return undefined;
  }
}

/**
 * A plain name for the browser and system, such as "Firefox on Windows",
 * from a fixed vocabulary so nothing else from the user agent is stored.
 */
export function deviceLabel(userAgent: string | undefined): string {
  const agent = userAgent ?? '';
  const browser = /Edg(e|A|iOS)?\//.test(agent)
    ? 'Edge'
    : /OPR\/|Opera/.test(agent)
      ? 'Opera'
      : /SamsungBrowser\//.test(agent)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS\//.test(agent)
          ? 'Firefox'
          : /Chrome\/|CriOS\/|Chromium\//.test(agent)
            ? 'Chrome'
            : /Safari\//.test(agent) && /Version\//.test(agent)
              ? 'Safari'
              : undefined;
  const system = /Windows/.test(agent)
    ? 'Windows'
    : /Android/.test(agent)
      ? 'Android'
      : /iPhone|iPad|iPod/.test(agent)
        ? 'iPhone or iPad'
        : /CrOS/.test(agent)
          ? 'ChromeOS'
          : /Mac OS X|Macintosh/.test(agent)
            ? 'Mac'
            : /Linux/.test(agent)
              ? 'Linux'
              : undefined;
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? (system ? `A browser on ${system}` : 'A web browser');
}

/**
 * Remembers this browser for the session's account. Call in the same
 * transaction that accepted the second step.
 */
export async function rememberDevice(
  transaction: TenantTransaction,
  reply: FastifyReply,
  environment: Environment,
  request: FastifyRequest,
  sessionTokenDigest: string,
): Promise<void> {
  const token = createOpaqueSecurityToken();
  await transaction.query(
    'SELECT app.remember_mfa_device($1, $2, $3, $4, $5, $6)',
    [
      sessionTokenDigest,
      randomUUID(),
      digestSecurityToken(token),
      deviceLabel(request.headers['user-agent']),
      randomUUID(),
      request.id,
    ],
  );
  reply.setCookie(rememberedDeviceCookieName, token, {
    httpOnly: true,
    maxAge: rememberedDeviceDays * 24 * 60 * 60,
    path: cookiePath,
    sameSite: 'strict',
    secure: environment.SESSION_COOKIE_SECURE,
  });
}

/** True when this browser's remembered device passed the second step. */
export async function applyRememberedDevice(
  transaction: TenantTransaction,
  request: FastifyRequest,
  sessionTokenDigest: string,
): Promise<boolean> {
  const deviceDigest = presentedDeviceDigest(request);
  if (deviceDigest === undefined) return false;
  return (
    await transaction.query<{ ok: boolean }>(
      'SELECT app.use_remembered_mfa_device($1, $2, $3, $4) AS ok',
      [sessionTokenDigest, deviceDigest, randomUUID(), request.id],
    )
  ).rows[0]!.ok;
}

export function clearRememberedDeviceCookie(
  reply: FastifyReply,
  environment: Environment,
): void {
  reply.clearCookie(rememberedDeviceCookieName, {
    path: cookiePath,
    sameSite: 'strict',
    secure: environment.SESSION_COOKIE_SECURE,
  });
}
