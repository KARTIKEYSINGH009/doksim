import { NextRequest, NextResponse } from "next/server";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { enforceBetaGate, isBetaGateEnabled } from "@/lib/beta/gate";
import { BetaStoreUnavailableError, getDefaultBetaRepository } from "@/lib/beta/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/beta/onboarding
 * Marks the signed-in beta member as onboarded in Neon `beta_members`.
 */
export async function POST(req: NextRequest) {
  if (!isBetaGateEnabled()) {
    return NextResponse.json({ ok: true, onboarded: true }, { status: 200 });
  }

  const guard = await guardAccountRoute(req, { requireMutationChecks: true, requireJson: false });
  if (!guard.ok) return guard.errorResponse;
  const session = guard.session;

  let gate;
  try {
    gate = await enforceBetaGate({
    userSub: session.sub,
    email: session.user.email,
    name: session.user.name,
      emailVerified: true,
    });
    if (!gate.allowed) return gate.errorResponse;
    var onboardedAt =
      gate.source === "admin"
        ? new Date().toISOString()
        : await getDefaultBetaRepository().markOnboarded(session.sub);
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError) {
      return NextResponse.json(
        { error: "beta_store_unavailable", message: err.message },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }

  return NextResponse.json(
    { ok: true, onboarded: true, onboardedAt },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
