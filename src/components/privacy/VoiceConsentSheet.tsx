"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  CONSENT_DESCRIPTORS,
  CURRENT_CONSENT_VERSIONS,
  type StoredConsentState,
} from "@/lib/privacy/consent";

export interface VoiceConsentSheetProps {
  open: boolean;
  onGranted: (record: StoredConsentState) => void;
  onDeclined: () => void;
}

/**
 * Dedicated spoken-content consent sheet for SamVoicePanel.
 * - Unchecked by default.
 * - Discloses real-time audio streaming to Google Gemini Live + no transcript storage
 *   unless explicitly saved through redaction.
 * - Declining leaves SamVoicePanel usable with a calm notice (no dead end).
 */
export function VoiceConsentSheet({
  open,
  onGranted,
  onDeclined,
}: VoiceConsentSheetProps) {
  const [checked, setChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setChecked(false);
      setSubmitting(false);
      setError(null);
    }
  }, [open]);

  if (!open) return null;

  const desc = CONSENT_DESCRIPTORS.voice_live;

  const handleGrant = async () => {
    if (!checked || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/privacy/consent", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          consentType: "voice_live",
          version: CURRENT_CONSENT_VERSIONS.voice_live,
          source: "voice_panel_sheet",
        }),
      });
      if (!res.ok) {
        setError("Could not save voice permission right now. Please try again.");
        setSubmitting(false);
        return;
      }
      const data = (await res.json()) as { consent: StoredConsentState };
      onGranted(data.consent);
    } catch {
      setError("Network error while saving voice permission.");
    } finally {
      setSubmitting(false);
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
        aria-labelledby="doksim-voice-consent-title"
        className="w-full max-w-md rounded-[26px] border border-hairline bg-surface p-5 text-ink shadow-2xl"
      >
        <h2 id="doksim-voice-consent-title" className="text-base font-semibold">
          Before starting Live Voice with Sam
        </h2>
        <p className="mt-2 text-xs opacity-85">{desc.summary}</p>
        {desc.crossBorderDisclosure && (
          <p className="mt-2 text-[11px] opacity-75">
            {desc.crossBorderDisclosure}
          </p>
        )}

        <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-[20px] border border-hairline p-3 text-xs">
          <input
            type="checkbox"
            data-testid="voice-consent-checkbox"
            checked={checked}
            disabled={submitting}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0"
          />
          <span>
            I allow real-time voice audio to be processed by Google Gemini Live
            (v{desc.version}) and understand transcripts are not stored unless I
            explicitly save a redacted copy.{" "}
            <Link href="/privacy" className="underline">
              Privacy Policy
            </Link>
          </span>
        </label>

        {error && (
          <p role="alert" className="mt-2 text-xs text-accent">
            {error}
          </p>
        )}

        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={submitting}
            onClick={onDeclined}
            className="rounded-[20px] border border-hairline px-3 py-2 text-xs font-medium"
          >
            Not now
          </button>
          <button
            type="button"
            disabled={!checked || submitting}
            onClick={handleGrant}
            data-testid="voice-consent-grant-btn"
            className="rounded-[20px] bg-accent px-4 py-2.5 text-xs font-semibold text-[var(--on-accent)] rounded-pill disabled:opacity-40"
          >
            {submitting ? "Saving..." : "Allow live voice"}
          </button>
        </div>
      </div>
    </div>
  );
}
