import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { getPrivacyRepository } from "@/lib/privacy/consent-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const updateProfileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Display name cannot be empty")
    .max(100, "Display name must be 100 characters or fewer"),
});

/**
 * PATCH /api/account/profile
 * DPDP/GDPR Right to Correction: allows user to correct their stored display name.
 * (Case title corrections continue to use P0.3 PATCH /api/cases/[id].)
 */
export async function PATCH(req: NextRequest) {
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

  const parsed = updateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", issues: parsed.error.issues.map((i) => i.message) },
      { status: 400 }
    );
  }

  const updated = await privacyRepo.updateProfileName(
    guard.session.sub,
    parsed.data.name,
    { email: guard.session.user.email, name: guard.session.user.name, picture: guard.session.user.picture ?? null }
  );

  return NextResponse.json(
    { updated: true, name: updated.name },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
