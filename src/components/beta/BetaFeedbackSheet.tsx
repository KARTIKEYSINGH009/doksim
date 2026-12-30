"use client";

import React, { useState } from "react";
import { redactConversationText } from "@/lib/privacy/redact";
import type { BetaFeedbackCategory } from "@/lib/db/beta-schema";

export interface BetaFeedbackSheetProps {
  open: boolean;
  /** Optional already-redacted excerpt from current case; never attached unless user ticks box. */
  currentRedactedExcerpt?: string;
  onClose: () => void;
}

export function BetaFeedbackSheet({
  open,
  currentRedactedExcerpt,
  onClose,
}: BetaFeedbackSheetProps) {
  const [category, setCategory] = useState<BetaFeedbackCategory>("wrong_read");
  const [rating, setRating] = useState<number | undefined>(undefined);
  const [message, setMessage] = useState("");
  const [attachExcerpt, setAttachExcerpt] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatus(null);
    setSubmitting(true);
    try {
      // On-device redaction pass before sending feedback
      const safeMessage = redactConversationText(message, {
        includeHeuristics: false,
      }).redactedText;
      const safeExcerpt =
        attachExcerpt && currentRedactedExcerpt
          ? redactConversationText(currentRedactedExcerpt, {
              includeHeuristics: false,
            }).redactedText.slice(0, 1000)
          : undefined;

      const res = await fetch("/api/beta/feedback", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category,
          rating,
          message: safeMessage,
          attachRedactedExcerpt: attachExcerpt,
          redactedExcerpt: safeExcerpt,
        }),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setError(data.message ?? "Could not send feedback right now.");
        return;
      }
      setStatus(data.message ?? "Feedback received — thank you!");
      setMessage("");
      setAttachExcerpt(false);
    } catch {
      setError("Network error while sending feedback.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-3">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="doksim-beta-feedback-title"
        className="w-full max-w-md rounded-[26px] border border-hairline bg-surface p-5 text-sm text-ink shadow-2xl"
      >
        <h2 id="doksim-beta-feedback-title" className="text-base font-semibold">
          Send Beta Feedback
        </h2>
        <p className="mt-1 text-xs opacity-75">
          Do not include real names, phone numbers, or emails. No case text is attached unless you
          opt in below.
        </p>

        <form onSubmit={handleSubmit} className="mt-3 space-y-3">
          <select
            aria-label="Feedback category"
            value={category}
            onChange={(e) => setCategory(e.target.value as BetaFeedbackCategory)}
            className="w-full rounded border border-hairline bg-paper px-3 py-2 text-xs text-ink"
          >
            <option value="wrong_read">Sam gave a wrong / unfair read</option>
            <option value="confusing">Something felt confusing</option>
            <option value="bug">Bug / broken behavior</option>
            <option value="feature">Feature request</option>
          </select>

          <div className="flex items-center gap-2 text-xs">
            <span className="opacity-75">Rating (optional):</span>
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setRating(rating === n ? undefined : n)}
                className={`rounded border px-2 py-0.5 ${
                  rating === n ? "bg-accent text-[var(--on-accent)]" : ""
                }`}
              >
                {n}
              </button>
            ))}
          </div>

          <textarea
            data-testid="feedback-message-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={4}
            maxLength={1000}
            placeholder="What happened or what should Sam have done better?"
            className="w-full rounded border border-hairline bg-paper p-3 text-xs text-ink"
          />

          {currentRedactedExcerpt && (
            <label className="flex cursor-pointer items-start gap-2 text-xs">
              <input
                type="checkbox"
                data-testid="feedback-attach-excerpt-checkbox"
                checked={attachExcerpt}
                onChange={(e) => setAttachExcerpt(e.target.checked)}
                className="mt-0.5"
              />
              <span>Attach redacted excerpt from current case to help reproduce</span>
            </label>
          )}

          {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
          {status && <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">{status}</p>}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-[16px] border border-hairline px-3 py-2 text-xs">
              Close
            </button>
            <button
              type="submit"
              data-testid="feedback-submit-btn"
              disabled={submitting || message.trim().length < 5}
              className="rounded bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
            >
              {submitting ? "Sending..." : "Submit feedback"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
