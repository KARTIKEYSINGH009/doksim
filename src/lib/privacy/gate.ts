import { NextResponse } from "next/server";
import {
  CURRENT_CONSENT_VERSIONS,
  evaluateRequiredConsents,
  type ConsentType,
} from "@/lib/privacy/consent";
import {
  getPrivacyRepository,
  type PrivacyRepository,
} from "@/lib/privacy/consent-repository";
import { REDACTION_VERSION } from "@/lib/privacy/redact";
import type { RedactionOverrideDigest } from "@/lib/privacy/redaction-state";
import { scanIncomingTextForPii } from "@/lib/privacy/pii-check";
import { safeServerLog } from "@/lib/privacy/log-scrub";
import { recordMetricEvent } from "@/lib/observability/metrics";

export interface PrivacyGateFlags {
  consentGateEnabled: boolean;
  redactionGateEnabled: boolean;
}

export function getPrivacyGateFlags(): PrivacyGateFlags {
  const consentRaw = process.env.CONSENT_GATE_ENABLED;
  const redactionRaw = process.env.REDACTION_GATE_ENABLED;
  return {
    // Explicit opt-in rollout: current client has no consent modal or
    // redaction-confirmation payload yet, so default-on would lock users out.
    consentGateEnabled: consentRaw === "true" || consentRaw === "1",
    redactionGateEnabled: redactionRaw === "true" || redactionRaw === "1",
  };
}

export type GateResult =
  | { ok: true; errorResponse: null }
  | { ok: false; errorResponse: NextResponse };

/**
 * Enforces granular, versioned consent before allowing chat, read, voice, or sync.
 * Returns HTTP 403 `CONSENT_REQUIRED` with exact missing/outdated consent types.
 */
export async function enforceConsentGate(
  userSub: string,
  requiredTypes: readonly ConsentType[],
  options?: {
    repo?: PrivacyRepository | null;
    flags?: PrivacyGateFlags;
    versions?: Record<ConsentType, string>;
  }
): Promise<GateResult> {
  const flags = options?.flags ?? getPrivacyGateFlags();
  if (!flags.consentGateEnabled) {
    return { ok: true, errorResponse: null };
  }

  const repo = options?.repo !== undefined ? options.repo : getPrivacyRepository();
  if (!repo) {
    // When DB is intentionally disabled (e.g., SYNC_ENABLED=false local dev without DB),
    // fail closed in production, allow local dev only if explicitly configured.
    if (process.env.APP_ENV === "production") {
      return {
        ok: false,
        errorResponse: NextResponse.json(
          {
            error: "CONSENT_STORE_UNAVAILABLE",
            message: "Unable to verify privacy consent right now. Please try again shortly.",
          },
          { status: 503, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    return { ok: true, errorResponse: null };
  }

  const stored = await repo.listConsents(userSub);
  const check = evaluateRequiredConsents(
    stored,
    requiredTypes,
    options?.versions ?? CURRENT_CONSENT_VERSIONS
  );

  if (!check.allowed) {
    void recordMetricEvent("consent_required");
    return {
      ok: false,
      errorResponse: NextResponse.json(
        {
          error: "CONSENT_REQUIRED",
          required: check.missing,
          message:
            "Please review and grant the required privacy permission before continuing.",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  return { ok: true, errorResponse: null };
}

export interface RedactionGatePayload {
  text: string;
  redaction_confirmed?: unknown;
  redaction_version?: unknown;
  redaction_overrides?: unknown;
}

/**
 * Hard server-side redaction & PII sanity gate for chat, read, and sync routes.
 * 1. Rejects payloads missing `redaction_confirmed: true` or valid `redaction_version` (400).
 * 2. Re-scans text for high-confidence PII; returns 422 `PII_DETECTED` with categories ONLY.
 * 3. Never echoes raw PII and never logs conversation text.
 */
export async function enforceRedactionGate(
  payload: RedactionGatePayload,
  options?: {
    userSub?: string;
    routeName?: string;
    repo?: PrivacyRepository | null;
    flags?: PrivacyGateFlags;
  }
): Promise<GateResult> {
  const flags = options?.flags ?? getPrivacyGateFlags();
  if (!flags.redactionGateEnabled) {
    return { ok: true, errorResponse: null };
  }

  const routeName = options?.routeName ?? "unknown";

  if (payload.redaction_confirmed !== true) {
    safeServerLog("warn", "redaction_unconfirmed_rejected", { route: routeName });
    if (options?.userSub && options?.repo) {
      await options.repo
        .recordAuditEvent(options.userSub, "redaction_unconfirmed", { route: routeName })
        .catch(() => {});
    }
    return {
      ok: false,
      errorResponse: NextResponse.json(
        {
          error: "REDACTION_NOT_CONFIRMED",
          requiredVersion: REDACTION_VERSION,
          message:
            "Please review and confirm that personal details are redacted before sending.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  if (
    typeof payload.redaction_version !== "string" ||
    payload.redaction_version !== REDACTION_VERSION
  ) {
    return {
      ok: false,
      errorResponse: NextResponse.json(
        {
          error: "REDACTION_VERSION_MISMATCH",
          requiredVersion: REDACTION_VERSION,
          message: "Please re-run redaction review with the latest version before sending.",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  const overrides = Array.isArray(payload.redaction_overrides)
    ? (payload.redaction_overrides as RedactionOverrideDigest[])
    : undefined;

  const scan = scanIncomingTextForPii(payload.text, overrides);
  if (scan.hasPii) {
    void recordMetricEvent("pii_rejected");
    // Log counts & categories ONLY — never raw PII or text
    safeServerLog("warn", "pii_detected_rejected", {
      route: routeName,
      categories: scan.categories,
      count: scan.count,
    });
    if (options?.userSub && options?.repo) {
      await options.repo
        .recordAuditEvent(options.userSub, "pii_rejected", {
          route: routeName,
          categories: scan.categories,
          count: scan.count,
        })
        .catch(() => {});
    }
    return {
      ok: false,
      errorResponse: NextResponse.json(
        {
          error: "PII_DETECTED",
          categories: scan.categories,
          count: scan.count,
          message:
            "Personal details were detected in your text. Please review and redact them before sending.",
        },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  return { ok: true, errorResponse: null };
}
