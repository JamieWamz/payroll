import { describe, expect, it } from 'vitest';

import {
  createKeyedRateLimiter,
  emailRateLimitKey,
} from '../src/routes/keyed-rate-limit.js';

describe('keyed rate limiter', () => {
  it('allows the budget per key, then refuses until the window passes', () => {
    const limiter = createKeyedRateLimiter({ max: 2, windowMs: 1_000 });
    expect(limiter.allow('a', 0)).toBe(true);
    expect(limiter.allow('a', 10)).toBe(true);
    expect(limiter.allow('a', 20)).toBe(false);
    expect(limiter.allow('b', 20)).toBe(true);
    expect(limiter.allow('a', 1_000)).toBe(true);
  });

  it('keeps a bounded number of keys', () => {
    const limiter = createKeyedRateLimiter({
      max: 1,
      windowMs: 60_000,
      maxKeys: 2,
    });
    expect(limiter.allow('a', 0)).toBe(true);
    expect(limiter.allow('b', 0)).toBe(true);
    expect(limiter.allow('c', 0)).toBe(true);
    // 'a' was dropped as the oldest, so it starts a fresh window.
    expect(limiter.allow('a', 1)).toBe(true);
  });

  it('treats case and spacing variants of an email as one account', () => {
    expect(emailRateLimitKey('  Thandiwe@Example.COM ')).toBe(
      'thandiwe@example.com',
    );
  });
});
