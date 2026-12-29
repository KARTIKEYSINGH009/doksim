import { getEnv, type ServerEnv } from "@/lib/env";
import { getRedisClient, type RedisLike } from "@/lib/redis";
import { hashIdentifier } from "@/lib/security/identifiers";
import {
  BETA_QUOTAS,
  CALM_SAM_MESSAGES,
  getKillSwitchFeatureName,
  getUtcDayKey,
  getUtcMinuteKey,
  REDIS_KEYS,
  secondsUntilNextMinute,
  secondsUntilNextUtcDay,
  TTL_BURST_SEC,
  TTL_DAILY_SEC,
  type QuotaFeature,
} from "@/lib/ratelimit/config";

/**
 * Atomic 1-command Lua script:
 * Checks kill switches + 3 buckets (global daily, user daily, IP daily, user burst)
 * and increments ONLY if all checks pass. Eliminates check-then-increment races
 * and uses just 1 Upstash command per request.
 *
 * KEYS: [1] killGlobal, [2] killFeature, [3] globalDaily, [4] userDaily, [5] ipDaily, [6] userBurst
 * ARGV: [1] cost, [2] globalLimit, [3] userLimit, [4] ipLimit, [5] burstLimit, [6] dailyTtl, [7] burstTtl
 * Returns: { statusCode, remainingUserDaily, limitUserDaily }
 *   statusCode: "OK" | "KILL_GLOBAL" | "KILL_FEATURE" | "LIMIT_GLOBAL" | "LIMIT_USER" | "LIMIT_IP" | "LIMIT_BURST"
 */
export const ATOMIC_CONSUME_LUA = `
if redis.call("GET", KEYS[1]) == "1" then
  return {"KILL_GLOBAL", 0, tonumber(ARGV[3])}
end
if redis.call("GET", KEYS[2]) == "1" then
  return {"KILL_FEATURE", 0, tonumber(ARGV[3])}
end

local cost = tonumber(ARGV[1])
local globalLim = tonumber(ARGV[2])
local userLim = tonumber(ARGV[3])
local ipLim = tonumber(ARGV[4])
local burstLim = tonumber(ARGV[5])
local dailyTtl = tonumber(ARGV[6])
local burstTtl = tonumber(ARGV[7])

local gCur = tonumber(redis.call("GET", KEYS[3]) or "0")
if gCur + cost > globalLim then
  return {"LIMIT_GLOBAL", math.max(0, userLim - tonumber(redis.call("GET", KEYS[4]) or "0")), userLim}
end

local uCur = tonumber(redis.call("GET", KEYS[4]) or "0")
if uCur + cost > userLim then
  return {"LIMIT_USER", math.max(0, userLim - uCur), userLim}
end

local ipCur = tonumber(redis.call("GET", KEYS[5]) or "0")
if ipCur + cost > ipLim then
  return {"LIMIT_IP", math.max(0, userLim - uCur), userLim}
end

if burstLim > 0 then
  local bCur = tonumber(redis.call("GET", KEYS[6]) or "0")
  if bCur + cost > burstLim then
    return {"LIMIT_BURST", math.max(0, userLim - uCur), userLim}
  end
end

local gNext = redis.call("INCRBY", KEYS[3], cost)
if gNext == cost then redis.call("EXPIRE", KEYS[3], dailyTtl) end

local uNext = redis.call("INCRBY", KEYS[4], cost)
if uNext == cost then redis.call("EXPIRE", KEYS[4], dailyTtl) end

local ipNext = redis.call("INCRBY", KEYS[5], cost)
if ipNext == cost then redis.call("EXPIRE", KEYS[5], dailyTtl) end

if burstLim > 0 then
  local bNext = redis.call("INCRBY", KEYS[6], cost)
  if bNext == cost then redis.call("EXPIRE", KEYS[6], burstTtl) end
end

return {"OK", math.max(0, userLim - uNext), userLim}
`;

/**
 * Atomic 1-command Lua refund script (floors counters at 0; never goes negative).
 * Used when Groq/Gemini fails so users are never charged for provider outages.
 */
export const ATOMIC_REFUND_LUA = `
local cost = tonumber(ARGV[1])
for i = 1, #KEYS do
  local cur = tonumber(redis.call("GET", KEYS[i]) or "0")
  if cur > 0 then
    local nextVal = math.max(0, cur - cost)
    redis.call("SET", KEYS[i], nextVal, "KEEPTTL")
  end
end
return 1
`;

export interface QuotaReceipt {
  feature: QuotaFeature;
  cost: number;
  keysToRefund: string[];
  skipped: boolean;
}

export type QuotaDecision =
  | {
      allowed: true;
      receipt: QuotaReceipt;
      limit: number;
      remaining: number;
      resetSeconds: number;
    }
  | {
      allowed: false;
      httpStatus: 429 | 503;
      code:
        | "KILL_SWITCH_ACTIVE"
        | "RATE_LIMIT_BURST"
        | "RATE_LIMIT_USER"
        | "RATE_LIMIT_IP"
        | "RATE_LIMIT_GLOBAL"
        | "RATE_LIMIT_UNAVAILABLE";
      message: string;
      retryAfterSeconds: number;
      limit: number;
      remaining: number;
    };

export function checkEnvKillSwitch(
  feature: QuotaFeature,
  env: ServerEnv = getEnv()
): { blocked: boolean; reason?: string } {
  if (env.AI_KILL_SWITCH) {
    return { blocked: true, reason: "AI_KILL_SWITCH" };
  }
  const fName = getKillSwitchFeatureName(feature);
  if (fName === "voice" && env.AI_KILL_SWITCH_VOICE) {
    return { blocked: true, reason: "AI_KILL_SWITCH_VOICE" };
  }
  return { blocked: false };
}

export async function consumeQuota(params: {
  feature: QuotaFeature;
  userSub: string;
  clientIp: string;
  cost?: number;
  now?: Date;
  env?: ServerEnv;
  redis?: RedisLike | null;
}): Promise<QuotaDecision> {
  const env = params.env ?? getEnv();
  const now = params.now ?? new Date();
  const cost = params.cost ?? 1;
  const limits = BETA_QUOTAS[params.feature];

  // 1. Env-driven emergency kill switch (works even if Redis is offline)
  const envKill = checkEnvKillSwitch(params.feature, env);
  if (envKill.blocked) {
    return {
      allowed: false,
      httpStatus: 503,
      code: "KILL_SWITCH_ACTIVE",
      message: CALM_SAM_MESSAGES.killSwitch,
      retryAfterSeconds: 300,
      limit: limits.userPerDay,
      remaining: 0,
    };
  }

  // 2. Resolve Redis client (fail open ONLY in development when omitted/down; fail closed in staging/prod)
  let redis: RedisLike | null;
  try {
    redis = params.redis !== undefined ? params.redis : getRedisClient(env);
  } catch {
    return {
      allowed: false,
      httpStatus: 503,
      code: "RATE_LIMIT_UNAVAILABLE",
      message: CALM_SAM_MESSAGES.redisUnavailable,
      retryAfterSeconds: 60,
      limit: limits.userPerDay,
      remaining: 0,
    };
  }

  if (!redis) {
    if (env.APP_ENV === "development") {
      return {
        allowed: true,
        receipt: {
          feature: params.feature,
          cost,
          keysToRefund: [],
          skipped: true,
        },
        limit: limits.userPerDay,
        remaining: limits.userPerDay,
        resetSeconds: secondsUntilNextUtcDay(now),
      };
    }
    return {
      allowed: false,
      httpStatus: 503,
      code: "RATE_LIMIT_UNAVAILABLE",
      message: CALM_SAM_MESSAGES.redisUnavailable,
      retryAfterSeconds: 60,
      limit: limits.userPerDay,
      remaining: 0,
    };
  }

  // 3. Build zero-PII hashed keys
  const day = getUtcDayKey(now);
  const min = getUtcMinuteKey(now);
  const subHash = hashIdentifier("user", params.userSub, env);
  const ipHash = hashIdentifier("ip", params.clientIp, env);
  const killFeatureName = getKillSwitchFeatureName(params.feature);

  const globalKey = REDIS_KEYS.globalDaily(params.feature, day);
  const userKey = REDIS_KEYS.userDaily(subHash, params.feature, day);
  const ipKey = REDIS_KEYS.ipDaily(ipHash, params.feature, day);
  const burstKey = REDIS_KEYS.userBurst(subHash, params.feature, min);

  const keys = [
    REDIS_KEYS.killGlobal,
    REDIS_KEYS.killFeature(killFeatureName),
    globalKey,
    userKey,
    ipKey,
    burstKey,
  ];

  const args = [
    cost,
    limits.globalPerDay,
    limits.userPerDay,
    limits.ipPerDay,
    limits.userPerMin,
    TTL_DAILY_SEC,
    TTL_BURST_SEC,
  ];

  try {
    const result = await redis.eval<[string, number, number]>(
      ATOMIC_CONSUME_LUA,
      keys,
      args
    );
    const [status, remaining, limit] = result;

    if (status === "OK") {
      return {
        allowed: true,
        receipt: {
          feature: params.feature,
          cost,
          keysToRefund:
            limits.userPerMin > 0
              ? [globalKey, userKey, ipKey, burstKey]
              : [globalKey, userKey, ipKey],
          skipped: false,
        },
        limit,
        remaining,
        resetSeconds: secondsUntilNextUtcDay(now),
      };
    }

    if (status === "KILL_GLOBAL" || status === "KILL_FEATURE") {
      return {
        allowed: false,
        httpStatus: 503,
        code: "KILL_SWITCH_ACTIVE",
        message: CALM_SAM_MESSAGES.killSwitch,
        retryAfterSeconds: 300,
        limit,
        remaining: 0,
      };
    }

    if (status === "LIMIT_BURST") {
      return {
        allowed: false,
        httpStatus: 429,
        code: "RATE_LIMIT_BURST",
        message: CALM_SAM_MESSAGES.rateLimitBurst,
        retryAfterSeconds: secondsUntilNextMinute(now),
        limit: limits.userPerMin,
        remaining: 0,
      };
    }

    if (status === "LIMIT_GLOBAL") {
      return {
        allowed: false,
        httpStatus: 429,
        code: "RATE_LIMIT_GLOBAL",
        message: CALM_SAM_MESSAGES.rateLimitGlobal,
        retryAfterSeconds: secondsUntilNextUtcDay(now),
        limit,
        remaining: 0,
      };
    }

    return {
      allowed: false,
      httpStatus: 429,
      code: status === "LIMIT_IP" ? "RATE_LIMIT_IP" : "RATE_LIMIT_USER",
      message: CALM_SAM_MESSAGES.rateLimitDaily,
      retryAfterSeconds: secondsUntilNextUtcDay(now),
      limit,
      remaining,
    };
  } catch {
    // Runtime Redis outage: fail open ONLY in development; fail closed in staging/production
    if (env.APP_ENV === "development") {
      return {
        allowed: true,
        receipt: {
          feature: params.feature,
          cost,
          keysToRefund: [],
          skipped: true,
        },
        limit: limits.userPerDay,
        remaining: limits.userPerDay,
        resetSeconds: secondsUntilNextUtcDay(now),
      };
    }

    return {
      allowed: false,
      httpStatus: 503,
      code: "RATE_LIMIT_UNAVAILABLE",
      message: CALM_SAM_MESSAGES.redisUnavailable,
      retryAfterSeconds: 60,
      limit: limits.userPerDay,
      remaining: 0,
    };
  }
}

/**
 * Refunds a previously consumed quota receipt when an upstream AI provider fails
 * before returning a usable response. Best-effort: never throws into the caller.
 */
export async function refundQuota(
  receipt: QuotaReceipt,
  options?: { env?: ServerEnv; redis?: RedisLike | null }
): Promise<void> {
  if (receipt.skipped || receipt.keysToRefund.length === 0) return;

  try {
    const env = options?.env ?? getEnv();
    const redis = options?.redis !== undefined ? options.redis : getRedisClient(env);
    if (!redis) return;

    await redis.eval(ATOMIC_REFUND_LUA, receipt.keysToRefund, [receipt.cost]);
  } catch {
    // Refund failure must never mask the primary error response
  }
}

/**
 * Helper for Groq -> Gemini fallback: consumes from the separate `fallback` bucket
 * WITHOUT double-charging the original `chat` or `read` bucket.
 */
export async function consumeFallbackQuota(params: {
  userSub: string;
  clientIp: string;
  env?: ServerEnv;
  redis?: RedisLike | null;
}): Promise<QuotaDecision> {
  return consumeQuota({
    feature: "fallback",
    userSub: params.userSub,
    clientIp: params.clientIp,
    cost: 1,
    env: params.env,
    redis: params.redis,
  });
}
