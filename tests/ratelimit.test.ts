import { describe, expect, it, vi } from 'vitest';
import { clientKey, rateLimit, rateLimitSize } from '../apps/api/src/utils/ratelimit';

describe('per-isolate fixed-window rate limiter', () => {
  it('enforces the window and allows the key again after it expires', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      expect(rateLimit('window:key', 2, 60_000)).toBe(true);
      expect(rateLimit('window:key', 2, 60_000)).toBe(true);
      expect(rateLimit('window:key', 2, 60_000)).toBe(false);
      vi.setSystemTime(new Date('2026-01-01T00:01:01Z'));
      expect(rateLimit('window:key', 2, 60_000)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('evicts expired buckets once the map grows, so isolates do not leak memory', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
      for (let index = 0; index < 1200; index++) rateLimit(`sweep:${index}`, 5, 1_000);
      const populated = rateLimitSize();
      expect(populated).toBeGreaterThanOrEqual(1000);
      vi.setSystemTime(new Date('2026-02-01T00:00:05Z'));
      rateLimit('sweep:trigger', 5, 1_000);
      expect(rateLimitSize()).toBeLessThan(populated);
    } finally {
      vi.useRealTimers();
    }
  });

  it('derives the bucket key from the client address and scope', () => {
    const scoped = (scope: string, ip?: string) => clientKey({
      req: { header: (name: string) => (name === 'CF-Connecting-IP' ? ip : undefined) },
    }, scope);
    expect(scoped('login', '203.0.113.9')).toBe('login:203.0.113.9');
    expect(scoped('login', '203.0.113.9')).not.toBe(scoped('bootstrap', '203.0.113.9'));
    expect(scoped('login')).toBe('login:unknown');
  });
});
