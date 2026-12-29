import { getEnv, type ServerEnv } from "@/lib/env";
import { getRedisClient, type RedisLike } from "@/lib/redis";
import { hashIdentifier } from "@/lib/security/identifiers";
import { REDIS_KEYS } from "@/lib/ratelimit/config";

const CACHE_TTL_MS = 60_000; // 60s per-isolate cache keeps Upstash command burn minimal
const CACHE_MAX_ENTRIES = 500;

interface CacheEntry {
  minVersion: number;
  expiresAt: number;
}

const revocationCache = new Map<string, CacheEntry>();

function setCache(key: string, minVersion: number, nowMs: number): void {
  if (revocationCache.size >= CACHE_MAX_ENTRIES) {
    const firstKey = revocationCache.keys().next().value;
    if (firstKey) revocationCache.delete(firstKey);
  }
  revocationCache.set(key, {
    minVersion,
    expiresAt: nowMs + CACHE_TTL_MS,
  });
}

/**
 * Checks whether a single user's session version has been revoked in Redis
 * (`doksim:revoked_ver:{subHash}`).
 *
 * Uses a 60s in-memory cache per serverless isolate so repeated page/API calls
 * cost at most 1 Redis GET per active user per minute (~300 cmds/day at 20 users).
 *
 * If Redis is momentarily unreachable, falls back to global SESSION_MIN_VERSION
 * (fail-open for read-only session checks; AI spending routes still fail-closed).
 */
export async function isSessionRevoked(
  userSub: string,
  tokenVersion: number,
  options?: { nowMs?: number; env?: ServerEnv; redis?: RedisLike | null }
): Promise<boolean> {
  const env = options?.env ?? getEnv();
  const nowMs = options?.nowMs ?? Date.now();
  const subHash = hashIdentifier("user", userSub, env);

  const cached = revocationCache.get(subHash);
  if (cached && cached.expiresAt > nowMs) {
    return tokenVersion < cached.minVersion;
  }

  let redis: RedisLike | null;
  try {
    redis = options?.redis !== undefined ? options.redis : getRedisClient(env);
  } catch {
    return false;
  }

  if (!redis) {
    return false;
  }

  try {
    const raw = await redis.get<string | number>(REDIS_KEYS.revokedVer(subHash));
    const minVersion = raw !== null && raw !== undefined ? Number(raw) : 0;
    const safeMin = Number.isFinite(minVersion) ? minVersion : 0;
    setCache(subHash, safeMin, nowMs);
    return tokenVersion < safeMin;
  } catch {
    return false;
  }
}

/**
 * Revokes all sessions for a single user with version < newMinVersion (e.g., on logout-all or ban).
 * Stored for 31 days (> 30-day absolute session TTL).
 */
export async function revokeUserSessions(
  userSub: string,
  newMinVersion: number,
  options?: { env?: ServerEnv; redis?: RedisLike | null }
): Promise<void> {
  const env = options?.env ?? getEnv();
  const redis = options?.redis !== undefined ? options.redis : getRedisClient(env);
  if (!redis) return;

  const subHash = hashIdentifier("user", userSub, env);
  await redis.set(REDIS_KEYS.revokedVer(subHash), newMinVersion, {
    ex: 31 * 24 * 60 * 60,
  });
  revocationCache.delete(subHash);
}

export function clearRevocationCacheForTests(): void {
  revocationCache.clear();
}
