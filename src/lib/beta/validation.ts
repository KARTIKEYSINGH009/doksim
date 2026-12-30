import { z } from "zod";
import { getEnv } from "@/lib/env";
import { getRedisClient, type RedisLike } from "@/lib/redis";
import { hashIdentifier } from "@/lib/security/identifiers";

export const feedbackSchema = z.object({
  category: z.enum(["bug", "confusing", "wrong_read", "feature"]),
  rating: z.number().int().min(1).max(5).optional(),
  message: z.string().trim().min(5).max(1000),
  attachRedactedExcerpt: z.boolean().default(false),
  redactedExcerpt: z.string().trim().max(1000).optional(),
});

export const waitlistSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address."),
  note: z.string().trim().max(300).optional(),
  consent: z.literal(true, { error: "Please tick the privacy consent box to join the waitlist." }),
  website: z.string().max(200).optional(),
});

export async function checkFeedbackRateLimit(userSub: string, redisOverride?: RedisLike | null): Promise<boolean> {
  const env = getEnv();
  const redis = redisOverride !== undefined ? redisOverride : getRedisClient(env);
  if (!redis) return env.APP_ENV !== "production";
  const day = new Date().toISOString().slice(0, 10);
  const key = `doksim:beta:fb:${day}:${hashIdentifier("user", userSub, env)}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 86_400);
  return count <= 10;
}
