const WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REQUESTS = 10;

// Best-effort per-instance sliding window for v0.1 (no database by canon)
const buckets = new Map<string, number[]>();

export const MAX_TRANSCRIPT_CHARS = 12000;
export const MAX_HUNCH_CHARS = 600;
export const MAX_CHAT_MESSAGE_CHARS = 2000;
export const MAX_CHAT_HISTORY_TURNS = 12;

export function checkRateLimit(
  key: string,
  maxRequests: number = MAX_REQUESTS,
  windowMs: number = WINDOW_MS
): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
  const now = Date.now();
  const existing = buckets.get(key) || [];
  const fresh = existing.filter((ts) => now - ts < windowMs);

  if (fresh.length >= maxRequests) {
    const oldest = fresh[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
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
    remaining: maxRequests - fresh.length,
    retryAfterSeconds: 0,
  };
}

export function getClientIp(req: { headers: { get(name: string): string | null } }): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "local";
}
