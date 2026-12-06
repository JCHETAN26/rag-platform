// Sliding-window rate limit held in memory. Good for one server process; a
// multi-instance deployment would move the counters to Postgres or Redis.
const WINDOW_MS = 60_000;

const hits = new Map<string, number[]>();

// RATE_LIMIT_PER_MINUTE overrides the default, for example to take the
// limit out of the way during a load test.
export const RATE_LIMIT_PER_MINUTE = Number(process.env.RATE_LIMIT_PER_MINUTE) || 120;

export const rateLimit = (
  key: string,
  limit = RATE_LIMIT_PER_MINUTE,
  now = Date.now(),
) => {
  const windowStart = now - WINDOW_MS;
  const recent = (hits.get(key) ?? []).filter((t) => t > windowStart);

  const allowed = recent.length < limit;
  if (allowed) recent.push(now);
  hits.set(key, recent);

  // drop idle keys so the map doesn't grow without bound
  if (hits.size > 10_000) {
    for (const [k, times] of hits) {
      if (times.every((t) => t <= windowStart)) hits.delete(k);
    }
  }

  return {
    allowed,
    limit,
    remaining: Math.max(0, limit - recent.length),
    // seconds until the oldest request leaves the window
    retryAfter: allowed ? 0 : Math.ceil((recent[0]! + WINDOW_MS - now) / 1000),
  };
};
