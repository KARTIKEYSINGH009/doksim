import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import {
  CURRENT_CONSENT_VERSIONS,
  isValidConsentType,
  type ConsentType,
} from "@/lib/privacy/consent";
import { getPrivacyRepository } from "@/lib/privacy/consent-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const grantConsentSchema = z.object({
  consentType: z.string().refine(isValidConsentType, "Invalid consentType"),
  version: z.string().min(1).max(32).optional(),
  source: z.string().min(1).max(64).default("privacy_settings"),
});

/**
 * GET /api/privacy/consents
 * Returns the authenticated user's current consent records + latest required versions.
 */
export async function GET(req: NextRequest) {
  const guard = await guardAccountRoute(req, { requireMutationChecks: false });
  if (!guard.ok) return guard.errorResponse;

  const privacyRepo = getPrivacyRepository();
  if (!privacyRepo) {
    return NextResponse.json(
      { error: "privacy_store_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const consents = await privacyRepo.listConsents(guard.session.sub);
  return NextResponse.json(
    {
      consents,
      currentVersions: CURRENT_CONSENT_VERSIONS,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * POST /api/privacy/consents
 * Grants ONE granular consent type at a time (no bundled consent).
 */
export async function POST(req: NextRequest) {
  const guard = await guardAccountRoute(req, { requireMutationChecks: true });
  if (!guard.ok) return guard.errorResponse;

  const privacyRepo = getPrivacyRepository();
  if (!privacyRepo) {
    return NextResponse.json(
      { error: "privacy_store_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = grantConsentSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", issues: parsed.error.issues.map((i) => i.message) },
      { status: 400 }
    );
  }

  const consentType = parsed.data.consentType as ConsentType;
  const expectedVersion = CURRENT_CONSENT_VERSIONS[consentType];
  if (parsed.data.version && parsed.data.version !== expectedVersion) {
    return NextResponse.json(
      {
        error: "CONSENT_VERSION_MISMATCH",
        requiredVersion: expectedVersion,
      },
      { status: 409 }
    );
  }

  const consent = await privacyRepo.grantConsent(guard.session.sub, {
    consentType,
    version: expectedVersion,
    source: parsed.data.source,
    userProfile: {
      email: guard.session.user.email,
      name: guard.session.user.name,
      picture: guard.session.user.picture ?? null,
    },
  });

  return NextResponse.json(
    { consent },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
