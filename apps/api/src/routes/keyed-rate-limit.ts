/**
 * A small fixed-window limiter keyed by something other than the client
 * address, such as the normalized account email. It runs alongside the
 * per-IP limits of @fastify/rate-limit, so an attacker spreading guesses over
 * many addresses is still held to the per-account budget.
 *
 * In-memory, like the IP limiter: limits apply per API process.
 */
export interface KeyedRateLimiter {
  /** Counts one attempt; false when the key is over its budget. */
  allow(key: string, now?: number): boolean;
}

export function createKeyedRateLimiter(options: {
  max: number;
  windowMs: number;
  /** Upper bound on tracked keys; the oldest windows are dropped first. */
  maxKeys?: number;
}): KeyedRateLimiter {
  const windows = new Map<string, { startedAt: number; count: number }>();
  const maxKeys = options.maxKeys ?? 10_000;
  return {
    allow(key, now = Date.now()) {
      const current = windows.get(key);
      if (!current || now - current.startedAt >= options.windowMs) {
        windows.delete(key);
        // Map order is insertion order, so the first key is the oldest window.
        const oldest = windows.keys().next();
        if (windows.size >= maxKeys && !oldest.done)
          windows.delete(oldest.value);
        windows.set(key, { startedAt: now, count: 1 });
        return true;
      }
      current.count += 1;
      return current.count <= options.max;
    },
  };
}

/** The same normalization accounts use, without rejecting malformed input. */
export function emailRateLimitKey(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase();
}
