import { NextResponse } from "next/server";
import { parseAdminAllowlist } from "@/lib/observability/admin-auth";
import { isEmailAllowlisted } from "@/lib/beta/allowlist";
import {
  getBetaCohortCap,
  hashAllowlistEmail,
} from "@/lib/beta/invite";
import {
  getDefaultBetaRepository,
  type BetaRepository,
  type BetaMemberRecord,
} from "@/lib/beta/repository";

export type { BetaRepository, BetaMemberRecord };
import type { RedisLike } from "@/lib/redis";
import { getRedisClient } from "@/lib/redis";
import { hashIdentifier } from "@/lib/security/identifiers";
import { tryGetEnv } from "@/lib/env";
import crypto from "node:crypto";

function hashRedeemId(namespace: "user" | "ip", raw: string): string | null {
  const env = tryGetEnv();
  if (env) return hashIdentifier(namespace, raw, env);
  if (process.env.NODE_ENV === "production") return null;
  return crypto
    .createHmac("sha256", "doksim-dev-redeem-hash")
    .update(`${namespace}:${raw.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 24);
}

export function isBetaGateEnabled(): boolean {
  const raw = process.env.BETA_GATE_ENABLED;
  return raw === "true" || raw === "1";
}

export type BetaAccessSource =
  | "gate_off"
  | "admin"
  | "allowlist"
  | "member"
  | "blocked"
  | "guest";

export type BetaGateDecision =
  | {
      allowed: true;
      source: "gate_off" | "admin" | "allowlist" | "member";
      onboardedAt: string | null;
      cohortFull: boolean;
      errorResponse: null;
    }
  | {
      allowed: false;
      source: "blocked";
      onboardedAt: null;
      cohortFull: boolean;
      errorResponse: NextResponse;
    };

export function buildBetaAccessRequiredResponse(cohortFull = false): NextResponse {
  return NextResponse.json(
    {
      error: "BETA_ACCESS_REQUIRED",
      code: "BETA_ACCESS_REQUIRED",
      message: "Closed beta access required. Enter an invite code or join the waitlist.",
      cohortFull,
    },
    { status: 403, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * Enforces closed-beta membership on protected AI & cases routes.
 * Required route guard order:
 *   Auth (401) -> Origin (403) -> Beta Gate (403 BETA_ACCESS_REQUIRED)
 *   -> Consent Gate (403 CONSENT_REQUIRED) -> Redaction Gate (400/422)
 *   -> P0.2 Kill Switch & Rate Limit (503/429)
 *
 * - When `BETA_GATE_ENABLED=false`, returns allowed immediately (100% inert).
 * - Independent of `SYNC_ENABLED` (uses Neon beta tables even when SYNC_ENABLED=false).
 * - Defaults to `getDefaultBetaRepository()` (real NeonBetaRepository via `withUserContext`).
 */
export async function enforceBetaGate(params: {
  userSub: string;
  email: string;
  name?: string;
  emailVerified?: boolean;
  repo?: BetaRepository;
  enabled?: boolean;
  adminEmailsRaw?: string;
  allowlistRaw?: string;
  cohortCap?: number;
}): Promise<BetaGateDecision> {
  const enabled = params.enabled ?? isBetaGateEnabled();
  if (!enabled) {
    return {
      allowed: true,
      source: "gate_off",
      onboardedAt: null,
      cohortFull: false,
      errorResponse: null,
    };
  }

  const normalizedEmail = params.email.trim().toLowerCase();
  const emailVerified = params.emailVerified ?? true;

  // 1. Admin bypass (ADMIN_EMAILS) — always allowed even if cohort is full
  const admins = parseAdminAllowlist(params.adminEmailsRaw ?? process.env.ADMIN_EMAILS);
  if (emailVerified && admins.has(normalizedEmail)) {
    return {
      allowed: true,
      source: "admin",
      onboardedAt: new Date(0).toISOString(),
      cohortFull: false,
      errorResponse: null,
    };
  }

  const repo = params.repo ?? getDefaultBetaRepository();
  const cohortCap = params.cohortCap ?? getBetaCohortCap();

  // 2. Existing member check via real Neon repository
  const existing = await repo.getMember(params.userSub);
  if (existing) {
    if (existing.status === "active") {
      return {
        allowed: true,
        source: existing.source === "allowlist" ? "allowlist" : "member",
        onboardedAt: existing.onboardedAt,
        cohortFull: false,
        errorResponse: null,
      };
    }
    // Revoked member is blocked immediately (cannot bypass via allowlist)
    return {
      allowed: false,
      source: "blocked",
      onboardedAt: null,
      cohortFull: false,
      errorResponse: buildBetaAccessRequiredResponse(false),
    };
  }

  // 3. Personal email allowlist auto-enrollment (env BETA_ALLOWLIST_EMAILS + DB beta_allowlist)
  if (emailVerified && normalizedEmail) {
    const envAllowlisted = isEmailAllowlisted({
      email: normalizedEmail,
      emailVerified,
      allowlistRaw: params.allowlistRaw,
    });
    let emailHash: string | null = null;
    try {
      emailHash = hashAllowlistEmail(normalizedEmail);
    } catch {
      emailHash = null;
    }

    const enroll = await repo.enrollAllowlistMember({
      userSub: params.userSub,
      profile: { email: normalizedEmail, name: params.name?.trim() || normalizedEmail },
      emailHash,
      envAllowlisted,
      cohortCap,
    });

    if (enroll.enrolled) {
      return {
        allowed: true,
        source: "allowlist",
        onboardedAt: enroll.onboardedAt,
        cohortFull: false,
        errorResponse: null,
      };
    }

    if (enroll.reason === "COHORT_FULL") {
      return {
        allowed: false,
        source: "blocked",
        onboardedAt: null,
        cohortFull: true,
        errorResponse: buildBetaAccessRequiredResponse(true),
      };
    }
  }

  // 4. Non-member blocked: return cohortFull hint for UI (Waitlist vs Invite Sheet)
  const cohort = await repo.getCohortStatus(cohortCap);
  return {
    allowed: false,
    source: "blocked",
    onboardedAt: null,
    cohortFull: cohort.cohortFull,
    errorResponse: buildBetaAccessRequiredResponse(cohort.cohortFull),
  };
}

/**
 * Redis brute-force limiter for POST /api/beta/redeem.
 * Caps: 5 attempts/hour per user, 10 attempts/hour per IP.
 */
export async function checkRedeemRateLimit(params: {
  userSub: string;
  ip: string;
  redis?: RedisLike | null;
}): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const redis = params.redis !== undefined ? params.redis : getRedisClient();
  if (!redis) {
    // Fail closed outside development: invite guessing must stay capped.
    return process.env.NODE_ENV === "production"
      ? { allowed: false, retryAfterSeconds: 3600 }
      : { allowed: true, retryAfterSeconds: 0 };
  }

  const userHash = hashRedeemId("user", params.userSub);
  const ipHash = hashRedeemId("ip", params.ip || "unknown");
  if (!userHash || !ipHash) return { allowed: false, retryAfterSeconds: 3600 };
  const userKey = `doksim:beta:redeem:u:${userHash}`;
  const ipKey = `doksim:beta:redeem:ip:${ipHash}`;

  const [uCount, ipCount] = await Promise.all([
    redis.incr(userKey),
    redis.incr(ipKey),
  ]);

  if (uCount === 1) await redis.expire(userKey, 3600);
  if (ipCount === 1) await redis.expire(ipKey, 3600);

  if (uCount > 5 || ipCount > 10) {
    return { allowed: false, retryAfterSeconds: 3600 };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function getNextUtcResetInfo(now = new Date()): {
  nextUtcIso: string;
  displayLabel: string;
} {
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0)
  );
  return {
    nextUtcIso: next.toISOString(),
    displayLabel: "00:00 UTC (05:30 IST)",
  };
}

/** Back-compat name used by P0.7 tests/routes. */
export async function checkInviteRedeemBruteForce(params: {
  userSub: string;
  clientIp: string;
  redis?: RedisLike | null;
  env?: unknown;
}): Promise<{ allowed: boolean; retryAfterSeconds: number; retryAfterSec: number }> {
  const res = await checkRedeemRateLimit({
    userSub: params.userSub,
    ip: params.clientIp,
    redis: params.redis,
  });
  return { ...res, retryAfterSec: res.retryAfterSeconds };
}
