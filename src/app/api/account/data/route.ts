import { NextRequest, NextResponse } from "next/server";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { getPrivacyRepository } from "@/lib/privacy/consent-repository";
import { revokeUserSessions } from "@/lib/auth/revocation";
import { getSessionCookieName } from "@/lib/auth/session";
import { getEnv } from "@/lib/env";
import { cleanupUserRedisKeys } from "@/lib/privacy/redis-cleanup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DELETE /api/account/data?scope=sync|account
 * DPDP / GDPR Right to Erasure:
 * - scope=sync (default): hard-deletes all synced cases, turns sync_opt_in off,
 *   marks cloud_sync consent withdrawn.
 * - scope=account: hard-deletes all synced cases + consent_records + privacy_requests
 *   + user row, writes anonymized audit tombstone, revokes all active sessions via
 *   P0.2 `revoked_ver`, and cleans up user-scoped Redis keys.
 */
export async function DELETE(req: NextRequest) {
  const guard = await guardAccountRoute(req, {
    requireMutationChecks: true,
    requireJson: false,
  });
  if (!guard.ok) return guard.errorResponse;

  const scopeParam = req.nextUrl.searchParams.get("scope");
  const scope: "sync" | "account" = scopeParam === "account" ? "account" : "sync";

  const privacyRepo = getPrivacyRepository();
  let deletedCasesCount = 0;
  let deletedConsentsCount = 0;
  let deletedRequestsCount = 0;
  let accountDeleted = false;

  if (privacyRepo) {
    const res = await privacyRepo.hardDeleteAccountOrSync(guard.session.sub, scope);
    deletedCasesCount = res.deletedCasesCount;
    deletedConsentsCount = res.deletedConsentsCount;
    deletedRequestsCount = res.deletedRequestsCount;
    accountDeleted = res.accountDeleted;
  } else if (guard.repo) {
    const fallback = await guard.repo.hardDeleteUserData(guard.session.sub);
    deletedCasesCount = fallback.deletedCasesCount;
  } else {
    return NextResponse.json(
      { error: "privacy_store_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  let sessionRevoked = false;
  let redisKeysCleaned = 0;

  if (scope === "account") {
    await revokeUserSessions(guard.session.sub, guard.session.ver + 1);
    sessionRevoked = true;
    redisKeysCleaned = await cleanupUserRedisKeys(guard.session.sub);
  }

  const response = NextResponse.json(
    {
      deleted: true,
      scope,
      deletedCasesCount,
      deletedConsentsCount,
      deletedRequestsCount,
      accountDeleted,
      sessionRevoked,
      redisKeysCleaned,
      syncOptIn: false,
    },
    { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } }
  );

  // Clear session cookie on full account deletion
  if (scope === "account") {
    response.cookies.set(getSessionCookieName(getEnv()), "", {
      httpOnly: true,
      secure: getEnv().APP_ORIGIN.startsWith("https://"),
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
  }

  return response;
}
