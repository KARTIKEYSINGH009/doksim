import { NextRequest, NextResponse } from "next/server";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { getPrivacyRepository } from "@/lib/privacy/consent-repository";
import { CURRENT_CONSENT_VERSIONS } from "@/lib/privacy/consent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DPDP / GDPR Data Portability endpoint (P0.4 extended):
 * Returns a downloadable JSON archive of ONLY the authenticated user's:
 * - profile (from P0.3 exportUserData)
 * - synced redacted cases (from P0.3 exportUserData)
 * - consent_records (P0.4)
 * - privacy_requests metadata (P0.4)
 */
export async function GET(req: NextRequest) {
  const guard = await guardAccountRoute(req, { requireMutationChecks: false });
  if (!guard.ok) return guard.errorResponse;

  const baseExport = guard.repo
    ? await guard.repo.exportUserData(guard.session.sub)
    : {
        exportedAt: new Date().toISOString(),
        user: {
          googleSub: guard.session.sub,
          email: guard.session.user.email,
          name: guard.session.user.name,
          syncOptIn: false,
          syncConsentVersion: null,
          syncConsentedAt: null,
          createdAt: null,
        },
        cases: [],
      };
  const privacyRepo = getPrivacyRepository();

  const consents = privacyRepo
    ? await privacyRepo.listConsents(guard.session.sub)
    : [];
  const privacyRequests = privacyRepo
    ? await privacyRepo.listPrivacyRequests(guard.session.sub)
    : [];

  if (privacyRepo) {
    await privacyRepo
      .recordAuditEvent(guard.session.sub, "account_exported", {
        count: baseExport.cases.length,
      })
      .catch(() => {});
  }

  const fullExport = {
    schemaVersion: "doksim-export-v2",
    ...baseExport,
    consents,
    currentConsentVersions: CURRENT_CONSENT_VERSIONS,
    privacyRequests,
  };

  const dateStamp = new Date().toISOString().slice(0, 10);

  return new NextResponse(JSON.stringify(fullExport, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="doksim-export-${dateStamp}.json"`,
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
