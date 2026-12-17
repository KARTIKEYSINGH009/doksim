const WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS = 10;

// Best-effort per-instance sliding window for v0.1 (no database by canon)
const buckets = new Map<string, number[]>();

export const MAX_TRANSCRIPT_CHARS = 12000;
export const MAX_HUNCH_CHARS = 600;

export function checkRateLimit(key: string): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  const existing = buckets.get(key) || [];
  const fresh = existing.filter((ts) => now - ts < WINDOW_MS);

  if (fresh.length >= MAX_REQUESTS) {
    const oldest = fresh[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
    buckets.set(key, fresh);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  fresh.push(now);
  buckets.set(key, fresh);

  // Opportunistic cleanup so memory stays bounded
  if (buckets.size > 500) {
    buckets.forEach((timestamps, k) => {
      if (!timestamps.some((ts) => now - ts < WINDOW_MS)) {
        buckets.delete(k);
      }
    });
  }

  return {
    allowed: true,
    remaining: MAX_REQUESTS - fresh.length,
    retryAfterSeconds: 0,
  };
}
