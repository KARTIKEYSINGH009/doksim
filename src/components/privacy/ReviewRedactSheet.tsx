"use client";

import React, { useEffect, useState } from "react";
import type { RedactionCategory } from "@/lib/privacy/redact";
import {
  buildConfirmedTransportPayload,
  confirmRedaction,
  loadExtractedText,
  runAutoRedaction,
  toggleSpanOverride,
  updateDraftText,
  type ConfirmedTransportPayload,
  type RedactionReviewState,
} from "@/lib/privacy/redaction-state";

export interface ReviewRedactSheetProps {
  open: boolean;
  initialText: string;
  flaggedCategories?: RedactionCategory[];
  bannerMessage?: string;
  existingTokenMap?: Record<string, string>;
  onConfirm: (
    payload: ConfirmedTransportPayload,
    tokenMap: Record<string, string>
  ) => void;
  onCancel: () => void;
}

/**
 * On-device Review & Redact sheet shown before sending pasted/extracted conversations
 * or PII-bearing messages (and on 400/422 server recovery).
 * - Highlights tokens and lists every detected span with category + un-redact toggle.
 * - Allows direct manual editing (resets confirmation until user confirms).
 * - Cancel sends nothing and preserves the user's draft locally.
 */
export function ReviewRedactSheet({
  open,
  initialText,
  flaggedCategories,
  bannerMessage,
  existingTokenMap,
  onConfirm,
  onCancel,
}: ReviewRedactSheetProps) {
  const [state, setState] = useState<RedactionReviewState | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!open) return;
    const extracted = loadExtractedText(initialText);
    const auto = runAutoRedaction(extracted, existingTokenMap);
    setState(auto);
    setConfirming(false);
  }, [open, initialText, existingTokenMap]);

  if (!open || !state) return null;

  const handleConfirmClick = async () => {
    if (confirming) return;
    setConfirming(true);
    try {
      const confirmed = confirmRedaction(state);
      const payload = await buildConfirmedTransportPayload(confirmed);
      onConfirm(payload, confirmed.tokenMap);
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-3 sm:p-6"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="doksim-review-redact-title"
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-[26px] border border-hairline bg-surface p-5 text-ink shadow-2xl"
      >
        <div className="mb-3">
          <h2 id="doksim-review-redact-title" className="text-lg font-semibold">
            Review &amp; redact before sending
          </h2>
          <p className="mt-1 text-xs opacity-80">
            Redaction runs on your device. Only the confirmed text below will be sent.
            Tokens like <code>[EMAIL_1]</code> stay consistent so Sam can follow the thread.
          </p>
        </div>

        {(bannerMessage || (flaggedCategories && flaggedCategories.length > 0)) && (
          <div
            role="alert"
            className="mb-3 rounded-[20px] border border-brass bg-brass-tint p-2.5 text-xs text-ink"
          >
            {bannerMessage ??
              "Please review and redact personal details before sending."}
            {flaggedCategories && flaggedCategories.length > 0 && (
              <div className="mt-1 font-medium" data-testid="flagged-pii-categories">
                Flagged categories: {flaggedCategories.join(", ")}
              </div>
            )}
          </div>
        )}

        {/* Editable redacted draft */}
        <label className="block text-xs font-medium">
          Redacted text (editable)
          <textarea
            data-testid="review-redact-textarea"
            value={state.draftText}
            onChange={(e) => setState((prev) => (prev ? updateDraftText(prev, e.target.value) : prev))}
            rows={5}
            className="mt-1 w-full rounded-[20px] border border-hairline bg-surface-muted p-2.5 font-mono text-xs"
          />
        </label>

        {/* Detected tokens list with false-positive un-redact toggle */}
        <div className="mt-3">
          <p className="text-xs font-medium">
            Detected items ({state.spans.length})
          </p>
          {state.spans.length === 0 ? (
            <p className="mt-1 text-xs opacity-70">
              No personal identifiers detected automatically. You can still edit the text above before confirming.
            </p>
          ) : (
            <ul className="mt-1.5 space-y-1.5 sm:max-h-40 sm:overflow-y-auto">
              {state.spans.map((span) => {
                const isOverridden = state.overriddenSpanIds.includes(span.id);
                return (
                  <li
                    key={span.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-hairline px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <span className="rounded-[14px] bg-surface-muted px-1.5 py-0.5 font-mono text-[11px]">
                        {span.token}
                      </span>
                      <span className="text-[11px] font-medium uppercase opacity-75">
                        {span.category}
                      </span>
                      {span.confidence === "heuristic" && (
                        <span className="text-[10px] opacity-60">(review)</span>
                      )}
                    </div>
                    <button
                      type="button"
                      data-testid={`toggle-override-${span.id}`}
                      onClick={() =>
                        setState((prev) => (prev ? toggleSpanOverride(prev, span.id) : prev))
                      }
                      className="text-[11px] underline opacity-85 hover:opacity-100"
                    >
                      {isOverridden ? "Re-redact" : "Un-redact (false positive)"}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-[20px] border border-hairline px-4 py-2 text-xs font-medium hover:bg-surface-muted"
          >
            Cancel (keep draft)
          </button>
          <button
            type="button"
            disabled={confirming || state.draftText.trim().length === 0}
            onClick={handleConfirmClick}
            data-testid="confirm-redaction-btn"
            className="rounded-[20px] bg-accent px-5 py-2.5 text-xs font-semibold text-[var(--on-accent)] rounded-pill disabled:opacity-40"
          >
            {confirming ? "Confirming..." : "Confirm redacted text & send"}
          </button>
        </div>
      </div>
    </div>
  );
}
