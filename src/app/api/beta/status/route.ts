import { NextRequest, NextResponse } from "next/server";
import { requireSession, UnauthorizedError } from "@/lib/auth/session";
import {
  enforceBetaGate,
  getNextUtcResetInfo,
  isBetaGateEnabled,
} from "@/lib/beta/gate";
import { getBetaCohortCap } from "@/lib/beta/invite";
import { BetaStoreUnavailableError, getDefaultBetaRepository } from "@/lib/beta/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/beta/status
 * Returns canonical status contract backed by real NeonBetaRepository data:
 *   { gateEnabled, member, source, onboarded, cohortFull }
 * plus backwards-compatible fields (betaGateEnabled, hasAccess, onboardedAt, cohortCap, reset).
 */
export async function GET(_req: NextRequest) {
  const gateEnabled = isBetaGateEnabled();
  const cohortCap = getBetaCohortCap();
  const reset = getNextUtcResetInfo();

  if (!gateEnabled) {
    return NextResponse.json(
      {
        gateEnabled: false,
        member: true,
        source: "gate_off",
        onboarded: true,
        cohortFull: false,
        betaGateEnabled: false,
        hasAccess: true,
        onboardedAt: null,
        cohortCap,
        reset,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  let session;
  try {
    session = await requireSession();
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      let cohortFull = false;
      try {
        const cohort = await getDefaultBetaRepository().getCohortStatus(cohortCap);
        cohortFull = cohort.cohortFull;
      } catch {
        cohortFull = false;
      }
      return NextResponse.json(
        {
          gateEnabled: true,
          member: false,
          source: "guest",
          onboarded: false,
          cohortFull,
          betaGateEnabled: true,
          hasAccess: false,
          onboardedAt: null,
          cohortCap,
          reset,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }

  let decision;
  try {
    decision = await enforceBetaGate({
    userSub: session.sub,
    email: session.user.email,
    name: session.user.name,
      emailVerified: true,
    });
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError) {
      return NextResponse.json(
        { error: "beta_store_unavailable", message: err.message },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }

  const onboarded = decision.allowed && Boolean(decision.onboardedAt);

  return NextResponse.json(
    {
      gateEnabled: true,
      member: decision.allowed,
      source: decision.source,
      onboarded,
      cohortFull: decision.cohortFull,
      betaGateEnabled: true,
      hasAccess: decision.allowed,
      onboardedAt: decision.onboardedAt,
      cohortCap,
      reset,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
