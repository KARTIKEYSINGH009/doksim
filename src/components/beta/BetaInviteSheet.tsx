"use client";

import React, { useState } from "react";
import Link from "next/link";

export interface BetaInviteSheetProps {
  open: boolean;
  cohortFull?: boolean;
  userEmail?: string | null;
  onRedeemed: () => void | Promise<void>;
  onStayGuest?: () => void;
}

/**
 * Invite code entry + waitlist sheet shown on 403 BETA_ACCESS_REQUIRED.
 * Zero dead ends: user can redeem DOK-XXXX-XXXX, join waitlist (unchecked consent), or stay local/guest.
 */
export function BetaInviteSheet({ open, cohortFull = false, userEmail, onRedeemed, onStayGuest }: BetaInviteSheetProps) {
  const [code, setCode] = useState("");
  const [redeemError, setRedeemError] = useState<string | null>(null);
  const [redeeming, setRedeeming] = useState(false);

  // Waitlist state
  const [wlEmail, setWlEmail] = useState(userEmail ?? "");
  const [wlNote, setWlNote] = useState("");
  const [wlConsent, setWlConsent] = useState(false);
  const [wlWebsite, setWlWebsite] = useState(""); // honeypot
  const [wlStatus, setWlStatus] = useState<string | null>(null);
  const [wlError, setWlError] = useState<string | null>(null);

  if (!open) return null;

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    setRedeemError(null);
    setRedeeming(true);
    try {
      const res = await fetch("/api/beta/redeem", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setRedeemError(data.message ?? "Invalid or expired invite code.");
        return;
      }
      await onRedeemed();
    } catch {
      setRedeemError("Network error while checking invite code.");
    } finally {
      setRedeeming(false);
    }
  };

  const handleWaitlist = async (e: React.FormEvent) => {
    e.preventDefault();
    setWlError(null);
    setWlStatus(null);
    try {
      const res = await fetch("/api/beta/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: wlEmail,
          note: wlNote || undefined,
          consent: wlConsent,
          website: wlWebsite,
        }),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) {
        setWlError(data.message ?? "Could not join waitlist.");
        return;
      }
      setWlStatus(data.message ?? "Added to the beta waitlist.");
      setWlEmail("");
      setWlNote("");
    } catch {
      setWlError("Network error while joining waitlist.");
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-3">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="doksim-beta-invite-title"
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-[26px] border border-hairline bg-surface p-5 text-sm text-ink shadow-2xl"
      >
        <h2 id="doksim-beta-invite-title" className="text-lg font-semibold">
          Doksim Closed Beta
        </h2>
        <p className="mt-1 text-xs opacity-80">
          {cohortFull
            ? "This beta wave is full right now. Join the waitlist for the next wave, or enter an invite code if you already have one."
            : "We're testing with a small group of 15–20 users first. Enter your invite code below."}
        </p>

        <form onSubmit={handleRedeem} className="mt-4 space-y-2">
          <input
            type="text"
            data-testid="beta-invite-input"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="DOK-XXXX-XXXX"
            className="w-full rounded-[16px] border border-hairline bg-paper px-3 py-2.5 font-mono text-xs uppercase text-ink"
          />
          {redeemError && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {redeemError}
            </p>
          )}
          <button
            type="submit"
            data-testid="beta-redeem-btn"
            disabled={redeeming || code.trim().length < 4}
            className="w-full rounded-lg bg-neutral-900 py-2 text-xs font-medium text-white disabled:opacity-40 dark:bg-white dark:text-neutral-900"
          >
            {redeeming ? "Checking..." : "Redeem invite code"}
          </button>
        </form>

        <div className="mt-5 border-t pt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide opacity-75">
            Don&apos;t have a code? Join the waitlist
          </h3>
          <form onSubmit={handleWaitlist} className="mt-2 space-y-2">
            {/* Hidden honeypot field */}
            <input
              type="text"
              tabIndex={-1}
              autoComplete="off"
              value={wlWebsite}
              onChange={(e) => setWlWebsite(e.target.value)}
              className="hidden"
              aria-hidden="true"
            />
            <input
              type="email"
              data-testid="waitlist-email-input"
              value={wlEmail}
              onChange={(e) => setWlEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-[16px] border border-hairline bg-paper px-3 py-2 text-xs text-ink"
            />
            <input
              type="text"
              value={wlNote}
              onChange={(e) => setWlNote(e.target.value)}
              maxLength={300}
              placeholder="Optional: what do you want to test with Sam?"
              className="w-full rounded-[16px] border border-hairline bg-paper px-3 py-2 text-xs text-ink"
            />
            <label className="flex cursor-pointer items-start gap-2 text-[11px] opacity-85">
              <input
                type="checkbox"
                data-testid="waitlist-consent-checkbox"
                checked={wlConsent}
                onChange={(e) => setWlConsent(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Store my email solely to notify me if a beta invite opens (zero marketing spam; delete anytime).{" "}
                <Link href="/privacy" className="underline">
                  Privacy Policy
                </Link>
              </span>
            </label>
            {wlError && <p role="alert" className="text-xs text-red-600">{wlError}</p>}
            {wlStatus && <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">{wlStatus}</p>}
            <button
              type="submit"
              data-testid="waitlist-submit-btn"
              disabled={!wlEmail.includes("@") || !wlConsent}
              className="w-full rounded-[16px] border border-hairline py-2 text-xs font-medium disabled:opacity-40"
            >
              Join waitlist
            </button>
          </form>
        </div>

        {onStayGuest && (
          <div className="mt-4 text-center">
            <button type="button" onClick={onStayGuest} className="text-xs underline opacity-75">
              Continue in local guest mode
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
