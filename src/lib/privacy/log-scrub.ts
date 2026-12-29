/**
 * Logging & telemetry hygiene for Doksim.
 * - Scrubs PII, auth tokens, cookies, and provider API keys from strings/errors.
 * - Strips banned conversation/prompt keys from structured log objects.
 * - Enforces safe, count/category-only metadata for `audit_logs`.
 */

const BANNED_LOG_KEYS = new Set([
  "prompt",
  "prompts",
  "message",
  "messages",
  "content",
  "conversation",
  "conversationtext",
  "redactedtext",
  "redacted_text",
  "rawtext",
  "raw_text",
  "transcript",
  "dossier",
  "authorization",
  "cookie",
  "set-cookie",
  "token",
  "id_token",
  "access_token",
  "refresh_token",
  "password",
  "secret",
  "apikey",
  "api_key",
]);

const SCRUB_PATTERNS: ReadonlyArray<{ regex: RegExp; replacement: string }> = [
  // Bearer / JWT tokens
  { regex: /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, replacement: "Bearer [REDACTED_TOKEN]" },
  { regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: "[REDACTED_JWT]" },
  // Provider API keys (Groq, Gemini, OpenAI-like, Upstash)
  { regex: /\bgsk_[A-Za-z0-9]{16,}\b/g, replacement: "[REDACTED_API_KEY]" },
  { regex: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: "[REDACTED_API_KEY]" },
  { regex: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: "[REDACTED_API_KEY]" },
  // Emails
  { regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replacement: "[REDACTED_EMAIL]" },
  // Indian PAN
  { regex: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, replacement: "[REDACTED_PAN]" },
  // Aadhaar-like 12 digits
  { regex: /(?<![0-9+])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?![0-9])/g, replacement: "[REDACTED_AADHAAR]" },
  // Phone numbers (Indian + international)
  {
    regex: /(?<![0-9A-Za-z])(?:\+91[\s-]?[6-9]\d{4}[\s-]?\d{5}|\+\d{1,3}[\s-]?\d{3,4}[\s-]?\d{3,4}[\s-]?\d{2,4}|\b[6-9]\d{9}\b)(?![0-9])/g,
    replacement: "[REDACTED_PHONE]",
  },
  // UPI IDs
  { regex: /\b[A-Za-z0-9._-]{2,64}@(?:upi|ybl|ibl|axl|okaxis|okhdfcbank|okicici|oksbi|paytm)\b/gi, replacement: "[REDACTED_UPI]" },
];

export function scrubLogText(input: string): string {
  let out = input;
  for (const { regex, replacement } of SCRUB_PATTERNS) {
    out = out.replace(regex, replacement);
  }
  return out;
}

export function scrubLogObject<T>(value: T, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]";
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    return scrubLogText(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubLogText(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => scrubLogObject(item, depth + 1));
  }
  if (typeof value === "object") {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = k.toLowerCase().replace(/[^a-z0-9_-]/g, "");
      if (BANNED_LOG_KEYS.has(normalizedKey)) {
        clean[k] = "[STRIPPED]";
        continue;
      }
      clean[k] = scrubLogObject(v, depth + 1);
    }
    return clean;
  }
  return "[UNSERIALIZABLE]";
}

export type PrivacyAuditAction =
  | "consent_granted"
  | "consent_withdrawn"
  | "pii_rejected"
  | "redaction_unconfirmed"
  | "account_exported"
  | "account_deleted"
  | "sync_data_deleted"
  | "profile_corrected"
  | "privacy_request_created";

const ALLOWED_AUDIT_METADATA_KEYS = new Set([
  "consentType",
  "version",
  "source",
  "categories",
  "count",
  "route",
  "deletedCasesCount",
  "deletedConsentsCount",
  "scope",
  "requestType",
  "referenceCode",
  "field",
]);

/**
 * Produces guaranteed-safe audit_logs metadata (counts, categories, versions only).
 * Drops any unknown key so conversation text or raw PII can never enter audit_logs.
 */
export function createSafeAuditMetadata(
  input: Record<string, unknown>
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (!ALLOWED_AUDIT_METADATA_KEYS.has(k)) continue;
    safe[k] = scrubLogObject(v);
  }
  return safe;
}

/**
 * Drop-in safe server logger replacing raw console.error/warn on API routes.
 */
export function safeServerLog(
  level: "info" | "warn" | "error",
  event: string,
  meta?: Record<string, unknown>
): void {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event: scrubLogText(event),
    ...(meta ? { meta: scrubLogObject(meta) } : {}),
  };
  const line = JSON.stringify(payload);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
}
