"use client";

import { useCallback, useState } from "react";
import type { StoredConsentState } from "@/lib/privacy/consent";
import type { PrivacyController } from "@/lib/privacy/use-privacy-controller";

/**
 * Lightweight hook for SamVoicePanel.
 * - Inert when `consentGateEnabled` is false.
 * - Ensures `voice_live` consent before minting an ephemeral Gemini Live token,
 *   and handles 403 `CONSENT_REQUIRED` with a single retry after grant.
 * - Preserves existing voice JSON contract and 30s heartbeat untouched.
 */
export function useVoiceConsentGate(params: {
  isSignedIn: boolean;
  privacy?: PrivacyController;
}) {
  const { isSignedIn, privacy } = params;
  const [sheetOpen, setSheetOpen] = useState(false);
  const [declinedNotice, setDeclinedNotice] = useState(false);
  const [resolver, setResolver] = useState<((granted: boolean) => void) | null>(
    null
  );

  const ensureVoiceConsent = useCallback(async (): Promise<boolean> => {
    if (!privacy?.flags.consentGateEnabled || !isSignedIn) {
      return true;
    }
    if (privacy?.hasGrantedConsent("voice_live")) {
      setDeclinedNotice(false);
      return true;
    }
    return new Promise<boolean>((resolve) => {
      setResolver(() => resolve);
      setSheetOpen(true);
    });
  }, [isSignedIn, privacy]);

  const handleGranted = useCallback(
    (record: StoredConsentState) => {
      setSheetOpen(false);
      setDeclinedNotice(false);
      privacy?.handleConsentModalComplete([record]);
      resolver?.(true);
      setResolver(null);
    },
    [privacy, resolver]
  );

  const handleDeclined = useCallback(() => {
    setSheetOpen(false);
    setDeclinedNotice(true);
    resolver?.(false);
    setResolver(null);
  }, [resolver]);

  /**
   * Wraps the existing voice token mint fetch call, retrying ONCE if the server
   * returns 403 CONSENT_REQUIRED.
   */
  const mintVoiceTokenWithConsent = useCallback(
    async (mintFn: () => Promise<Response>): Promise<Response | null> => {
      const ok = await ensureVoiceConsent();
      if (!ok) return null;

      const first = await mintFn();
      if (first.status !== 403 || !privacy?.flags.consentGateEnabled) {
        return first;
      }

      try {
        const body = (await first.clone().json()) as { error?: string };
        if (body.error !== "CONSENT_REQUIRED") return first;
      } catch {
        return first;
      }

      // Single retry after opening VoiceConsentSheet
      const granted = await new Promise<boolean>((resolve) => {
        setResolver(() => resolve);
        setSheetOpen(true);
      });
      if (!granted) return null;

      return mintFn();
    },
    [ensureVoiceConsent, privacy?.flags.consentGateEnabled]
  );

  return {
    sheetOpen,
    declinedNotice,
    openSheet: () => setSheetOpen(true),
    handleGranted,
    handleDeclined,
    ensureVoiceConsent,
    mintVoiceTokenWithConsent,
  };
}
