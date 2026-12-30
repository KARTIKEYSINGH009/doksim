"use client";

import React from "react";

export interface BetaLimitBannerProps {
  remainingChat?: number;
  remainingRead?: number;
  remainingVoiceMins?: number;
  limitReachedFeature?: "chat" | "read" | "voice" | null;
  resetLabel?: string;
}

/**
 * Compact additive beta quota bar & friendly limit-reached notice.
 * Displays daily UTC/IST reset time clearly.
 */
export function BetaLimitBanner({
  remainingChat,
  remainingRead,
  remainingVoiceMins,
  limitReachedFeature,
  resetLabel = "Resets daily at 00:00 UTC (05:30 IST)",
}: BetaLimitBannerProps) {
  if (limitReachedFeature) {
    return (
      <div
        role="status"
        data-testid="beta-limit-reached-banner"
        className="rounded-[18px] border border-accent bg-accent-tint p-3 text-xs text-ink"
      >
        You&apos;ve hit today&apos;s free beta limit for <strong>{limitReachedFeature}</strong>.{" "}
        {resetLabel}. Your local cases stay accessible on this device.
      </div>
    );
  }

  if (
    remainingChat === undefined &&
    remainingRead === undefined &&
    remainingVoiceMins === undefined
  ) {
    return null;
  }

  return (
    <div
      data-testid="beta-remaining-bar"
      className="flex flex-wrap items-center gap-3 text-[11px] opacity-70"
    >
      {remainingChat !== undefined && <span>Chat left today: {remainingChat}</span>}
      {remainingRead !== undefined && <span>Reads left: {remainingRead}</span>}
      {remainingVoiceMins !== undefined && <span>Voice mins: {remainingVoiceMins}</span>}
      <span>· {resetLabel}</span>
    </div>
  );
}
