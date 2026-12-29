import {
  REDACTION_VERSION,
  normalizeOverrideValue,
  redactConversationText,
  type RedactionCategory,
  type RedactionSpan,
} from "@/lib/privacy/redact";

/**
 * Headless client-side review-redact state machine:
 *   idle -> extracted -> auto_redacted -> user_reviewed -> confirmed
 *
 * Only `confirmed` state can produce a transport payload (`redaction_confirmed: true`).
 * Any text edit or token override resets `confirmed` back to `user_reviewed`.
 */
export type RedactionStage =
  | "idle"
  | "extracted"
  | "auto_redacted"
  | "user_reviewed"
  | "confirmed";

export interface RedactionOverrideDigest {
  category: RedactionCategory;
  /** Lowercase hex SHA-256 of normalizeOverrideValue(category, original). */
  sha256: string;
}

export interface RedactionReviewState {
  stage: RedactionStage;
  version: string;
  extractedText: string;
  draftText: string;
  spans: RedactionSpan[];
  tokenMap: Record<string, string>;
  /** Local-only list of tokens the user explicitly chose to un-redact (false positives). */
  overriddenSpanIds: string[];
  confirmedAt: string | null;
}

export interface ConfirmedTransportPayload {
  text: string;
  redaction_confirmed: true;
  redaction_version: string;
  redaction_overrides: RedactionOverrideDigest[];
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function createInitialRedactionState(): RedactionReviewState {
  return {
    stage: "idle",
    version: REDACTION_VERSION,
    extractedText: "",
    draftText: "",
    spans: [],
    tokenMap: {},
    overriddenSpanIds: [],
    confirmedAt: null,
  };
}

/**
 * Step 1: Load on-device extracted text (from paste or browser OCR/PDF/DOCX).
 */
export function loadExtractedText(extractedText: string): RedactionReviewState {
  return {
    stage: "extracted",
    version: REDACTION_VERSION,
    extractedText,
    draftText: extractedText,
    spans: [],
    tokenMap: {},
    overriddenSpanIds: [],
    confirmedAt: null,
  };
}

/**
 * Step 2: Run deterministic on-device redaction pass.
 */
export function runAutoRedaction(
  state: RedactionReviewState,
  existingTokenMap?: Record<string, string>
): RedactionReviewState {
  const result = redactConversationText(state.extractedText, {
    existingTokenMap: existingTokenMap ?? state.tokenMap,
  });

  return {
    stage: "auto_redacted",
    version: result.version,
    extractedText: state.extractedText,
    draftText: result.redactedText,
    spans: result.spans,
    tokenMap: result.tokenMap,
    overriddenSpanIds: [],
    confirmedAt: null,
  };
}

/**
 * Step 3a: User edits the redacted draft manually -> resets confirmation.
 */
export function updateDraftText(
  state: RedactionReviewState,
  newDraftText: string
): RedactionReviewState {
  return {
    ...state,
    stage: "user_reviewed",
    draftText: newDraftText,
    confirmedAt: null,
  };
}

/**
 * Step 3b: False-positive handling — user explicitly toggles un-redact on a span.
 * Rebuilds draftText cleanly from extractedText + active spans and resets confirmation.
 */
export function toggleSpanOverride(
  state: RedactionReviewState,
  spanId: string
): RedactionReviewState {
  const exists = state.spans.some((s) => s.id === spanId);
  if (!exists) return state;

  const isCurrentlyOverridden = state.overriddenSpanIds.includes(spanId);
  const nextOverridden = isCurrentlyOverridden
    ? state.overriddenSpanIds.filter((id) => id !== spanId)
    : [...state.overriddenSpanIds, spanId];

  const overriddenSet = new Set(nextOverridden);
  let rebuilt = "";
  let cursor = 0;
  const nextSpans = state.spans.map((span) => {
    const overridden = overriddenSet.has(span.id);
    rebuilt += state.extractedText.slice(cursor, span.start);
    rebuilt += overridden ? span.original : span.token;
    cursor = span.end;
    return { ...span, overridden };
  });
  rebuilt += state.extractedText.slice(cursor);

  return {
    ...state,
    stage: "user_reviewed",
    draftText: rebuilt,
    spans: nextSpans,
    overriddenSpanIds: nextOverridden,
    confirmedAt: null,
  };
}

/**
 * Step 4: User explicitly confirms the reviewed redacted text is safe to send.
 */
export function confirmRedaction(state: RedactionReviewState): RedactionReviewState {
  if (state.stage !== "auto_redacted" && state.stage !== "user_reviewed" && state.stage !== "confirmed") {
    throw new Error("Cannot confirm redaction before auto-redaction has run.");
  }
  return {
    ...state,
    stage: "confirmed",
    confirmedAt: new Date().toISOString(),
  };
}

/**
 * Hard client gate: refuses to emit a transport payload unless `stage === "confirmed"`.
 * Encodes user false-positive overrides as SHA-256 digests so raw PII values are never
 * listed in override metadata.
 */
export async function buildConfirmedTransportPayload(
  state: RedactionReviewState
): Promise<ConfirmedTransportPayload> {
  if (state.stage !== "confirmed" || !state.confirmedAt) {
    throw new Error("REDACTION_NOT_CONFIRMED: User must review and confirm redacted text before sending.");
  }

  const overriddenSet = new Set(state.overriddenSpanIds);
  const overrides: RedactionOverrideDigest[] = [];

  for (const span of state.spans) {
    if (!overriddenSet.has(span.id)) continue;
    const normalized = normalizeOverrideValue(span.category, span.original);
    const sha256 = await sha256Hex(normalized);
    overrides.push({ category: span.category, sha256 });
  }

  return {
    text: state.draftText,
    redaction_confirmed: true,
    redaction_version: state.version,
    redaction_overrides: overrides,
  };
}
