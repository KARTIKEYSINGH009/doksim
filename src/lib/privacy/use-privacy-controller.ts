"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CURRENT_CONSENT_VERSIONS,
  FEATURE_REQUIRED_CONSENTS,
  evaluateRequiredConsents,
  type ConsentType,
  type MissingConsentItem,
  type StoredConsentState,
} from "@/lib/privacy/consent";
import type { RedactionCategory } from "@/lib/privacy/redact";
import type { ConfirmedTransportPayload } from "@/lib/privacy/redaction-state";
import {
  buildInlineCleanFields,
  classifyOutgoingText,
  hasInlineChatAck,
  setInlineChatAck,
  type SendSource,
} from "@/lib/privacy/send-gate";
import {
  executeWithGateRecovery,
  type GatedRequestResult,
} from "@/lib/privacy/gated-fetch";

export interface PrivacyFeatureFlags {
  consentGateEnabled: boolean;
  redactionGateEnabled: boolean;
}

export interface PrivacyControllerOptions {
  isSignedIn: boolean;
  userSub?: string | null;
  /** Optional callback when user declines required consents or deletes account. */
  onAccountDeletedOrDeclined?: (options: { wipeLocalCases: boolean }) => void;
}

interface PendingReviewState {
  initialText: string;
  flaggedCategories?: RedactionCategory[];
  bannerMessage?: string;
  existingTokenMap?: Record<string, string>;
  resolve: (payload: ConfirmedTransportPayload | null) => void;
}

interface PendingConsentModalState {
  missing: MissingConsentItem[];
  dismissible: boolean;
  resolve?: (granted: boolean) => void;
}

const CONSENT_CACHE_PREFIX = "doksim:consent_cache_v1:";

function readCachedConsents(userSub: string): StoredConsentState[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(`${CONSENT_CACHE_PREFIX}${userSub}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      versions: Record<string, string>;
      consents: StoredConsentState[];
    };
    // Invalidate cache automatically if code consent versions bumped
    for (const [k, v] of Object.entries(CURRENT_CONSENT_VERSIONS)) {
      if (parsed.versions?.[k] !== v) return null;
    }
    return parsed.consents;
  } catch {
    return null;
  }
}

function writeCachedConsents(userSub: string, consents: StoredConsentState[]): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      `${CONSENT_CACHE_PREFIX}${userSub}`,
      JSON.stringify({ versions: CURRENT_CONSENT_VERSIONS, consents })
    );
  } catch {
    // Ignore storage errors
  }
}

export function clearCachedConsents(userSub?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (userSub) {
      window.sessionStorage.removeItem(`${CONSENT_CACHE_PREFIX}${userSub}`);
    }
  } catch {
    // Ignore
  }
}

function getInitialEnvFlags(): PrivacyFeatureFlags {
  return {
    consentGateEnabled: process.env.NEXT_PUBLIC_CONSENT_GATE_ENABLED === "true",
    redactionGateEnabled: process.env.NEXT_PUBLIC_REDACTION_GATE_ENABLED === "true",
  };
}

/**
 * Central additive privacy controller for DoksimApp.
 * - Guest mode (`!isSignedIn`): completely inert (never fetches consents, never opens modal).
 * - Gates OFF (`consentGateEnabled=false` & `redactionGateEnabled=false`): completely inert/no-op.
 * - Gates ON: caches consent state (zero modal flash for consented users), coordinates
 *   ConsentModal, ReviewRedactSheet, and single-retry recovery for 403/400/422.
 */
export function usePrivacyController(options: PrivacyControllerOptions) {
  const { isSignedIn, userSub, onAccountDeletedOrDeclined } = options;

  const [flags, setFlags] = useState<PrivacyFeatureFlags>(getInitialEnvFlags);
  const [consents, setConsents] = useState<StoredConsentState[]>([]);
  const [consentsLoaded, setConsentsLoaded] = useState(false);
  const [declinedRequired, setDeclinedRequired] = useState(false);

  const [consentModal, setConsentModal] = useState<PendingConsentModalState | null>(null);
  const [reviewSheet, setReviewSheet] = useState<PendingReviewState | null>(null);
  const caseTokenMapRef = useRef<Record<string, string>>({});

  // Load consent state + live server flags once on sign-in
  const refreshConsents = useCallback(async () => {
    if (!isSignedIn || !userSub) {
      setConsents([]);
      setConsentsLoaded(false);
      setConsentModal(null);
      return;
    }

    // Hydrate from sessionStorage cache immediately to prevent modal flash
    const cached = readCachedConsents(userSub);
    if (cached) {
      setConsents(cached);
      setConsentsLoaded(true);
    }

    try {
      const res = await fetch("/api/privacy/consent", {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        consents?: StoredConsentState[];
        flags?: PrivacyFeatureFlags;
      };

      const nextFlags = data.flags ?? getInitialEnvFlags();
      const nextConsents = data.consents ?? [];
      setFlags(nextFlags);
      setConsents(nextConsents);
      setConsentsLoaded(true);
      writeCachedConsents(userSub, nextConsents);

      // Only open initial consent modal when consent gate is ON and required consents are missing/outdated
      if (nextFlags.consentGateEnabled) {
        const check = evaluateRequiredConsents(
          nextConsents,
          FEATURE_REQUIRED_CONSENTS.chat
        );
        if (!check.allowed) {
          setConsentModal({ missing: check.missing, dismissible: false });
        }
      }
    } catch {
      // Network hiccup: stay non-blocking; server gate will still protect API routes
    }
  }, [isSignedIn, userSub]);

  useEffect(() => {
    void refreshConsents();
  }, [refreshConsents]);

  const openConsentModalManual = useCallback(
    (missingOverride?: MissingConsentItem[]) => {
      const missing =
        missingOverride ??
        evaluateRequiredConsents(consents, FEATURE_REQUIRED_CONSENTS.chat).missing;
      setDeclinedRequired(false);
      setConsentModal({ missing, dismissible: true });
    },
    [consents]
  );

  const requestConsentRecovery = useCallback(
    (missing: MissingConsentItem[]): Promise<boolean> => {
      return new Promise((resolve) => {
        setConsentModal({ missing, dismissible: true, resolve });
      });
    },
    []
  );

  const handleConsentModalComplete = useCallback(
    (grantedRecords: StoredConsentState[]) => {
      setConsents((prev) => {
        const byType = new Map<ConsentType, StoredConsentState>();
        for (const r of prev) byType.set(r.consentType, r);
        for (const r of grantedRecords) byType.set(r.consentType, r);
        const merged = Array.from(byType.values());
        if (userSub) writeCachedConsents(userSub, merged);
        return merged;
      });
      setDeclinedRequired(false);
      const resolver = consentModal?.resolve;
      setConsentModal(null);
      resolver?.(true);
    },
    [consentModal, userSub]
  );

  const handleConsentModalDecline = useCallback(() => {
    const resolver = consentModal?.resolve;
    setConsentModal(null);
    if (resolver) {
      resolver(false);
    } else {
      // First sign-in decline -> calm guest-safe / paused state (no dead end, can reopen)
      setDeclinedRequired(true);
    }
  }, [consentModal]);

  const requestRedactionRecovery = useCallback(
    (opts: {
      currentText: string;
      flaggedCategories?: RedactionCategory[];
      bannerMessage?: string;
    }): Promise<ConfirmedTransportPayload | null> => {
      return new Promise((resolve) => {
        setReviewSheet({
          initialText: opts.currentText,
          flaggedCategories: opts.flaggedCategories,
          bannerMessage: opts.bannerMessage,
          existingTokenMap: caseTokenMapRef.current,
          resolve,
        });
      });
    },
    []
  );

  const handleReviewConfirm = useCallback(
    (payload: ConfirmedTransportPayload, updatedTokenMap: Record<string, string>) => {
      caseTokenMapRef.current = { ...caseTokenMapRef.current, ...updatedTokenMap };
      setInlineChatAck(userSub ?? "guest");
      const resolver = reviewSheet?.resolve;
      setReviewSheet(null);
      resolver?.(payload);
    },
    [reviewSheet, userSub]
  );

  const handleReviewCancel = useCallback(() => {
    const resolver = reviewSheet?.resolve;
    setReviewSheet(null);
    resolver?.(null);
  }, [reviewSheet]);

  /**
   * Main send-path wrapper for chat, read, and sync payloads.
   * - When BOTH gates are OFF: calls `sendFn` directly with zero interception (100% inert).
   * - When redaction gate is ON: classifies outgoing text (review sheet for pasted/extracted
   *   or PII-bearing text; zero-friction inline confirm for short clean chat messages after
   *   one-time session ack) and attaches `{ redaction_confirmed, redaction_version, redaction_overrides }`.
   * - Automatically recovers from 403 / 400 / 422 with a strict retry-once guard.
   */
  const sendProtectedText = useCallback(
    async (params: {
      text: string;
      source: SendSource;
      sendFn: (payload: {
        text: string;
        redaction_confirmed?: true;
        redaction_version?: string;
        redaction_overrides?: ConfirmedTransportPayload["redaction_overrides"];
      }) => Promise<Response>;
    }): Promise<GatedRequestResult> => {
      // 100% inert/no-op when both gates are OFF
      if (!flags.consentGateEnabled && !flags.redactionGateEnabled) {
        const res = await params.sendFn({ text: params.text });
        return { response: res, cancelled: false, finalText: params.text, retried: false };
      }

      let preparedPayload: ConfirmedTransportPayload | null = null;

      if (flags.redactionGateEnabled) {
        const classification = classifyOutgoingText(params.text, params.source, {
          inlineAcknowledged: hasInlineChatAck(userSub ?? "guest"),
        });

        if (classification.requiresReviewSheet) {
          preparedPayload = await requestRedactionRecovery({
            currentText: params.text,
            flaggedCategories:
              classification.detectedCategories.length > 0
                ? classification.detectedCategories
                : undefined,
            bannerMessage:
              classification.reason === "first_inline_ack_needed"
                ? "Quick one-time check: review how Doksim keeps personal details off the wire. Short clean messages will send inline after this."
                : undefined,
          });
          if (!preparedPayload) {
            return {
              response: null,
              cancelled: true,
              finalText: params.text,
              retried: false,
            };
          }
        } else {
          preparedPayload = {
            text: params.text,
            ...buildInlineCleanFields(),
          };
        }
      }

      return executeWithGateRecovery({
        initialText: preparedPayload ? preparedPayload.text : params.text,
        gatesEnabled: {
          consent: flags.consentGateEnabled,
          redaction: flags.redactionGateEnabled,
        },
        recovery: {
          requestConsentRecovery,
          requestRedactionRecovery,
        },
        send: (override) => {
          const active = override ?? preparedPayload;
          if (active) {
            return params.sendFn(active);
          }
          return params.sendFn({ text: params.text });
        },
      });
    },
    [flags, userSub, requestConsentRecovery, requestRedactionRecovery]
  );

  const hasGrantedConsent = useCallback(
    (type: ConsentType): boolean => {
      const rec = consents.find((c) => c.consentType === type);
      return (
        rec?.status === "granted" && rec.version === CURRENT_CONSENT_VERSIONS[type]
      );
    },
    [consents]
  );

  return {
    flags,
    consents,
    consentsLoaded,
    declinedRequired,
    consentModal,
    reviewSheet,
    refreshConsents,
    openConsentModalManual,
    handleConsentModalComplete,
    handleConsentModalDecline,
    handleReviewConfirm,
    handleReviewCancel,
    sendProtectedText,
    hasGrantedConsent,
    onAccountDeletedOrDeclined,
  };
}

export type PrivacyController = ReturnType<typeof usePrivacyController>;
