export type QuotaFeature = "chat" | "read" | "fallback" | "voice_mint" | "voice_sec";

export interface FeatureQuotaLimits {
  /** Max units per minute per user (0 = no per-minute burst limit) */
  userPerMin: number;
  /** Max units per UTC day per user */
  userPerDay: number;
  /** Max units per UTC day per hashed IP */
  ipPerDay: number;
  /** Max units per UTC day across the entire Doksim app */
  globalPerDay: number;
}

/**
 * Closed Free Beta (15-20 users) quota table.
 * Sized to protect Groq/Gemini API spend AND stay under ~10% of Upstash Free Tier
 * (500,000 commands/month = ~16,666 commands/day).
 */
export const BETA_QUOTAS: Record<QuotaFeature, FeatureQuotaLimits> = {
  chat: {
    userPerMin: 10,
    userPerDay: 40,
    ipPerDay: 80,
    globalPerDay: 600,
  },
  read: {
    userPerMin: 4,
    userPerDay: 10,
    ipPerDay: 20,
    globalPerDay: 150,
  },
  fallback: {
    // Separate bucket so a Groq 429 burst never silently drains paid Gemini
    userPerMin: 0,
    userPerDay: 15,
    ipPerDay: 30,
    globalPerDay: 100,
  },
  voice_mint: {
    userPerMin: 2,
    userPerDay: 5,
    ipPerDay: 10,
    globalPerDay: 60,
  },
  voice_sec: {
    // Metered in 30-second heartbeats (600s = 10 min/user/day; 7200s = 120 min global/day)
    userPerMin: 0,
    userPerDay: 600,
    ipPerDay: 1200,
    globalPerDay: 7200,
  },
};

/** Hard single-session voice duration ceiling (10 minutes) */
export const VOICE_MAX_SESSION_SECONDS = 600;

/** Heartbeat increment interval in seconds (30s halves Redis commands vs 15s) */
export const VOICE_HEARTBEAT_INCREMENT_SEC = 30;

export const TTL_BURST_SEC = 70; // 60s window + 10s buffer
export const TTL_DAILY_SEC = 90_000; // 25 hours (covers UTC day + rollover margin)

export function getUtcDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10); // YYYY-MM-DD
}

export function getUtcMinuteKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM
}

export function secondsUntilNextUtcDay(now: Date = new Date()): number {
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0
  );
  return Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
}

export function secondsUntilNextMinute(now: Date = new Date()): number {
  return Math.max(1, 60 - now.getUTCSeconds());
}

/**
 * Maps a QuotaFeature to its Redis runtime kill-switch key name.
 */
export function getKillSwitchFeatureName(
  feature: QuotaFeature
): "chat" | "read" | "voice" | "fallback" {
  if (feature === "voice_mint" || feature === "voice_sec") return "voice";
  return feature;
}

export const REDIS_KEYS = {
  killGlobal: "doksim:kill:global",
  killFeature: (f: "chat" | "read" | "voice" | "fallback") => `doksim:kill:${f}`,
  globalDaily: (feature: QuotaFeature, day: string) =>
    `doksim:rl:global:${feature}:${day}`,
  userDaily: (subHash: string, feature: QuotaFeature, day: string) =>
    `doksim:rl:user:${subHash}:${feature}:${day}`,
  ipDaily: (ipHash: string, feature: QuotaFeature, day: string) =>
    `doksim:rl:ip:${ipHash}:${feature}:${day}`,
  userBurst: (subHash: string, feature: QuotaFeature, min: string) =>
    `doksim:rl:burst:${subHash}:${feature}:${min}`,
  revokedVer: (subHash: string) => `doksim:revoked_ver:${subHash}`,
};

export const CALM_SAM_MESSAGES = {
  killSwitch:
    "Sam is taking a brief break right now. Your notes in the desk drawer are untouched — try again shortly.",
  rateLimitBurst:
    "Slow down a beat — give Sam a moment to catch up, then send that again.",
  rateLimitDaily:
    "You've hit today's beta limit for this feature. Your desk drawer is still open, and your quota resets at midnight UTC.",
  rateLimitGlobal:
    "Doksim's beta capacity is full for today. Your saved cases are safe — check back after midnight UTC.",
  redisUnavailable:
    "Sam's desk is momentarily unreachable while safety limits reconnect. Please try again in a minute.",
};
