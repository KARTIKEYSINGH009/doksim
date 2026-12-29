import {
  REDACTION_VERSION,
  detectPiiSpans,
  type RedactionCategory,
} from "@/lib/privacy/redact";
import type { RedactionOverrideDigest } from "@/lib/privacy/redaction-state";

export interface RedactionTransportFields {
  redaction_confirmed: true;
  redaction_version: string;
  redaction_overrides: RedactionOverrideDigest[];
}

export type SendSource = "chat_message" | "pasted_conversation" | "extracted_file" | "sync_case";

/**
 * Threshold for treating a chat box submission as a pasted conversation
 * rather than a short conversational reply to Sam.
 */
export const SHORT_CHAT_MAX_CHARS = 280;
export const SHORT_CHAT_MAX_LINES = 3;

const INLINE_ACK_STORAGE_KEY = "doksim:redaction_inline_ack_v1";

export function hasInlineChatAck(sessionKey = "default"): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(`${INLINE_ACK_STORAGE_KEY}:${sessionKey}`) === "1";
  } catch {
    return false;
  }
}

export function setInlineChatAck(sessionKey = "default"): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(`${INLINE_ACK_STORAGE_KEY}:${sessionKey}`, "1");
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

export interface SendClassification {
  requiresReviewSheet: boolean;
  reason: "extracted_or_pasted" | "pii_detected" | "first_inline_ack_needed" | "short_clean_chat";
  detectedCategories: RedactionCategory[];
}

/**
 * Decides whether outgoing text must open the full ReviewRedactSheet or can
 * auto-confirm inline with zero modal friction:
 *
 * 1. Pasted conversations, extracted OCR/PDF/DOCX text, or sync payloads ALWAYS open
 *    the ReviewRedactSheet before leaving the device.
 * 2. Short chat messages to Sam (< 280 chars, <= 3 lines) run deterministic PII detection
 *    inline. If ANY high-confidence PII is found, ReviewRedactSheet opens immediately.
 * 3. If a short chat message has ZERO detected PII and the user has already acknowledged
 *    the one-time per-session redaction notice (or completed a review), it sends inline
 *    with `redaction_confirmed: true, redaction_version` — zero modal friction per message.
 */
export function classifyOutgoingText(
  text: string,
  source: SendSource,
  options?: { inlineAcknowledged?: boolean }
): SendClassification {
  const highConfSpans = detectPiiSpans(text, { includeHeuristics: false });
  const detectedCategories = Array.from(new Set(highConfSpans.map((s) => s.category))).sort();

  if (source !== "chat_message") {
    return {
      requiresReviewSheet: true,
      reason: "extracted_or_pasted",
      detectedCategories,
    };
  }

  const lineCount = text.split(/\r?\n/).length;
  const looksLikeTranscript =
    text.length > SHORT_CHAT_MAX_CHARS || lineCount > SHORT_CHAT_MAX_LINES;

  if (looksLikeTranscript) {
    return {
      requiresReviewSheet: true,
      reason: "extracted_or_pasted",
      detectedCategories,
    };
  }

  if (detectedCategories.length > 0) {
    return {
      requiresReviewSheet: true,
      reason: "pii_detected",
      detectedCategories,
    };
  }

  if (!options?.inlineAcknowledged) {
    return {
      requiresReviewSheet: true,
      reason: "first_inline_ack_needed",
      detectedCategories: [],
    };
  }

  return {
    requiresReviewSheet: false,
    reason: "short_clean_chat",
    detectedCategories: [],
  };
}

export function buildInlineCleanFields(): RedactionTransportFields {
  return {
    redaction_confirmed: true,
    redaction_version: REDACTION_VERSION,
    redaction_overrides: [],
  };
}
