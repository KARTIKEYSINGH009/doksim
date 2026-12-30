"use client";

import React from "react";
import Link from "next/link";

export const SAMPLE_SYNTHETIC_CONVERSATION =
  "[PERSON_1]: Hey, sorry I vanished for 3 days, work was chaos.\nMe: Happens. Still on for Friday?\n[PERSON_1]: Friday is looking pretty fluid, let's play it by ear!";

export interface BetaOnboardingSheetProps {
  open: boolean;
  onComplete: (options?: { loadSample?: boolean }) => void;
  onSkip: () => void;
}

/**
 * First-access closed-beta onboarding sheet (sequenced cleanly with P0.4.1 ConsentModal).
 */
export function BetaOnboardingSheet({ open, onComplete, onSkip }: BetaOnboardingSheetProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-3">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="doksim-beta-onboarding-title"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[26px] border border-hairline bg-surface p-5 text-sm text-ink shadow-2xl"
      >
        <h2 id="doksim-beta-onboarding-title" className="text-lg font-semibold">
          Welcome to the Doksim Beta
        </h2>
        <p className="mt-1 text-xs opacity-80">
          Quick ground rules before you start with Sam Bennett:
        </p>

        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-xs">
          <li>
            <strong>Not a lie detector:</strong> Sam uses plain honesty labels (
            <em>Observed, Plausible read, Speculative, Insufficient evidence</em>) and never gives
            percentages or certainty scores.
          </li>
          <li>
            <strong>On-device redaction:</strong> Screenshots, PDFs, and DOCX files are extracted in
            your browser and never uploaded. Always review and redact personal details before sending.
          </li>
          <li>
            <strong>Free beta limits:</strong> Daily caps apply to chat, conversation reading, and
            live voice (resetting daily at 00:00 UTC / 05:30 IST).
          </li>
          <li>
            <strong>Help shape Sam:</strong> Use the in-app Feedback button whenever a read feels
            off or confusing. Read our{" "}
            <Link href="/privacy" className="underline">
              Privacy Policy
            </Link>{" "}
            and{" "}
            <Link href="/terms" className="underline">
              Terms of Use
            </Link>
            .
          </li>
        </ul>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            data-testid="onboarding-skip-btn"
            onClick={onSkip}
            className="rounded-[16px] border border-hairline px-3 py-2 text-xs font-medium"
          >
            Skip for now
          </button>
          <button
            type="button"
            data-testid="onboarding-try-sample-btn"
            onClick={() => onComplete({ loadSample: true })}
            className="rounded-[16px] border border-hairline px-3 py-2 text-xs font-medium"
          >
            Try a sample conversation
          </button>
          <button
            type="button"
            data-testid="onboarding-start-btn"
            onClick={() => onComplete({ loadSample: false })}
            className="rounded-lg bg-neutral-900 px-3 py-2 text-xs font-medium text-white dark:bg-white dark:text-neutral-900"
          >
            Got it, start
          </button>
        </div>
      </div>
    </div>
  );
}
