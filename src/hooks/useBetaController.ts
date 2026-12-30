"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface BetaStatusPayload {
  gateEnabled: boolean;
  member: boolean;
  source: "gate_off" | "guest" | "admin" | "allowlist" | "member" | "blocked";
  onboarded: boolean;
  cohortFull: boolean;
  cohortCap?: number;
  reset?: { nextUtcIso: string; displayLabel: string };
}

export interface BetaLimitNoticeState {
  visible: boolean;
  reason: string;
  resetLabel: string;
}

export interface BetaControllerState {
  status: BetaStatusPayload | null;
  loading: boolean;
  showGateSheet: boolean;
  showOnboardingSheet: boolean;
  showFeedbackSheet: boolean;
  limitNotice: BetaLimitNoticeState;
  refreshStatus: () => Promise<BetaStatusPayload | null>;
  openFeedback: () => void;
  closeFeedback: () => void;
  openGateSheet: () => void;
  closeGateSheet: () => void;
  dismissLimitNotice: () => void;
  handleRedeemSuccess: () => Promise<void>;
  handleOnboardingComplete: (options?: { loadSample?: boolean }) => Promise<void>;
  closeOnboardingSheet: () => Promise<void>;
  inspectResponseForLimits: (res: Response) => void;
  executeWithBetaRecovery: (
    requestFn: () => Promise<Response>
  ) => Promise<Response>;
}

const DEFAULT_RESET_LABEL = "00:00 UTC (05:30 IST)";

/**
 * Pure state-transition helper (exported for deterministic Vitest unit tests).
 */
export function deriveBetaUiFlags(status: BetaStatusPayload | null): {
  shouldBlock: boolean;
  shouldOnboard: boolean;
} {
  if (!status || !status.gateEnabled) {
    return { shouldBlock: false, shouldOnboard: false };
  }
  if (status.source === "guest") {
    return { shouldBlock: false, shouldOnboard: false };
  }
  if (!status.member) {
    return { shouldBlock: true, shouldOnboard: false };
  }
  if (status.member && !status.onboarded && status.source !== "admin") {
    return { shouldBlock: false, shouldOnboard: true };
  }
  return { shouldBlock: false, shouldOnboard: false };
}

/**
 * Client beta controller for DoksimApp and SamVoicePanel.
 * - No flash for members or when NEXT_PUBLIC_BETA_GATE_ENABLED is false.
 * - Automatically opens BetaGateSheet on blocked status or 403 BETA_ACCESS_REQUIRED.
 * - Retries the blocked request once after successful invite redemption.
 * - Opens BetaOnboardingSheet once after first redeem or allowlist enrollment.
 * - Surfaces BetaLimitNotice on HTTP 429 or remaining=0 headers.
 */
export function useBetaController(options: {
  isSignedIn: boolean;
  fetchImpl?: typeof fetch;
}): BetaControllerState {
  const fetchFn = options.fetchImpl ?? fetch;
  const publicFlagEnabled = process.env.NEXT_PUBLIC_BETA_GATE_ENABLED === "true";

  const [status, setStatus] = useState<BetaStatusPayload | null>(
    publicFlagEnabled
      ? null
      : {
          gateEnabled: false,
          member: true,
          source: "gate_off",
          onboarded: true,
          cohortFull: false,
        }
  );
  const [loading, setLoading] = useState<boolean>(publicFlagEnabled && options.isSignedIn);
  const [showGateSheet, setShowGateSheet] = useState(false);
  const [showOnboardingSheet, setShowOnboardingSheet] = useState(false);
  const [showFeedbackSheet, setShowFeedbackSheet] = useState(false);
  const [limitNotice, setLimitNotice] = useState<BetaLimitNoticeState>({
    visible: false,
    reason: "",
    resetLabel: DEFAULT_RESET_LABEL,
  });

  // Pending resolver for 403 BETA_ACCESS_REQUIRED retry-once flow
  const pendingRedeemResolver = useRef<((redeemed: boolean) => void) | null>(null);

  const refreshStatus = useCallback(async (): Promise<BetaStatusPayload | null> => {
    if (!publicFlagEnabled) {
      return {
        gateEnabled: false,
        member: true,
        source: "gate_off",
        onboarded: true,
        cohortFull: false,
      };
    }
    setLoading(true);
    try {
      const res = await fetchFn("/api/beta/status", {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return null;
      const data = (await res.json()) as BetaStatusPayload;
      setStatus(data);
      const flags = deriveBetaUiFlags(data);
      setShowGateSheet(flags.shouldBlock);
      setShowOnboardingSheet(flags.shouldOnboard);
      return data;
    } catch {
      return null;
    } finally {
      setLoading(false);
    }
  }, [fetchFn, publicFlagEnabled]);

  useEffect(() => {
    if (options.isSignedIn && publicFlagEnabled) {
      void refreshStatus();
    } else if (!options.isSignedIn) {
      setShowGateSheet(false);
      setShowOnboardingSheet(false);
    }
  }, [options.isSignedIn, publicFlagEnabled, refreshStatus]);

  const handleRedeemSuccess = useCallback(async () => {
    setShowGateSheet(false);
    const updated = await refreshStatus();
    if (updated && updated.member && !updated.onboarded) {
      setShowOnboardingSheet(true);
    }
    if (pendingRedeemResolver.current) {
      const resolve = pendingRedeemResolver.current;
      pendingRedeemResolver.current = null;
      resolve(true);
    }
  }, [refreshStatus]);

  const closeGateSheet = useCallback(() => {
    setShowGateSheet(false);
    if (pendingRedeemResolver.current) {
      const resolve = pendingRedeemResolver.current;
      pendingRedeemResolver.current = null;
      resolve(false);
    }
  }, []);

  const handleOnboardingComplete = useCallback(async (_options?: { loadSample?: boolean }) => {
    setShowOnboardingSheet(false);
    try {
      await fetchFn("/api/beta/onboarding", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Non-fatal: will re-sync on next status check
    }
    setStatus((prev) => (prev ? { ...prev, onboarded: true } : prev));
  }, [fetchFn]);

  const closeOnboardingSheet = useCallback(async () => {
    await handleOnboardingComplete();
  }, [handleOnboardingComplete]);

  const inspectResponseForLimits = useCallback(
    (res: Response) => {
      const remaining = res.headers.get("X-Doksim-Remaining-Today") ?? res.headers.get("X-RateLimit-Remaining");
      const resetLabel = status?.reset?.displayLabel ?? DEFAULT_RESET_LABEL;
      if (res.status === 429) {
        setLimitNotice({
          visible: true,
          reason: "You've reached today's closed-beta allowance.",
          resetLabel,
        });
      } else if (remaining !== null && Number(remaining) <= 0) {
        setLimitNotice({
          visible: true,
          reason: "You've used your last message in today's closed-beta allowance.",
          resetLabel,
        });
      }
    },
    [status?.reset?.displayLabel]
  );

  const executeWithBetaRecovery = useCallback(
    async (requestFn: () => Promise<Response>): Promise<Response> => {
      const first = await requestFn();
      inspectResponseForLimits(first);

      if (first.status !== 403) return first;

      let code = "";
      try {
        const cloned = first.clone();
        const body = (await cloned.json()) as { code?: string; cohortFull?: boolean };
        code = body.code ?? "";
        if (code === "BETA_ACCESS_REQUIRED") {
          setStatus((prev) => ({
            gateEnabled: true,
            member: false,
            source: "blocked",
            onboarded: false,
            cohortFull: Boolean(body.cohortFull ?? prev?.cohortFull),
            reset: prev?.reset,
          }));
        }
      } catch {
        return first;
      }

      if (code !== "BETA_ACCESS_REQUIRED") {
        return first;
      }

      // Open BetaGateSheet and wait for user to redeem or dismiss
      const redeemed = await new Promise<boolean>((resolve) => {
        pendingRedeemResolver.current = resolve;
        setShowGateSheet(true);
      });

      if (!redeemed) {
        return first;
      }

      // Retry exactly once after successful invite redemption
      const retried = await requestFn();
      inspectResponseForLimits(retried);
      return retried;
    },
    [inspectResponseForLimits]
  );

  return {
    status,
    loading,
    showGateSheet,
    showOnboardingSheet,
    showFeedbackSheet,
    limitNotice,
    refreshStatus,
    openFeedback: () => setShowFeedbackSheet(true),
    closeFeedback: () => setShowFeedbackSheet(false),
    openGateSheet: () => setShowGateSheet(true),
    closeGateSheet,
    dismissLimitNotice: () =>
      setLimitNotice((prev) => ({ ...prev, visible: false })),
    handleRedeemSuccess,
    handleOnboardingComplete,
    closeOnboardingSheet,
    inspectResponseForLimits,
    executeWithBetaRecovery,
  };
}
