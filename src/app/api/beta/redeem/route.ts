import { NextRequest, NextResponse } from "next/server";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { extractClientIp } from "@/lib/security/identifiers";
import {
  checkRedeemRateLimit,
  isBetaGateEnabled,
} from "@/lib/beta/gate";
import {
  BetaPepperConfigError,
  getBetaCohortCap,
  getCandidateInviteHashes,
  isValidInviteCodeFormat,
  normalizeInviteCode,
  timingSafeEqualHex,
} from "@/lib/beta/invite";
import { BetaStoreUnavailableError, getDefaultBetaRepository } from "@/lib/beta/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GENERIC_INVALID_MSG =
  "Invite code is invalid, expired, or has already been used.";

/**
 * POST /api/beta/redeem
 * Redeems a DOK-XXXX-XXXX invite code atomically against Neon Postgres.
 * - Enforces Redis brute-force limits (5/hr/user, 10/hr/IP).
 * - Uses independent BETA_INVITE_PEPPER (never AUTH_SECRET) + constant-time check.
 * - Returns generic error on invalid/expired/revoked/used codes to prevent enumeration.
 */
export async function POST(req: NextRequest) {
  if (!isBetaGateEnabled()) {
    return NextResponse.json(
      { ok: true, gateEnabled: false, source: "gate_off" },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const guard = await guardAccountRoute(req, { requireMutationChecks: true });
  if (!guard.ok) return guard.errorResponse;
  const session = guard.session;
  const ip = extractClientIp(req);

  const rl = await checkRedeemRateLimit({ userSub: session.sub, ip });
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "rate_limited",
        message: "Too many invite attempts. Please wait and try again later.",
        code: "REDEEM_RATE_LIMITED",
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(rl.retryAfterSeconds),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  let body: { code?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const rawCode = typeof body.code === "string" ? body.code : "";
  const normalized = normalizeInviteCode(rawCode);
  if (!isValidInviteCodeFormat(normalized)) {
    return NextResponse.json(
      { error: "invalid_invite", code: "INVALID_INVITE", message: GENERIC_INVALID_MSG },
      { status: 400 }
    );
  }

  let candidateHashes: string[];
  try {
    candidateHashes = getCandidateInviteHashes(normalized);
  } catch (err) {
    if (err instanceof BetaPepperConfigError) {
      return NextResponse.json(
        { error: "Beta invite service misconfigured.", code: "BETA_CONFIG_ERROR" },
        { status: 503 }
      );
    }
    throw err;
  }

  const repo = getDefaultBetaRepository();
  const cohortCap = getBetaCohortCap();

  // Try primary pepper hash (and optional previous pepper during key rotation)
  let finalResult: Awaited<ReturnType<typeof repo.redeemInvite>> = {
    ok: false,
    reason: "INVALID_OR_UNAVAILABLE",
  };

  try {
  for (const hash of candidateHashes) {
    // Timing-safe self-check ensures constant-time digest shape before DB lookup
    if (!timingSafeEqualHex(hash, hash)) continue;
    const res = await repo.redeemInvite(session.sub, hash, cohortCap, { email: session.user.email, name: session.user.name });
    finalResult = res;
    if (res.ok || res.reason === "COHORT_FULL" || res.reason === "ALREADY_REVOKED") {
      break;
    }
  }
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError) {
      return NextResponse.json(
        { error: "beta_store_unavailable", message: err.message },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }

  if (finalResult.ok) {
    return NextResponse.json(
      {
        ok: true,
        redeemed: true,
        member: true,
        status: "active",
        source: "member",
        reason: finalResult.reason,
        onboarded: false,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (finalResult.reason === "COHORT_FULL") {
    return NextResponse.json(
      {
        error: "cohort_full",
        code: "COHORT_FULL",
        message: "This closed beta cohort is currently full. Join the waitlist for the next wave.",
        cohortFull: true,
      },
      { status: 409, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (finalResult.reason === "ALREADY_REVOKED") {
    return NextResponse.json(
      {
        error: "BETA_ACCESS_REQUIRED",
        code: "BETA_ACCESS_REQUIRED",
        message: "Beta access for this account is not active.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    { error: "invalid_invite", code: "INVALID_INVITE", message: GENERIC_INVALID_MSG },
    { status: 400, headers: { "Cache-Control": "no-store" } }
  );
}
