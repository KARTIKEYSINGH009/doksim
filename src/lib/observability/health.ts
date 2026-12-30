import { getRedisClient, type RedisLike } from "@/lib/redis";
import { getDbPool } from "@/lib/db";
import { tryGetEnv } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface HealthProbeDeps {
  redisPing?: () => Promise<boolean>;
  dbPing?: () => Promise<boolean>;
  sentryConfigured?: boolean;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

export async function runHealthCheck(
  deep: boolean,
  deps?: HealthProbeDeps
): Promise<{ statusCode: 200 | 500 | 503; body: Record<string, unknown> }> {
  const sentryConfigured =
    deps?.sentryConfigured !== undefined
      ? deps.sentryConfigured
      : Boolean(process.env.SENTRY_DSN?.trim());

  // Preserve the pre-P0.6 contract: a misconfigured server reports 500
  // "misconfigured" (no details) instead of a false-green shallow 200.
  // Unit tests inject deps and skip env validation.
  const env = deps ? null : tryGetEnv();
  if (!deps && !env) {
    return {
      statusCode: 500 as const,
      body: { status: "misconfigured", timestamp: new Date().toISOString() },
    };
  }
  const base = {
    status: "ok" as "ok" | "degraded",
    app: "doksim",
    env: env?.APP_ENV ?? process.env.APP_ENV ?? process.env.NODE_ENV ?? "development",
    commitSha: env?.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local",
    sentryConfigured,
    timestamp: new Date().toISOString(),
  };

  if (!deep) {
    return { statusCode: 200, body: base };
  }

  let redisStatus: "ok" | "degraded" | "unconfigured" = "unconfigured";
  let dbStatus: "ok" | "degraded" | "unconfigured" = "unconfigured";

  // Redis probe
  try {
    if (deps?.redisPing) {
      redisStatus = (await withTimeout(deps.redisPing(), 1500)) ? "ok" : "degraded";
    } else {
      const redis: RedisLike | null = getRedisClient();
      if (redis) {
        await withTimeout(redis.get("__health_ping__"), 1500);
        redisStatus = "ok";
      } else if (env && env.APP_ENV !== "development") {
        redisStatus = "degraded";
      }
    }
  } catch {
    redisStatus = "degraded";
  }

  // DB probe (only when sync/DB is configured)
  try {
    if (deps?.dbPing) {
      dbStatus = (await withTimeout(deps.dbPing(), 1500)) ? "ok" : "degraded";
    } else {
      const pool = getDbPool();
      if (pool) {
        await withTimeout(pool.query("SELECT 1"), 1500);
        dbStatus = "ok";
      } else if (env?.SYNC_ENABLED) {
        dbStatus = "degraded";
      }
    }
  } catch {
    dbStatus = "degraded";
  }

  const degraded = redisStatus === "degraded" || dbStatus === "degraded";
  return {
    statusCode: degraded ? 503 : 200,
    body: {
      ...base,
      status: degraded ? "degraded" : "ok",
      checks: {
        redis: redisStatus,
        database: dbStatus,
      },
    },
  };
}

