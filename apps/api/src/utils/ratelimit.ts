// Lightweight, per-isolate fixed-window rate limiter.
//
// This is intentionally simple: it raises the bar against credential-guessing and
// CPU-exhaustion abuse of the expensive PBKDF2 login path. Because Workers may run
// many isolates, the counter is not shared across them. For production-grade,
// per-account, cross-isolate limits, back this with a Durable Object, KV, or D1.
type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

export function rateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  // Evict expired buckets once the map grows: without this, every distinct client key
  // ever seen stays in memory for the lifetime of the isolate.
  if (buckets.size >= 1000) {
    for (const [existingKey, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(existingKey);
    }
  }
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= max) return false;
  bucket.count += 1;
  return true;
}

/** Diagnostic helper for tests: number of tracked rate-limit buckets. */
export function rateLimitSize(): number {
  return buckets.size;
}

export function clientKey(c: { req: { header(name: string): string | undefined } }, scope: string): string {
  const ip = c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For') || 'unknown';
  return `${scope}:${ip}`;
}
