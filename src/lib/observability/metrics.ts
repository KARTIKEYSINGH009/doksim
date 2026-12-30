import { tryGetEnv, type ServerEnv } from "@/lib/env";
import { getRedisClient, type RedisLike } from "@/lib/redis";
import { hashIdentifier } from "@/lib/security/identifiers";

/**
 * Counts-only daily telemetry stored in Upstash Redis (14-day TTL).
 *
 * Why Redis instead of a Neon `usage_daily` table:
 * 1. Keeps Neon Free Tier autosuspended (preserves 100 CU-hrs/mo).
 * 2. At 15-20 beta users (~600 actions/day), ~1,200 cmds/day = ~36k cmds/mo
 *    (~7% of Upstash Free's 500,000 cmds/mo cap).
 * 3. Stores ZERO conversation text, prompts, dossier content, or raw PII.
 */
export const METRIC_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days

export type MetricEventName =
  | "chat_turn"
  | "read"
  | "voice_minute"
  | "fallback_used"
  | "guardrail_repair"
  | "guardrail_block"
  | "consent_required"
  | "pii_rejected"
  | "rate_limited"
  | "kill_switch_hit"
  | "auth_failure"
  | "guard_503"
  | "tokens_in_groq"
  | "tokens_out_groq"
  | "tokens_in_gemini"
  | "tokens_out_gemini";

export const ALL_METRIC_EVENTS: readonly MetricEventName[] = [
  "chat_turn",
  "read",
  "voice_minute",
  "fallback_used",
  "guardrail_repair",
  "guardrail_block",
  "consent_required",
  "pii_rejected",
  "rate_limited",
  "kill_switch_hit",
  "auth_failure",
  "guard_503",
  "tokens_in_groq",
  "tokens_out_groq",
  "tokens_in_gemini",
  "tokens_out_gemini",
] as const;

export function formatUtcDay(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function metricKey(day: string, event: MetricEventName): string {
  return `doksim:m:${day}:${event}`;
}

export function topUserKey(day: string, subHash: string): string {
  return `doksim:m:${day}:u:${subHash}`;
}

export interface DailyMetricsSnapshot {
  day: string;
  counts: Record<MetricEventName, number>;
}

/**
 * Increments a single counts-only telemetry counter in Redis.
 * Best-effort: never throws or blocks user requests if Redis is momentarily unavailable.
 */
export async function recordMetricEvent(
  event: MetricEventName,
  options?: {
    amount?: number;
    userSub?: string;
    day?: string;
    env?: ServerEnv;
    redis?: RedisLike | null;
  }
): Promise<void> {
  const amount = Math.max(1, Math.floor(options?.amount ?? 1));
  const day = options?.day ?? formatUtcDay();

  let redis: RedisLike | null;
  try {
    const env = options?.env ?? tryGetEnv() ?? undefined;
    redis =
      options?.redis !== undefined
        ? options.redis
        : env
          ? getRedisClient(env)
          : null;
    if (!redis) return;

    const key = metricKey(day, event);
    const next = await redis.incrby(key, amount);
    if (next === amount) {
      await redis.expire(key, METRIC_TTL_SECONDS);
    }

    // Track per-hashed-user total AI activity (for abuse view; never raw user ID)
    if (
      env &&
      options?.userSub &&
      (event === "chat_turn" || event === "read" || event === "voice_minute")
    ) {
      const subHash = hashIdentifier("user", options.userSub, env);
      const uKey = topUserKey(day, subHash);
      const uNext = await redis.incrby(uKey, amount);
      if (uNext === amount) {
        await redis.expire(uKey, METRIC_TTL_SECONDS);
      }
    }
  } catch {
    // Non-fatal telemetry
  }
}

/**
 * Reads a full day's counts-only metrics snapshot from Redis.
 */
export async function readDailyMetrics(options?: {
  day?: string;
  env?: ServerEnv;
  redis?: RedisLike | null;
}): Promise<DailyMetricsSnapshot> {
  const day = options?.day ?? formatUtcDay();
  const counts = Object.fromEntries(
    ALL_METRIC_EVENTS.map((e) => [e, 0])
  ) as Record<MetricEventName, number>;

  let redis: RedisLike | null = null;
  try {
    const env = options?.env ?? tryGetEnv() ?? undefined;
    redis =
      options?.redis !== undefined
        ? options.redis
        : env
          ? getRedisClient(env)
          : null;
  } catch {
    redis = null;
  }

  if (!redis) return { day, counts };

  for (const event of ALL_METRIC_EVENTS) {
    try {
      const raw = await redis.get<string | number>(metricKey(day, event));
      const num = raw !== null && raw !== undefined ? Number(raw) : 0;
      counts[event] = Number.isFinite(num) ? num : 0;
    } catch {
      counts[event] = 0;
    }
  }

  return { day, counts };
}

/**
 * Aggregates metrics across the last N UTC days (e.g. 1d or 7d).
 */
export async function readRangeMetrics(
  days: number,
  options?: {
    endDate?: Date;
    env?: ServerEnv;
    redis?: RedisLike | null;
  }
): Promise<{
  days: number;
  totals: Record<MetricEventName, number>;
  daily: DailyMetricsSnapshot[];
}> {
  const clampedDays = Math.min(14, Math.max(1, Math.floor(days)));
  const end = options?.endDate ?? new Date();
  const daily: DailyMetricsSnapshot[] = [];
  const totals = Object.fromEntries(
    ALL_METRIC_EVENTS.map((e) => [e, 0])
  ) as Record<MetricEventName, number>;

  for (let i = 0; i < clampedDays; i++) {
    const d = new Date(end.getTime() - i * 86_400_000);
    const snap = await readDailyMetrics({
      day: formatUtcDay(d),
      env: options?.env,
      redis: options?.redis,
    });
    daily.push(snap);
    for (const event of ALL_METRIC_EVENTS) {
      totals[event] += snap.counts[event];
    }
  }

  return { days: clampedDays, totals, daily };
}
