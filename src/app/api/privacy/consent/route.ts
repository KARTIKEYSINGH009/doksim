import { NextRequest, NextResponse } from "next/server";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { CURRENT_CONSENT_VERSIONS } from "@/lib/privacy/consent";
import { getPrivacyRepository } from "@/lib/privacy/consent-repository";
import { getPrivacyGateFlags } from "@/lib/privacy/gate";
import { tryGetEnv } from "@/lib/env";
import { POST as grantConsentPost } from "@/app/api/privacy/consents/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/privacy/consent
 * Returns the authenticated user's consent records, current required versions,
 * and active server feature flags (`consentGateEnabled`, `redactionGateEnabled`)
 * so the client stays 100% inert when gates are OFF and avoids modal flash.
 */
export async function GET(req: NextRequest) {
  const flags = getPrivacyGateFlags();
  if (!tryGetEnv()) {
    return NextResponse.json(
      { error: "privacy_store_unavailable", consents: [], currentVersions: CURRENT_CONSENT_VERSIONS, flags },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  const guard = await guardAccountRoute(req, { requireMutationChecks: false });
  if (!guard.ok) return guard.errorResponse;

  const privacyRepo = getPrivacyRepository();
  if (!privacyRepo) {
    // When DB is intentionally disabled in local dev, return empty consents + flags
    return NextResponse.json(
      {
        consents: [],
        currentVersions: CURRENT_CONSENT_VERSIONS,
        flags,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const consents = await privacyRepo.listConsents(guard.session.sub);
  return NextResponse.json(
    {
      consents,
      currentVersions: CURRENT_CONSENT_VERSIONS,
      flags,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * POST /api/privacy/consent
 * Delegates directly to P0.4's POST /api/privacy/consents handler so both
 * singular and plural paths stay 100% consistent.
 */
export async function POST(req: NextRequest) {
  return grantConsentPost(req);
}
