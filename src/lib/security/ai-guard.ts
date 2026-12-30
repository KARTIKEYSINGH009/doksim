import { NextRequest, NextResponse } from "next/server";
import { tryGetEnv, type ServerEnv } from "@/lib/env";
import { requireSession, UnauthorizedError, type SessionData } from "@/lib/auth/session";
import { isSessionRevoked } from "@/lib/auth/revocation";
import {
  assertJsonContentType,
  assertSameOrigin,
  OriginForbiddenError,
  UnsupportedMediaTypeError,
} from "@/lib/security/origin";
import { extractClientIp } from "@/lib/security/identifiers";
import { consumeQuota, type QuotaReceipt } from "@/lib/ratelimit/limiter";
import type { QuotaFeature } from "@/lib/ratelimit/config";
import type { RedisLike } from "@/lib/redis";
import { recordMetricEvent } from "@/lib/observability/metrics";
import { enforceBetaGate } from "@/lib/beta/gate";
import { BetaStoreUnavailableError, type BetaRepository } from "@/lib/beta/repository";

export type AiGuardResult =
  | {
      ok: true;
      session: SessionData;
      clientIp: string;
      receipt: QuotaReceipt;
      rateLimitHeaders: Record<string, string>;
      errorResponse: null;
    }
  | {
      ok: false;
      session: null;
      clientIp: null;
      receipt: null;
      rateLimitHeaders: null;
      errorResponse: NextResponse;
    };

/**
 * Unified P0.2 guard for all AI-spending POST routes (chat, read, voice token mint, voice heartbeat).
 *
 * Strict execution order:
 *   1. Auth (requireSession + per-user Redis revoked_ver check) -> 401
 *   2. Origin + JSON Content-Type -> 403 / 415
 *   2b. Beta gate (inert when BETA_GATE_ENABLED=false) -> 403 BETA_ACCESS_REQUIRED
 *   3. Kill switch (env + Redis) -> 503 (calm Sam-style JSON)
 *   4. 3-bucket atomic rate limit (global, per-user, per-IP + burst) -> 429 + Retry-After
 *   5. Handler proceeds (consent/redaction gates run in route, after beta)
 */
export async function guardAiRoute(
  req: NextRequest,
  feature: QuotaFeature,
  options?: {
    cost?: number;
    requireJson?: boolean;
    env?: ServerEnv;
    redis?: RedisLike | null;
    sessionOverride?: SessionData | null;
    betaRepo?: BetaRepository;
    betaGateEnabled?: boolean;
  }
): Promise<AiGuardResult> {
  const env = options?.env ?? tryGetEnv();
  if (!env) {
    return {
      ok: false,
      session: null,
      clientIp: null,
      receipt: null,
      rateLimitHeaders: null,
      errorResponse: NextResponse.json(
        { error: "auth_not_configured", message: "Sign-in is not configured on the server yet." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  // 1. Auth + per-user revocation check
  let session: SessionData;
  try {
    if (options?.sessionOverride !== undefined) {
      if (!options.sessionOverride) throw new UnauthorizedError();
      session = options.sessionOverride;
    } else {
      session = await requireSession(env);
    }
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      void recordMetricEvent("auth_failure", { env, redis: options?.redis });
      return {
        ok: false,
        session: null,
        clientIp: null,
        receipt: null,
        rateLimitHeaders: null,
        errorResponse: NextResponse.json(
          { error: "unauthorized" },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    throw err;
  }

  const revoked = await isSessionRevoked(session.sub, session.ver, {
    env,
    redis: options?.redis,
  });
  if (revoked) {
    void recordMetricEvent("auth_failure", { env, redis: options?.redis });
    return {
      ok: false,
      session: null,
      clientIp: null,
      receipt: null,
      rateLimitHeaders: null,
      errorResponse: NextResponse.json(
        { error: "session_revoked" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  // 2. Same-origin CSRF check + JSON Content-Type check
  try {
    assertSameOrigin(req, env);
    if (options?.requireJson !== false) {
      assertJsonContentType(req);
    }
  } catch (err) {
    if (err instanceof OriginForbiddenError) {
      return {
        ok: false,
        session: null,
        clientIp: null,
        receipt: null,
        rateLimitHeaders: null,
        errorResponse: NextResponse.json(
          { error: "forbidden_origin" },
          { status: 403, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    if (err instanceof UnsupportedMediaTypeError) {
      return {
        ok: false,
        session: null,
        clientIp: null,
        receipt: null,
        rateLimitHeaders: null,
        errorResponse: NextResponse.json(
          { error: "unsupported_media_type" },
          { status: 415, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    throw err;
  }

  // 2b. Beta gate before any quota burn (chat/read/voice mint/heartbeat).
  try {
    const betaGate = await enforceBetaGate({
      userSub: session.sub,
      email: session.user.email,
      name: session.user.name,
      emailVerified: true,
      repo: options?.betaRepo,
      enabled: options?.betaGateEnabled ?? env.BETA_GATE_ENABLED,
      adminEmailsRaw: env.ADMIN_EMAILS,
      allowlistRaw: env.BETA_ALLOWLIST_EMAILS,
      cohortCap: env.BETA_MAX_MEMBERS,
    });
    if (!betaGate.allowed) {
      return {
        ok: false,
        session: null,
        clientIp: null,
        receipt: null,
        rateLimitHeaders: null,
        errorResponse: betaGate.errorResponse,
      };
    }
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError) {
      return {
        ok: false,
        session: null,
        clientIp: null,
        receipt: null,
        rateLimitHeaders: null,
        errorResponse: NextResponse.json(
          { error: "beta_store_unavailable", message: err.message },
          { status: 503, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    throw err;
  }

  // 3 & 4. Kill switch + 3-bucket atomic rate limit
  const clientIp = extractClientIp(req);
  const decision = await consumeQuota({
    feature,
    userSub: session.sub,
    clientIp,
    cost: options?.cost ?? 1,
    env,
    redis: options?.redis,
  });

  if (!decision.allowed) {
    void recordMetricEvent(
      decision.code === "KILL_SWITCH_ACTIVE"
        ? "kill_switch_hit"
        : decision.code === "RATE_LIMIT_UNAVAILABLE"
          ? "guard_503"
          : "rate_limited",
      { env, redis: options?.redis }
    );
    const headers: Record<string, string> = {
      "Cache-Control": "no-store, max-age=0",
      "Retry-After": String(decision.retryAfterSeconds),
      "X-RateLimit-Limit": String(decision.limit),
      "X-RateLimit-Remaining": String(decision.remaining),
      "X-RateLimit-Reset": String(decision.retryAfterSeconds),
    };

    return {
      ok: false,
      session: null,
      clientIp: null,
      receipt: null,
      rateLimitHeaders: null,
      errorResponse: NextResponse.json(
        {
          error:
            decision.code === "KILL_SWITCH_ACTIVE"
              ? "feature_paused"
              : decision.code === "RATE_LIMIT_UNAVAILABLE"
                ? "service_unavailable"
                : "rate_limit_exceeded",
          code: decision.code,
          feature,
          message: decision.message,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
        {
          status: decision.httpStatus,
          headers,
        }
      ),
    };
  }

  const rateLimitHeaders: Record<string, string> = {
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(decision.resetSeconds),
  };

  return {
    ok: true,
    session,
    clientIp,
    receipt: decision.receipt,
    rateLimitHeaders,
    errorResponse: null,
  };
}
