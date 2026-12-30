import { Redis } from "@upstash/redis";
import { getEnv, type ServerEnv } from "@/lib/env";

/**
 * Minimal Redis interface used by Doksim P0.2 so Vitest 2 unit tests can inject
 * an in-memory fake with zero real network calls to Upstash.
 */
export interface RedisLike {
  get<T = string | null>(key: string): Promise<T | null>;
  set(key: string, value: string | number, opts?: { ex?: number }): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  incr(key: string): Promise<number>;
  incrby(key: string, amount: number): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  eval<T = unknown>(script: string, keys: string[], args: (string | number)[]): Promise<T>;
}

let cachedClient: RedisLike | null = null;
let warnedLocalNoRedis = false;

/**
 * Returns the configured Upstash REST Redis client, or null ONLY in APP_ENV=development
 * when UPSTASH_REDIS_REST_URL / TOKEN are intentionally omitted.
 * In staging/production, getEnv() enforces presence; this throws if misconfigured.
 */
export function getRedisClient(env: ServerEnv = getEnv()): RedisLike | null {
  if (cachedClient) {
    return cachedClient;
  }

  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) {
    if (env.APP_ENV === "development") {
      if (!warnedLocalNoRedis) {
        warnedLocalNoRedis = true;
        console.warn(
          "[Doksim Redis] UPSTASH_REDIS_REST_URL/TOKEN not set in development — rate limits running in local fail-open mode."
        );
      }
      return null;
    }
    throw new Error("[Doksim Redis] Upstash Redis credentials missing outside development");
  }

  const client = new Redis({
    url: env.UPSTASH_REDIS_REST_URL,
    token: env.UPSTASH_REDIS_REST_TOKEN,
  });

  cachedClient = client as unknown as RedisLike;
  return cachedClient;
}

/**
 * Injects a fake/mock Redis client for Vitest tests. Never call in production code.
 */
export function setRedisClientForTests(client: RedisLike | null): void {
  cachedClient = client;
  warnedLocalNoRedis = false;
}
