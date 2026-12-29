"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ALL_CONSENT_TYPES,
  CONSENT_DESCRIPTORS,
  CURRENT_CONSENT_VERSIONS,
  type ConsentType,
  type MissingConsentItem,
  type StoredConsentState,
} from "@/lib/privacy/consent";

export interface ConsentModalProps {
  open: boolean;
  missing: MissingConsentItem[];
  dismissible: boolean;
  onComplete: (grantedRecords: StoredConsentState[]) => void;
  onDecline: () => void;
}

const REQUIRED_TYPES: ReadonlySet<ConsentType> = new Set<ConsentType>([
  "account_terms",
  "ai_processing",
]);

/**
 * Granular, unbundled consent modal (first sign-in, version bump, or 403 recovery).
 * - Every checkbox starts UNCHECKED (no pre-ticked boxes).
 * - `account_terms` + `ai_processing` are required to use chat/read; `cloud_sync`
 *   and `voice_live` are clearly optional and declinable without blocking chat.
 * - Posts each checked consent individually to `POST /api/privacy/consent` with
 *   partial-failure recovery.
 * - Includes keyboard focus trap, Escape handling, and mobile-safe scroll layout.
 */
export function ConsentModal({
  open,
  missing,
  dismissible,
  onComplete,
  onDecline,
}: ConsentModalProps) {
  const [checked, setChecked] = useState<Record<ConsentType, boolean>>({
    account_terms: false,
    ai_processing: false,
    cloud_sync: false,
    voice_live: false,
  });
  const [succeededTypes, setSucceededTypes] = useState<Set<ConsentType>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  // Reset unchecked state whenever modal opens
  useEffect(() => {
    if (!open) return;
    setChecked({
      account_terms: false,
      ai_processing: false,
      cloud_sync: false,
      voice_live: false,
    });
    setSucceededTypes(new Set());
    setErrorMessage(null);
    setSubmitting(false);
  }, [open, missing]);

  // Focus trap + Escape handling
  useEffect(() => {
    if (!open) return;
    const container = dialogRef.current;
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const getFocusable = () =>
      container
        ? Array.from(
            container.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
          )
        : [];

    const first = container?.querySelector<HTMLElement>('input[type="checkbox"]:not([disabled])') ?? getFocusable()[0];
    first?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissible && !submitting) {
        e.preventDefault();
        onDecline();
        return;
      }
      if (e.key === "Tab") {
        const focusable = getFocusable();
        if (focusable.length === 0) return;
        const firstEl = focusable[0];
        const lastEl = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [open, dismissible, submitting, onDecline]);

  if (!open) return null;

  const missingSet = new Set(missing.map((m) => m.type));
  const missingByType = new Map(missing.map((m) => [m.type, m]));

  // Required consents that MUST be checked before continuing:
  // If triggered by 403 for specific missing types, require those missing types;
  // otherwise require account_terms + ai_processing.
  const requiredToContinue: ConsentType[] =
    missing.length > 0
      ? missing.map((m) => m.type)
      : ["account_terms", "ai_processing"];

  const canContinue = requiredToContinue.every(
    (t) => checked[t] || succeededTypes.has(t)
  );

  const handleSubmit = async () => {
    if (!canContinue || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);

    const toGrant = ALL_CONSENT_TYPES.filter(
      (t) => checked[t] && !succeededTypes.has(t)
    );

    const grantedRecords: StoredConsentState[] = [];
    const failedTypes: ConsentType[] = [];
    const nextSucceeded = new Set(succeededTypes);

    for (const consentType of toGrant) {
      try {
        const res = await fetch("/api/privacy/consent", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            consentType,
            version: CURRENT_CONSENT_VERSIONS[consentType],
            source: missing.length > 0 ? "consent_gate_modal" : "signin_modal",
          }),
        });
        if (!res.ok) {
          failedTypes.push(consentType);
          continue;
        }
        const data = (await res.json()) as { consent?: StoredConsentState };
        if (data.consent) {
          grantedRecords.push(data.consent);
        }
        nextSucceeded.add(consentType);
      } catch {
        failedTypes.push(consentType);
      }
    }

    setSucceededTypes(nextSucceeded);
    setSubmitting(false);

    if (failedTypes.length > 0) {
      setErrorMessage(
        `Saved ${nextSucceeded.size} permission(s), but could not save: ${failedTypes.join(", ")}. Please click Continue to retry.`
      );
      return;
    }

    onComplete(grantedRecords);
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-3 sm:p-6"
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="doksim-consent-modal-title"
        className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-[26px] border border-hairline bg-surface p-5 text-ink shadow-2xl"
      >
        <div className="mb-4">
          <h2 id="doksim-consent-modal-title" className="text-lg font-semibold">
            Your privacy choices on Doksim
          </h2>
          <p className="mt-1 text-xs opacity-80">
            Choose what you allow. Nothing is pre-selected, and you can withdraw any
            permission anytime in Settings. Read our{" "}
            <Link href="/privacy" className="underline">
              Privacy Policy
            </Link>{" "}
            and{" "}
            <Link href="/terms" className="underline">
              Terms of Use
            </Link>
            .
          </p>
        </div>

        <div className="space-y-3">
          {ALL_CONSENT_TYPES.map((type) => {
            const desc = CONSENT_DESCRIPTORS[type];
            const isRequired =
              REQUIRED_TYPES.has(type) || missingSet.has(type);
            const missingInfo = missingByType.get(type);
            const isSaved = succeededTypes.has(type);

            return (
              <label
                key={type}
                className={`block cursor-pointer rounded-[20px] border p-3 text-sm transition ${
                  missingSet.has(type)
                    ? "border-amber-500/70 bg-brass-tint/40"
                    : "border-hairline"
                }`}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    data-testid={`consent-checkbox-${type}`}
                    checked={checked[type] || isSaved}
                    disabled={submitting || isSaved}
                    onChange={(e) =>
                      setChecked((prev) => ({ ...prev, [type]: e.target.checked }))
                    }
                    className="mt-1 h-4 w-4 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{desc.title}</span>
                      <span className="rounded-[14px] bg-surface-muted px-1.5 py-0.5 text-[11px]">
                        {isRequired ? "Required" : "Optional"}
                      </span>
                      <span className="text-[11px] opacity-60">v{desc.version}</span>
                      {missingInfo?.status === "outdated" && (
                        <span className="text-[11px] font-medium text-amber-700">
                          Updated — re-consent needed
                        </span>
                      )}
                      {isSaved && (
                        <span className="text-[11px] font-medium text-ink-secondary">
                          Saved
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs opacity-80">{desc.summary}</p>
                    {desc.crossBorderDisclosure && (
                      <p className="mt-1 text-[11px] opacity-70">
                        Cross-border transfer: {desc.crossBorderDisclosure}
                      </p>
                    )}
                  </div>
                </div>
              </label>
            );
          })}
        </div>

        {errorMessage && (
          <p
            role="alert"
            className="mt-3 rounded-[14px] border border-accent bg-accent-tint p-2 text-xs text-red-800"
          >
            {errorMessage}
          </p>
        )}

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            disabled={submitting}
            onClick={onDecline}
            className="rounded-[20px] border border-hairline px-4 py-2 text-xs font-medium hover:bg-surface-muted"
          >
            Not now (stay local / guest)
          </button>
          <button
            type="button"
            disabled={!canContinue || submitting}
            onClick={handleSubmit}
            className="rounded-[20px] bg-accent px-5 py-2.5 text-xs font-semibold text-[var(--on-accent)] rounded-pill disabled:opacity-40"
          >
            {submitting ? "Saving..." : "Continue with selected permissions"}
          </button>
        </div>
      </div>
    </div>
  );
}
