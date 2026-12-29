import { NextRequest, NextResponse } from "next/server";
import { guardSyncRoute } from "@/lib/security/sync-guard";
import { optOutPayloadSchema } from "@/lib/sync/validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const guard = await guardSyncRoute(req, { requireMutationChecks: true });
  if (!guard.ok) return guard.errorResponse;

  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const parsed = optOutPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "validation_error", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  await guard.repo.upsertUserOnLogin(guard.session.user);
  const user = await guard.repo.setSyncOptOut(
    guard.session.sub,
    parsed.data.deleteSyncedData
  );

  return NextResponse.json(
    {
      syncOptIn: user.syncOptIn,
      syncOptedOutAt: user.syncOptedOutAt,
      deletedSyncedData: parsed.data.deleteSyncedData,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
