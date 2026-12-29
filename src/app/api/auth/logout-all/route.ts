import { NextRequest, NextResponse } from "next/server";
import { guardSyncRoute } from "@/lib/security/sync-guard";
import { revokeUserSessions } from "@/lib/auth/revocation";
import { clearSessionCookie } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Increments durable `users.session_version` in Neon AND syncs `doksim:revoked_ver:{subHash}`
 * in Upstash Redis (P0.2), immediately logging out all devices for this user.
 */
export async function POST(req: NextRequest) {
  const guard = await guardSyncRoute(req, {
    requireMutationChecks: true,
    requireJson: false,
  });
  if (!guard.ok) return guard.errorResponse;

  const nextVersion = await guard.repo.incrementSessionVersion(guard.session.sub);
  await revokeUserSessions(guard.session.sub, nextVersion);

  const response = new NextResponse(null, {
    status: 204,
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
  clearSessionCookie(response, getEnv());
  return response;
}
