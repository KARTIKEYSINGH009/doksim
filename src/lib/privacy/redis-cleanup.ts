import { getRedisClient, type RedisLike } from "@/lib/redis";
import { hashIdentifier } from "@/lib/security/identifiers";
import { getEnv, type ServerEnv } from "@/lib/env";
import { REDIS_KEYS, getUtcDayKey, type QuotaFeature } from "@/lib/ratelimit/config";

/**
 * Cleans up user-scoped ephemeral Redis keys (voice heartbeat / daily quota keys)
 * on full account deletion. Leaves `revoked_ver` intact so existing cookies stay invalid.
 */
export async function cleanupUserRedisKeys(
  userSub: string,
  options?: { env?: ServerEnv; redis?: RedisLike | null }
): Promise<number> {
  const env = options?.env ?? getEnv();
  const redis = options?.redis !== undefined ? options.redis : getRedisClient(env);
  if (!redis) return 0;

  const subHash = hashIdentifier("user", userSub, env);
  const today = getUtcDayKey();
  const features: QuotaFeature[] = ["chat", "read", "fallback", "voice_mint", "voice_sec"];
  const keysToDelete = [
    ...features.map((feature) => REDIS_KEYS.userDaily(subHash, feature, today)),
    `doksim:rl:privacy_req:${today}:${subHash}`,
  ];

  let cleaned = 0;
  for (const key of keysToDelete) {
    try {
      await redis.del(key);
      cleaned += 1;
    } catch {
      // Best-effort cleanup; TTLs still guarantee expiry
    }
  }
  return cleaned;
}

