import { NextRequest, NextResponse } from "next/server";
import { guardSyncRoute } from "@/lib/security/sync-guard";
import { optInPayloadSchema } from "@/lib/sync/validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const guard = await guardSyncRoute(req, { requireMutationChecks: true, requireBetaGate: true });
  if (!guard.ok) return guard.errorResponse;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = optInPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "validation_error", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  // Ensure user row exists before flipping opt-in
  await guard.repo.upsertUserOnLogin(guard.session.user);
  const user = await guard.repo.setSyncOptIn(
    guard.session.sub,
    parsed.data.consentVersion
  );

  return NextResponse.json(
    {
      syncOptIn: user.syncOptIn,
      syncConsentVersion: user.syncConsentVersion,
      syncConsentedAt: user.syncConsentedAt,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
