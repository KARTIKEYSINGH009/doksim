"use client";

import React from "react";
import Link from "next/link";

export interface PrivacyFooterLinksProps {
  onOpenSettings?: () => void;
  showReopenConsent?: boolean;
  onReopenConsent?: () => void;
}

/**
 * Minimal additive footer links for DoksimApp (zero redesign).
 */
export function PrivacyFooterLinks({
  onOpenSettings,
  showReopenConsent,
  onReopenConsent,
}: PrivacyFooterLinksProps) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-[11px] opacity-70">
      <Link href="/privacy" className="underline hover:opacity-100">
        Privacy Policy
      </Link>
      <Link href="/terms" className="underline hover:opacity-100">
        Terms of Use
      </Link>
      {onOpenSettings && (
        <button
          type="button"
          onClick={onOpenSettings}
          className="underline hover:opacity-100"
        >
          Privacy &amp; Data
        </button>
      )}
      {showReopenConsent && onReopenConsent && (
        <button
          type="button"
          onClick={onReopenConsent}
          className="font-medium underline hover:opacity-100"
        >
          Review privacy permissions
        </button>
      )}
    </div>
  );
}
