import { describe, expect, it, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  clearRevocationCacheForTests,
  isSessionRevoked,
  revokeUserSessions,
} from "@/lib/auth/revocation";
import { guardAiRoute } from "@/lib/security/ai-guard";
import type { ServerEnv } from "@/lib/env";
import type { SessionData } from "@/lib/auth/session";
import { FakeRedis } from "./fake-redis";

function makeEnv(): ServerEnv {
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
  };
}

const SAMPLE_SESSION: SessionData = {
  sub: "google-sub-rev-test",
  ver: 1,
  iat: 1_750_000_000,
  exp: 1_750_604_800,
  abs_exp: 1_752_592_000,
  user: {
    sub: "google-sub-rev-test",
    email: "user@example.com",
    name: "Beta User",
  },
};

describe("P0.2 per-user session revocation & guardAiRoute check order", () => {
  let redis: FakeRedis;

  beforeEach(() => {
    redis = new FakeRedis();
    clearRevocationCacheForTests();
  });

  it("blocks revoked sessions via revoked_ver and caches lookup for 60s", async () => {
    const env = makeEnv();
    const t0 = 1_000_000;

    // Not revoked initially (1 Redis GET)
    expect(await isSessionRevoked("user-rev", 1, { nowMs: t0, env, redis })).toBe(false);
    expect(redis.getCalls).toBe(1);

    // Second call within 60s hits in-memory cache (still 1 Redis GET)
    expect(await isSessionRevoked("user-rev", 1, { nowMs: t0 + 10_000, env, redis })).toBe(false);
    expect(redis.getCalls).toBe(1);

    // Revoke user to version 2 -> clears local cache and blocks version 1
    await revokeUserSessions("user-rev", 2, { env, redis });
    expect(await isSessionRevoked("user-rev", 1, { nowMs: t0 + 15_000, env, redis })).toBe(true);
    expect(await isSessionRevoked("user-rev", 2, { nowMs: t0 + 15_000, env, redis })).toBe(false);
  });

  it("enforces exact guard order: auth -> origin -> kill switch -> rate limit", async () => {
    const env = makeEnv();

    // 1. Unauthenticated request returns 401 BEFORE origin or rate-limit check
    const unauthReq = new NextRequest("https://doksim.vercel.app/api/chat", {
      method: "POST",
      headers: { origin: "https://evil.com", "content-type": "text/plain" },
    });
    const unauthRes = await guardAiRoute(unauthReq, "chat", {
      env,
      redis,
      sessionOverride: null,
    });
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.errorResponse?.status).toBe(401);
    expect(redis.evalCalls).toBe(0);

    // 2. Authenticated + wrong origin returns 403 BEFORE rate-limit check
    const badOriginReq = new NextRequest("https://doksim.vercel.app/api/chat", {
      method: "POST",
      headers: { origin: "https://evil.com", "content-type": "application/json" },
    });
    const badOriginRes = await guardAiRoute(badOriginReq, "chat", {
      env,
      redis,
      sessionOverride: SAMPLE_SESSION,
    });
    expect(badOriginRes.ok).toBe(false);
    expect(badOriginRes.errorResponse?.status).toBe(403);
    expect(redis.evalCalls).toBe(0);

    // 3. Authenticated + valid origin + revoked session returns 401 BEFORE rate limit
    await revokeUserSessions(SAMPLE_SESSION.sub, 2, { env, redis });
    const validReq = new NextRequest("https://doksim.vercel.app/api/chat", {
      method: "POST",
      headers: {
        origin: "https://doksim.vercel.app",
        "content-type": "application/json",
      },
    });
    const revokedRes = await guardAiRoute(validReq, "chat", {
      env,
      redis,
      sessionOverride: SAMPLE_SESSION,
    });
    expect(revokedRes.ok).toBe(false);
    expect(revokedRes.errorResponse?.status).toBe(401);
    expect(redis.evalCalls).toBe(0);
  });

  it("returns rate-limit headers on allowed requests", async () => {
    const env = makeEnv();
    const req = new NextRequest("https://doksim.vercel.app/api/chat", {
      method: "POST",
      headers: {
        origin: "https://doksim.vercel.app",
        "content-type": "application/json",
        "x-vercel-forwarded-for": "203.0.113.55",
      },
    });

    const res = await guardAiRoute(req, "chat", {
      env,
      redis,
      sessionOverride: SAMPLE_SESSION,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.rateLimitHeaders["X-RateLimit-Limit"]).toBe("40");
      expect(res.rateLimitHeaders["X-RateLimit-Remaining"]).toBe("39");
    }
  });
});
