import { describe, expect, it, beforeEach } from "vitest";
import { consumeFallbackQuota, consumeQuota, refundQuota } from "@/lib/ratelimit/limiter";
import { BETA_QUOTAS, REDIS_KEYS } from "@/lib/ratelimit/config";
import type { ServerEnv } from "@/lib/env";
import { FakeRedis } from "./fake-redis";

function makeProdEnv(overrides: Partial<ServerEnv> = {}): ServerEnv {
  return {
    APP_ENV: "production",
    APP_ORIGIN: "https://doksim.vercel.app",
    ALLOWED_ORIGINS: ["https://doksim.vercel.app"],
    CSP_MODE: "enforce",
    GOOGLE_CLIENT_ID: "prod-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "prod-client-secret-placeholder",
    SESSION_SIGNING_SECRET: "prod_test_secret_at_least_32_characters_long_0001",
    SESSION_SIGNING_SECRET_PREVIOUS: undefined,
    SESSION_MIN_VERSION: 1,
    PROD_ORIGIN_GUARD: "https://doksim.vercel.app",
    GROQ_API_KEY: "prod-groq-placeholder",
    GEMINI_API_KEY: "prod-gemini-placeholder",
    UPSTASH_REDIS_REST_URL: "https://fake-prod.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "fake-prod-token",
    REDIS_KEY_HASH_SECRET: undefined,
    AI_KILL_SWITCH: false,
    AI_KILL_SWITCH_VOICE: false,
    SYNC_ENABLED: false,
    CONSENT_GATE_ENABLED: false,
    REDACTION_GATE_ENABLED: false,
    RETENTION_TOMBSTONE_DAYS: 30,
    RETENTION_AUDIT_LOG_DAYS: 180,
    DATABASE_URL: undefined,
    DATABASE_URL_UNPOOLED: undefined,
    VERCEL_ENV: "production",
    VERCEL_GIT_COMMIT_REF: "main",
    BETA_GATE_ENABLED: false,
    NEXT_PUBLIC_BETA_GATE_ENABLED: false,
    BETA_MAX_MEMBERS: 20,
    BETA_INVITE_PEPPER: undefined,
    BETA_INVITE_PEPPER_PREVIOUS: undefined,
    BETA_ALLOWLIST_EMAILS: undefined,
    VERCEL_GIT_COMMIT_SHA: "abc1234",
    ...overrides,
  };
}

describe("P0.2 3-bucket Redis caps, kill switches, refunds & fail modes", () => {
  let redis: FakeRedis;
  const fixedNow = new Date("2026-12-29T12:00:00.000Z");

  beforeEach(() => {
    redis = new FakeRedis();
  });

  it("enforces per-user daily limit and returns 429 when exceeded", async () => {
    const env = makeProdEnv();
    // Spread across minutes so burst doesn't trigger first
    for (let i = 0; i < BETA_QUOTAS.read.userPerDay; i++) {
      const t = new Date(fixedNow.getTime() + i * 65_000);
      const res = await consumeQuota({
        feature: "read",
        userSub: "user-alpha",
        clientIp: "203.0.113.10",
        now: t,
        env,
        redis,
      });
      expect(res.allowed).toBe(true);
    }

    const blocked = await consumeQuota({
      feature: "read",
      userSub: "user-alpha",
      clientIp: "203.0.113.10",
      now: new Date(fixedNow.getTime() + 20 * 65_000),
      env,
      redis,
    });
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.httpStatus).toBe(429);
      expect(blocked.code).toBe("RATE_LIMIT_USER");
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    }
  });

  it("keeps per-user and per-IP buckets independent", async () => {
    const env = makeProdEnv();
    // Exhaust User A on IP 1
    for (let i = 0; i < BETA_QUOTAS.read.userPerDay; i++) {
      await consumeQuota({
        feature: "read",
        userSub: "user-a",
        clientIp: "203.0.113.1",
        now: new Date(fixedNow.getTime() + i * 65_000),
        env,
        redis,
      });
    }

    // User B on the same IP 1 still succeeds (IP daily cap is 20 > user cap 10)
    const userB = await consumeQuota({
      feature: "read",
      userSub: "user-b",
      clientIp: "203.0.113.1",
      now: fixedNow,
      env,
      redis,
    });
    expect(userB.allowed).toBe(true);

    // Exhaust IP 1 with User B (total 20 on IP 1), then User C on IP 1 is blocked by IP cap
    for (let i = 1; i < BETA_QUOTAS.read.userPerDay; i++) {
      await consumeQuota({
        feature: "read",
        userSub: "user-b",
        clientIp: "203.0.113.1",
        now: new Date(fixedNow.getTime() + i * 65_000),
        env,
        redis,
      });
    }

    const userC = await consumeQuota({
      feature: "read",
      userSub: "user-c",
      clientIp: "203.0.113.1",
      now: fixedNow,
      env,
      redis,
    });
    expect(userC.allowed).toBe(false);
    if (!userC.allowed) {
      expect(userC.code).toBe("RATE_LIMIT_IP");
    }
  });

  it("enforces global daily cap across all users", async () => {
    const env = makeProdEnv();
    const globalKey = REDIS_KEYS.globalDaily("voice_mint", "2026-12-29");
    await redis.set(globalKey, BETA_QUOTAS.voice_mint.globalPerDay);

    const blocked = await consumeQuota({
      feature: "voice_mint",
      userSub: "brand-new-user",
      clientIp: "198.51.100.42",
      now: fixedNow,
      env,
      redis,
    });
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.httpStatus).toBe(429);
      expect(blocked.code).toBe("RATE_LIMIT_GLOBAL");
    }
  });

  it("blocks immediately with 503 on env kill switch and Redis runtime kill switch", async () => {
    // Env global kill switch
    const envKill = await consumeQuota({
      feature: "chat",
      userSub: "user-1",
      clientIp: "203.0.113.5",
      env: makeProdEnv({ AI_KILL_SWITCH: true }),
      redis,
    });
    expect(envKill.allowed).toBe(false);
    if (!envKill.allowed) {
      expect(envKill.httpStatus).toBe(503);
      expect(envKill.code).toBe("KILL_SWITCH_ACTIVE");
    }

    // Redis runtime feature kill switch (voice only; chat stays open)
    await redis.set(REDIS_KEYS.killFeature("voice"), "1");
    const voiceBlocked = await consumeQuota({
      feature: "voice_mint",
      userSub: "user-1",
      clientIp: "203.0.113.5",
      env: makeProdEnv(),
      redis,
    });
    expect(voiceBlocked.allowed).toBe(false);
    if (!voiceBlocked.allowed) {
      expect(voiceBlocked.httpStatus).toBe(503);
      expect(voiceBlocked.code).toBe("KILL_SWITCH_ACTIVE");
    }

    const chatAllowed = await consumeQuota({
      feature: "chat",
      userSub: "user-1",
      clientIp: "203.0.113.5",
      env: makeProdEnv(),
      redis,
    });
    expect(chatAllowed.allowed).toBe(true);
  });

  it("fails CLOSED (503) when Redis is down in production, and fails OPEN in development", async () => {
    redis.shouldThrow = true;

    const prodRes = await consumeQuota({
      feature: "chat",
      userSub: "user-1",
      clientIp: "203.0.113.5",
      env: makeProdEnv({ APP_ENV: "production" }),
      redis,
    });
    expect(prodRes.allowed).toBe(false);
    if (!prodRes.allowed) {
      expect(prodRes.httpStatus).toBe(503);
      expect(prodRes.code).toBe("RATE_LIMIT_UNAVAILABLE");
    }

    const devRes = await consumeQuota({
      feature: "chat",
      userSub: "user-1",
      clientIp: "127.0.0.1",
      env: makeProdEnv({
        APP_ENV: "development",
        APP_ORIGIN: "http://localhost:3000",
        ALLOWED_ORIGINS: ["http://localhost:3000"],
      }),
      redis,
    });
    expect(devRes.allowed).toBe(true);
  });

  it("refunds quota on upstream provider failure and tracks fallback without double-charging chat", async () => {
    const env = makeProdEnv();
    const chatDecision = await consumeQuota({
      feature: "chat",
      userSub: "user-refund",
      clientIp: "203.0.113.9",
      now: fixedNow,
      env,
      redis,
    });
    expect(chatDecision.allowed).toBe(true);
    if (!chatDecision.allowed) return;

    // Fallback consumes from `fallback` bucket, NOT `chat`
    const fbDecision = await consumeFallbackQuota({
      userSub: "user-refund",
      clientIp: "203.0.113.9",
      env,
      redis,
    });
    expect(fbDecision.allowed).toBe(true);
    if (!fbDecision.allowed) return;

    // Simulate both providers failing -> refund both
    await refundQuota(chatDecision.receipt, { env, redis });
    await refundQuota(fbDecision.receipt, { env, redis });

    // Next chat call sees full remaining quota restored (limit - 1)
    const retry = await consumeQuota({
      feature: "chat",
      userSub: "user-refund",
      clientIp: "203.0.113.9",
      now: fixedNow,
      env,
      redis,
    });
    expect(retry.allowed).toBe(true);
    if (retry.allowed) {
      expect(retry.remaining).toBe(BETA_QUOTAS.chat.userPerDay - 1);
    }
  });

  it("never stores raw user_sub or raw IP address in Redis keys", async () => {
    const env = makeProdEnv();
    await consumeQuota({
      feature: "chat",
      userSub: "secret-google-sub-999",
      clientIp: "203.0.113.77",
      now: fixedNow,
      env,
      redis,
    });

    const allKeys = Array.from(redis.store.keys()).join(" ");
    expect(allKeys).not.toContain("secret-google-sub-999");
    expect(allKeys).not.toContain("203.0.113.77");
  });
});
