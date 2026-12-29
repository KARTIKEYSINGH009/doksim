import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { isValidConsentType, type ConsentType } from "@/lib/privacy/consent";
import { getPrivacyRepository } from "@/lib/privacy/consent-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const withdrawSchema = z.object({
  consentType: z.string().refine(isValidConsentType, "Invalid consentType"),
  source: z.string().min(1).max(64).default("privacy_settings"),
});

/**
 * POST /api/privacy/consents/withdraw
 * Withdraws a single consent type immediately:
 * - ai_processing -> chat/read/voice blocked with 403 CONSENT_REQUIRED
 * - voice_live -> voice blocked with 403 CONSENT_REQUIRED
 * - cloud_sync -> sync_opt_in=false + returns offerHardDelete=true
 * - account_terms -> returns requiresAccountDeletion=true (client triggers DELETE /api/account/data?scope=account)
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

  const parsed = withdrawSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", issues: parsed.error.issues.map((i) => i.message) },
      { status: 400 }
    );
  }

  const consentType = parsed.data.consentType as ConsentType;
  const result = await privacyRepo.withdrawConsent(guard.session.sub, {
    consentType,
    source: parsed.data.source,
    userProfile: { email: guard.session.user.email, name: guard.session.user.name, picture: guard.session.user.picture ?? null },
  });

  return NextResponse.json(
    {
      consent: result.record,
      offerHardDelete: result.offerHardDelete,
      requiresAccountDeletion: result.requiresAccountDeletion,
      ...(result.offerHardDelete
        ? { deleteEndpoint: "/api/account/data?scope=sync" }
        : {}),
      ...(result.requiresAccountDeletion
        ? { deleteEndpoint: "/api/account/data?scope=account" }
        : {}),
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
