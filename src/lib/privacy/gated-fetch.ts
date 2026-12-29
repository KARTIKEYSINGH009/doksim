import type { MissingConsentItem } from "@/lib/privacy/consent";
import type { RedactionCategory } from "@/lib/privacy/redact";
import type { ConfirmedTransportPayload } from "@/lib/privacy/redaction-state";

export interface GatedErrorBody {
  error?: string;
  required?: MissingConsentItem[];
  categories?: RedactionCategory[];
  count?: number;
  message?: string;
}

export interface GatedRecoveryCallbacks {
  /** Opens ConsentModal (or VoiceConsentSheet) and resolves true if user granted missing consents. */
  requestConsentRecovery: (required: MissingConsentItem[]) => Promise<boolean>;
  /** Opens ReviewRedactSheet with optional flagged PII categories and resolves confirmed payload or null if cancelled. */
  requestRedactionRecovery: (options: {
    currentText: string;
    flaggedCategories?: RedactionCategory[];
    bannerMessage?: string;
  }) => Promise<ConfirmedTransportPayload | null>;
}

export interface GatedRequestResult {
  response: Response | null;
  cancelled: boolean;
  /** Latest confirmed text if user edited during recovery, so caller preserves draft. */
  finalText: string;
  retried: boolean;
  /** Calm Sam-style error message if recovery was exhausted or declined. */
  calmError?: string;
}

/**
 * Executes a protected API request (chat, read, sync, or voice) with deterministic
 * single-retry recovery for P0.4 server gate responses:
 *
 * - 403 CONSENT_REQUIRED -> opens consent modal, retries ONCE after grant.
 * - 400 REDACTION_NOT_CONFIRMED / REDACTION_VERSION_MISMATCH -> opens review-redact sheet, retries ONCE.
 * - 422 PII_DETECTED -> reopens review-redact sheet with categories ONLY (never echoes PII), retries ONCE.
 * - 429 / 503 -> passed straight through untouched (preserves P0.2 rate-limit & fail-closed 503 handling).
 *
 * Idempotency note:
 * - `/api/read` and `/api/chat` are safe to retry once because 400/403/422 reject BEFORE model inference.
 * - `/api/cases` and `/api/cases/import` reject BEFORE DB write and use `clientCaseId` upsert uniqueness.
 */
export async function executeWithGateRecovery(options: {
  initialText: string;
  send: (payloadOverride?: ConfirmedTransportPayload) => Promise<Response>;
  recovery: GatedRecoveryCallbacks;
  gatesEnabled: { consent: boolean; redaction: boolean };
}): Promise<GatedRequestResult> {
  let currentText = options.initialText;
  let currentPayload: ConfirmedTransportPayload | undefined;
  let retriesUsed = 0;
  const MAX_RETRIES = 1;

  while (true) {
    const res = await options.send(currentPayload);

    // 2xx, 401, 429, 503, 5xx -> return immediately (preserve P0.1/P0.2/P0.3 behavior)
    if (res.ok || res.status === 401 || res.status === 429 || res.status >= 500) {
      return {
        response: res,
        cancelled: false,
        finalText: currentText,
        retried: retriesUsed > 0,
      };
    }

    // Clone so caller can still read body if we do not recover
    let body: GatedErrorBody = {};
    try {
      body = (await res.clone().json()) as GatedErrorBody;
    } catch {
      return {
        response: res,
        cancelled: false,
        finalText: currentText,
        retried: retriesUsed > 0,
      };
    }

    // 1. 403 CONSENT_REQUIRED
    if (res.status === 403 && body.error === "CONSENT_REQUIRED" && options.gatesEnabled.consent) {
      if (retriesUsed >= MAX_RETRIES) {
        return {
          response: res,
          cancelled: false,
          finalText: currentText,
          retried: true,
          calmError:
            "Sam still needs your privacy permission before continuing. Your draft is safe here.",
        };
      }
      const granted = await options.recovery.requestConsentRecovery(body.required ?? []);
      if (!granted) {
        return {
          response: null,
          cancelled: true,
          finalText: currentText,
          retried: retriesUsed > 0,
          calmError: "No problem — nothing was sent and your draft is still right here.",
        };
      }
      retriesUsed += 1;
      continue;
    }

    // 2. 400 REDACTION_NOT_CONFIRMED / REDACTION_VERSION_MISMATCH
    if (
      res.status === 400 &&
      (body.error === "REDACTION_NOT_CONFIRMED" || body.error === "REDACTION_VERSION_MISMATCH") &&
      options.gatesEnabled.redaction
    ) {
      if (retriesUsed >= MAX_RETRIES) {
        return {
          response: res,
          cancelled: false,
          finalText: currentText,
          retried: true,
          calmError:
            "Redaction confirmation did not go through. Your draft is saved locally — please try once more.",
        };
      }
      const confirmed = await options.recovery.requestRedactionRecovery({
        currentText,
        bannerMessage:
          "Please review and confirm that personal details are redacted before sending.",
      });
      if (!confirmed) {
        return {
          response: null,
          cancelled: true,
          finalText: currentText,
          retried: retriesUsed > 0,
        };
      }
      currentText = confirmed.text;
      currentPayload = confirmed;
      retriesUsed += 1;
      continue;
    }

    // 3. 422 PII_DETECTED (categories ONLY — never echo raw PII)
    if (res.status === 422 && body.error === "PII_DETECTED" && options.gatesEnabled.redaction) {
      if (retriesUsed >= MAX_RETRIES) {
        return {
          response: res,
          cancelled: false,
          finalText: currentText,
          retried: true,
          calmError:
            "Personal details were still detected in the text. Your draft is preserved — redact those items or mark a false positive before retrying.",
        };
      }
      const categories = Array.isArray(body.categories) ? body.categories : [];
      const confirmed = await options.recovery.requestRedactionRecovery({
        currentText,
        flaggedCategories: categories,
        bannerMessage:
          categories.length > 0
            ? `Personal details detected (${categories.join(", ")}). Redact them or mark false positives to continue.`
            : "Personal details were detected. Please review and redact before sending.",
      });
      if (!confirmed) {
        return {
          response: null,
          cancelled: true,
          finalText: currentText,
          retried: retriesUsed > 0,
        };
      }
      currentText = confirmed.text;
      currentPayload = confirmed;
      retriesUsed += 1;
      continue;
    }

    return {
      response: res,
      cancelled: false,
      finalText: currentText,
      retried: retriesUsed > 0,
    };
  }
}
