import crypto from "node:crypto";
import {
  detectPiiSpans,
  normalizeOverrideValue,
  type RedactionCategory,
} from "@/lib/privacy/redact";
import type { RedactionOverrideDigest } from "@/lib/privacy/redaction-state";

/**
 * High-confidence PII categories enforced on the server.
 * Heuristic NAME_HANDLE and benign URLs are reviewed on-device and do NOT trigger
 * hard 422 server rejections so normal conversation links/names don't break UX.
 */
export const SERVER_ENFORCED_PII_CATEGORIES: ReadonlySet<RedactionCategory> = new Set<RedactionCategory>([
  "EMAIL",
  "PHONE",
  "UPI",
  "CARD",
  "AADHAAR",
  "PAN",
  "OTP",
  "IP",
]);

export interface ServerPiiScanResult {
  hasPii: boolean;
  /** Unique detected categories ONLY — raw PII values are NEVER returned or logged. */
  categories: RedactionCategory[];
  /** Total un-allowlisted high-confidence PII matches. */
  count: number;
}

function sha256HexServer(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Server-side PII sanity check.
 * Re-scans incoming text so a buggy or malicious client cannot send or store raw PII.
 *
 * False-positive allowlist:
 * - Client may pass `redaction_overrides: [{ category, sha256 }]` for tokens the user
 *   explicitly un-redacted during review.
 * - Server hashes each detected span and suppresses ONLY exact `(category, sha256)` matches.
 * - Raw PII is NEVER echoed back in the response and NEVER written to logs.
 */
export function scanIncomingTextForPii(
  text: string,
  overrides?: readonly RedactionOverrideDigest[]
): ServerPiiScanResult {
  if (!text || text.trim().length === 0) {
    return { hasPii: false, categories: [], count: 0 };
  }

  const allowSet = new Set<string>();
  if (overrides && overrides.length > 0) {
    // Cap allowlist size to prevent abuse
    const capped = overrides.slice(0, 50);
    for (const ov of capped) {
      if (
        ov &&
        typeof ov.category === "string" &&
        typeof ov.sha256 === "string" &&
        /^[a-f0-9]{64}$/i.test(ov.sha256)
      ) {
        allowSet.add(`${ov.category}:${ov.sha256.toLowerCase()}`);
      }
    }
  }

  const spans = detectPiiSpans(text, { includeHeuristics: false });
  const detectedCategories = new Set<RedactionCategory>();
  let count = 0;

  for (const span of spans) {
    if (!SERVER_ENFORCED_PII_CATEGORIES.has(span.category)) continue;

    if (allowSet.size > 0) {
      const hash = sha256HexServer(normalizeOverrideValue(span.category, span.text));
      if (allowSet.has(`${span.category}:${hash}`)) {
        continue;
      }
    }

    detectedCategories.add(span.category);
    count += 1;
  }

  return {
    hasPii: count > 0,
    categories: Array.from(detectedCategories).sort(),
    count,
  };
}
