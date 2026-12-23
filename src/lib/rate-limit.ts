/* Anti-spam limits, best-effort per server instance (no database
   in v0.1). Keyed by IP plus client session id when present, so
   one spammer cannot burn the model budget for everyone on a
   shared network, and rotating session ids still hits the IP cap
   through the second key. Burst cap, daily cap, and a cooldown
   after a burst is hit. No keys or request bodies are logged. */

export const MAX_TRANSCRIPT_CHARS = 12000;
export const MAX_HUNCH_CHARS = 600;
export const MAX_CHAT_MESSAGE_CHARS = 2000;
export const MAX_CHAT_HISTORY_TURNS = 12;
export const MAX_CHAT_HISTORY_CHARS = 6000;
export const MAX_READ_SUMMARY_CHARS = 2000;
export const MAX_CHAT_OUTPUT_TOKENS = 700;
export const MAX_READ_OUTPUT_TOKENS = 3200;

export type LimitPolicy = {
  burstMax: number;
  burstWindowMs: number;
  dailyMax: number;
  cooldownMs: number;
};

export const LIMITS: Record<"chat" | "read" | "voice", LimitPolicy> = {
  chat: { burstMax: 15, burstWindowMs: 10 * 60_000, dailyMax: 80, cooldownMs: 5 * 60_000 },
  read: { burstMax: 6, burstWindowMs: 10 * 60_000, dailyMax: 25, cooldownMs: 5 * 60_000 },
  voice: { burstMax: 3, burstWindowMs: 10 * 60_000, dailyMax: 12, cooldownMs: 10 * 60_000 },
};

type Bucket = { hits: number[]; day: string; dayCount: number; cooldownUntil: number };
const buckets = new Map<string, Bucket>();

function todayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export type LimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  reason?: "burst" | "daily" | "cooldown";
};

function checkOne(key: string, policy: LimitPolicy, now: number, commit: boolean): LimitResult {
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { hits: [], day: todayKey(now), dayCount: 0, cooldownUntil: 0 };
    buckets.set(key, bucket);
  }
  if (bucket.day !== todayKey(now)) {
    bucket.day = todayKey(now);
    bucket.dayCount = 0;
  }
  bucket.hits = bucket.hits.filter((ts) => now - ts < policy.burstWindowMs);

  if (now < bucket.cooldownUntil) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.cooldownUntil - now) / 1000)),
      reason: "cooldown",
    };
  }
  if (bucket.dayCount >= policy.dailyMax) {
    const midnight = Date.parse(`${todayKey(now)}T24:00:00Z`);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((midnight - now) / 1000)),
      reason: "daily",
    };
  }
  if (bucket.hits.length >= policy.burstMax) {
    if (commit) bucket.cooldownUntil = now + policy.cooldownMs;
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil(policy.cooldownMs / 1000)),
      reason: "burst",
    };
  }
  if (commit) {
    bucket.hits.push(now);
    bucket.dayCount += 1;
  }
  return {
    allowed: true,
    remaining: Math.min(policy.burstMax - bucket.hits.length, policy.dailyMax - bucket.dayCount),
    retryAfterSeconds: 0,
  };
}

/* Checks IP key and IP+session key; both must pass, then both commit. */
export function checkLimits(
  scope: "chat" | "read" | "voice",
  ip: string,
  sessionId?: string,
  accountId?: string
): LimitResult {
  const policy = LIMITS[scope];
  const now = Date.now();
  const keys = [`${scope}:ip:${ip}`];
  if (sessionId) keys.push(`${scope}:sess:${ip}:${sessionId}`);
  if (accountId) keys.push(`${scope}:acct:${accountId}`);
  for (const key of keys) {
    const peek = checkOne(key, policy, now, false);
    if (!peek.allowed) {
      // A burst hit starts the cooldown on that key.
      if (peek.reason === "burst") checkOne(key, policy, now, true);
      return peek;
    }
  }
  let remaining = Number.POSITIVE_INFINITY;
  for (const key of keys) {
    remaining = Math.min(remaining, checkOne(key, policy, now, true).remaining);
  }
  if (buckets.size > 2000) {
    buckets.forEach((bucket, key) => {
      if (bucket.day !== todayKey(now) && now >= bucket.cooldownUntil) buckets.delete(key);
    });
  }
  return { allowed: true, remaining, retryAfterSeconds: 0 };
}

/* Back-compat wrapper for any older call site. */
export function checkRateLimit(
  key: string,
  maxRequests = 10,
  windowMs = 10 * 60_000
): LimitResult {
  return checkOne(
    key,
    { burstMax: maxRequests, burstWindowMs: windowMs, dailyMax: Number.MAX_SAFE_INTEGER, cooldownMs: windowMs },
    Date.now(),
    true
  );
}

export function getClientIp(req: { headers: { get(name: string): string | null } }): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return (req.headers.get("x-real-ip") || "local").slice(0, 64);
}

export function getSessionId(req: { headers: { get(name: string): string | null } }): string | undefined {
  const raw = req.headers.get("x-doksim-session")?.trim() ?? "";
  return /^[A-Za-z0-9_-]{8,64}$/.test(raw) ? raw : undefined;
}

export function limitMessage(scope: "chat" | "read" | "voice", result: LimitResult): string {
  const minutes = Math.max(1, Math.ceil(result.retryAfterSeconds / 60));
  if (result.reason === "daily") {
    return scope === "voice"
      ? "That is enough voice for today. Sam will talk again tomorrow. Typing still works."
      : "That is enough for today. Sam reads again tomorrow, and the desk stays open for what is already here.";
  }
  return `Too much, too fast. Sit with the last one a moment. Sam answers again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}
