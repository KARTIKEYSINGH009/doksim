"use client";

import React from "react";

export interface BetaLimitNoticeProps {
  visible: boolean;
  reason: string;
  resetLabel?: string;
  onDismiss: () => void;
}

/** Friendly closed-beta daily-limit notice in Doksim design tokens. */
export function BetaLimitNotice({
  visible,
  reason,
  resetLabel = "00:00 UTC (05:30 IST)",
  onDismiss,
}: BetaLimitNoticeProps) {
  if (!visible) return null;
  return (
    <div
      role="status"
      data-testid="beta-limit-notice"
      className="mx-auto mb-3 flex w-full max-w-3xl items-center justify-between gap-3 rounded-[18px] border border-accent bg-accent-tint px-4 py-2.5 text-sm text-ink"
    >
      <div>
        <span className="font-medium">{reason}</span>{" "}
        <span className="opacity-80">Daily limits reset at {resetLabel}.</span>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss limit notice"
        className="btn-quiet shrink-0 !px-2 !py-1 text-xs"
      >
        Dismiss
      </button>
    </div>
  );
}
