"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  ALL_CONSENT_TYPES,
  CONSENT_DESCRIPTORS,
  CURRENT_CONSENT_VERSIONS,
  type ConsentType,
  type StoredConsentState,
} from "@/lib/privacy/consent";

export interface PrivacySettingsPanelProps {
  consents: StoredConsentState[];
  onRefreshConsents: () => Promise<void> | void;
  /** Called after full account deletion so DoksimApp can clear session/local state. */
  onAccountDeleted?: (options: { wipeLocalCases: boolean }) => void;
  betaStatus?: { gateEnabled: boolean; member: boolean; source: string } | null;
}

/**
 * Additive Settings -> Privacy & Data panel.
 * Covers:
 * - Granular consent list (status, version, date) + withdraw with consequence confirmation + re-grant
 * - Export my data (JSON download)
 * - Delete synced data & Delete account (typed confirmation + explicit localStorage keep vs wipe)
 * - Grievance / privacy request form (POST /api/privacy/request + acknowledgement & SLA)
 */
export function PrivacySettingsPanel({
  consents,
  onRefreshConsents,
  onAccountDeleted,
  betaStatus,
}: PrivacySettingsPanelProps) {
  const [confirmWithdrawType, setConfirmWithdrawType] = useState<ConsentType | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [offerSyncHardDelete, setOfferSyncHardDelete] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Export state
  const [exportStatus, setExportStatus] = useState<"idle" | "loading" | "done" | "error">("idle");

  // Delete state
  const [deleteMode, setDeleteMode] = useState<"none" | "sync" | "account">("none");
  const [deleteTyped, setDeleteTyped] = useState("");
  const [wipeLocalCases, setWipeLocalCases] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<string | null>(null);

  // Grievance form state
  const [reqType, setReqType] = useState<
    "grievance" | "access" | "correction" | "erasure" | "withdrawal_help" | "other"
  >("grievance");
  const [reqSummary, setReqSummary] = useState("");
  const [reqReceipt, setReqReceipt] = useState<{
    referenceCode: string;
    acknowledgement: string;
  } | null>(null);
  const [reqError, setReqError] = useState<string | null>(null);

  const byType = new Map(consents.map((c) => [c.consentType, c]));

  const handleGrant = async (type: ConsentType) => {
    setBusyKey(`grant:${type}`);
    setStatusBanner(null);
    try {
      const res = await fetch("/api/privacy/consent", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          consentType: type,
          version: CURRENT_CONSENT_VERSIONS[type],
          source: "privacy_settings",
        }),
      });
      if (!res.ok) {
        setStatusBanner("Could not update permission. Please try again.");
        return;
      }
      setStatusBanner(`Granted ${CONSENT_DESCRIPTORS[type].title}.`);
      await onRefreshConsents();
    } finally {
      setBusyKey(null);
    }
  };

  const handleWithdraw = async (type: ConsentType) => {
    setBusyKey(`withdraw:${type}`);
    setStatusBanner(null);
    try {
      const res = await fetch("/api/privacy/consents/withdraw", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ consentType: type, source: "privacy_settings" }),
      });
      if (!res.ok) {
        setStatusBanner("Could not withdraw permission. Please try again.");
        return;
      }
      const data = (await res.json()) as {
        offerHardDelete?: boolean;
        requiresAccountDeletion?: boolean;
      };
      setConfirmWithdrawType(null);
      if (data.offerHardDelete) {
        setOfferSyncHardDelete(true);
        setStatusBanner("Cloud sync turned off. You can also permanently delete synced cloud copies below.");
      } else if (data.requiresAccountDeletion) {
        setDeleteMode("account");
        setStatusBanner("Account consent withdrawn. Confirm account deletion below to finish.");
      } else {
        setStatusBanner(`Withdrew ${CONSENT_DESCRIPTORS[type].title}.`);
      }
      await onRefreshConsents();
    } finally {
      setBusyKey(null);
    }
  };

  const handleExport = async () => {
    setExportStatus("loading");
    try {
      const res = await fetch("/api/account/export", {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) {
        setExportStatus("error");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const dateStamp = new Date().toISOString().slice(0, 10);
      const a = document.createElement("a");
      a.href = url;
      a.download = `doksim-export-${dateStamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportStatus("done");
    } catch {
      setExportStatus("error");
    }
  };

  const expectedDeletePhrase =
    deleteMode === "account" ? "DELETE ACCOUNT" : "DELETE SYNC";

  const handleExecuteDelete = async () => {
    if (deleteMode === "none" || deleteTyped.trim() !== expectedDeletePhrase) return;
    setBusyKey("delete");
    setDeleteFeedback(null);
    try {
      const res = await fetch(`/api/account/data?scope=${deleteMode}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        setDeleteFeedback("Deletion could not be completed. Please try again.");
        return;
      }
      const data = (await res.json()) as {
        deletedCasesCount?: number;
        accountDeleted?: boolean;
      };
      setDeleteFeedback(
        deleteMode === "account"
          ? "Account and cloud data deleted permanently."
          : `Deleted ${data.deletedCasesCount ?? 0} synced case(s) from the cloud.`
      );
      setDeleteMode("none");
      setDeleteTyped("");
      setOfferSyncHardDelete(false);

      if (data.accountDeleted) {
        onAccountDeleted?.({ wipeLocalCases });
      } else {
        await onRefreshConsents();
      }
    } catch {
      setDeleteFeedback("Network error while deleting data.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setReqError(null);
    setReqReceipt(null);
    setBusyKey("privacy_request");
    try {
      const res = await fetch("/api/privacy/request", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestType: reqType, summary: reqSummary }),
      });
      const data = (await res.json()) as {
        referenceCode?: string;
        acknowledgement?: string;
        error?: string;
        categories?: string[];
        message?: string;
      };
      if (!res.ok) {
        if (res.status === 422 && data.error === "PII_DETECTED") {
          setReqError(
            `Please remove personal details (${(data.categories ?? []).join(", ")}) before submitting.`
          );
        } else {
          setReqError(data.message ?? "Could not submit privacy request.");
        }
        return;
      }
      setReqReceipt({
        referenceCode: data.referenceCode ?? "",
        acknowledgement: data.acknowledgement ?? "Request received.",
      });
      setReqSummary("");
    } catch {
      setReqError("Network error while submitting privacy request.");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section
      aria-label="Privacy and Data Settings"
      className="space-y-6 rounded-[26px] border border-hairline p-4 text-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div>
          <h2 className="text-base font-semibold">Privacy &amp; Data Controls</h2>
          <p className="text-xs opacity-75">
            Manage permissions, export your data, or delete cloud copies anytime.
          </p>
        </div>
        <div className="flex gap-3 text-xs">
          <Link href="/privacy" className="underline">
            Privacy Policy
          </Link>
          <Link href="/terms" className="underline">
            Terms of Use
          </Link>
        </div>
      </header>

      {betaStatus?.gateEnabled && (
        <div className="flex items-center justify-between rounded-[20px] border border-hairline bg-surface-muted px-3 py-2 text-xs">
          <span>Closed beta status</span>
          <span className="font-medium">
            {betaStatus.member ? `Active (${betaStatus.source})` : "Invite required"}
          </span>
        </div>
      )}

      {statusBanner && (
        <div
          role="status"
          className="rounded-[20px] border border-hairline bg-surface-muted p-2.5 text-xs"
        >
          {statusBanner}
        </div>
      )}

      {/* 1. Granular Consents */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wide opacity-75">
          Permissions
        </h3>
        {ALL_CONSENT_TYPES.map((type) => {
          const desc = CONSENT_DESCRIPTORS[type];
          const rec = byType.get(type);
          const isGranted = rec?.status === "granted";
          const dateLabel = rec?.grantedAt || rec?.withdrawnAt || rec?.updatedAt;

          return (
            <div
              key={type}
              data-testid={`settings-consent-${type}`}
              className="rounded-[20px] border border-hairline p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-medium">{desc.title}</p>
                  <p className="text-[11px] opacity-70">
                    Status: <strong>{rec ? rec.status : "not granted"}</strong> · v
                    {rec?.version ?? desc.version}
                    {dateLabel ? ` · ${dateLabel.slice(0, 10)}` : ""}
                  </p>
                </div>
                <div>
                  {isGranted ? (
                    <button
                      type="button"
                      data-testid={`withdraw-btn-${type}`}
                      disabled={busyKey !== null}
                      onClick={() => setConfirmWithdrawType(type)}
                      className="rounded-[14px] border border-accent px-2.5 py-1 text-xs text-accent"
                    >
                      Withdraw
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`grant-btn-${type}`}
                      disabled={busyKey !== null}
                      onClick={() => handleGrant(type)}
                      className="rounded-pill border border-hairline bg-surface px-3.5 py-1.5 text-xs font-medium"
                    >
                      Grant
                    </button>
                  )}
                </div>
              </div>

              {confirmWithdrawType === type && (
                <div className="mt-2 rounded-[14px] bg-accent-tint p-2.5 text-xs">
                  <p className="font-medium">Consequence of withdrawing:</p>
                  <p className="mt-0.5 opacity-90">{desc.withdrawalEffect}</p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      data-testid={`confirm-withdraw-${type}`}
                      disabled={busyKey !== null}
                      onClick={() => handleWithdraw(type)}
                      className="rounded-[14px] bg-accent px-3 py-1.5 text-[var(--on-accent)] rounded-pill"
                    >
                      Confirm withdraw
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmWithdrawType(null)}
                      className="rounded-[14px] border px-2.5 py-1"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 2. Export & Delete Controls */}
      <div className="space-y-3 border-t pt-4">
        <h3 className="text-xs font-semibold uppercase tracking-wide opacity-75">
          Your Data
        </h3>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="export-data-btn"
            disabled={exportStatus === "loading"}
            onClick={handleExport}
            className="rounded-[20px] border border-hairline px-3 py-1.5 text-xs font-medium"
          >
            {exportStatus === "loading" ? "Exporting..." : "Export my data (JSON)"}
          </button>

          <button
            type="button"
            data-testid="open-delete-sync-btn"
            onClick={() => {
              setDeleteMode("sync");
              setDeleteTyped("");
            }}
            className="rounded-[20px] border border-brass px-3 py-1.5 text-xs font-medium"
          >
            {offerSyncHardDelete ? "Hard-delete synced cloud cases now" : "Delete synced data"}
          </button>

          <button
            type="button"
            data-testid="open-delete-account-btn"
            onClick={() => {
              setDeleteMode("account");
              setDeleteTyped("");
            }}
            className="rounded-[20px] border border-accent px-3 py-1.5 text-xs font-medium text-accent"
          >
            Delete account
          </button>
        </div>

        {exportStatus === "done" && (
          <p className="text-xs text-ink-secondary">
            Export downloaded (doksim-export JSON).
          </p>
        )}
        {exportStatus === "error" && (
          <p className="text-xs text-accent">
            Could not export data right now. Please try again.
          </p>
        )}

        {deleteMode !== "none" && (
          <div
            data-testid="delete-confirmation-box"
            className="rounded-[20px] border border-accent bg-accent-tint p-3 text-xs"
          >
            <p className="font-semibold">
              {deleteMode === "account"
                ? "Permanently delete your Doksim account & all cloud data"
                : "Permanently delete all synced cloud cases"}
            </p>
            <p className="mt-1 opacity-85">
              Type <code>{expectedDeletePhrase}</code> to confirm. This cannot be undone.
            </p>

            {deleteMode === "account" && (
              <label className="mt-2 flex items-center gap-2">
                <input
                  type="checkbox"
                  data-testid="wipe-local-cases-checkbox"
                  checked={wipeLocalCases}
                  onChange={(e) => setWipeLocalCases(e.target.checked)}
                />
                <span>
                  Also wipe local cases saved in this browser&apos;s localStorage (unchecked = keep local copies on this device)
                </span>
              </label>
            )}

            <input
              type="text"
              data-testid="delete-confirm-input"
              value={deleteTyped}
              onChange={(e) => setDeleteTyped(e.target.value)}
              placeholder={expectedDeletePhrase}
              className="mt-2 w-full rounded-[14px] border border-hairline bg-surface px-2.5 py-1.5 text-xs"
            />
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                data-testid="execute-delete-btn"
                disabled={deleteTyped.trim() !== expectedDeletePhrase || busyKey !== null}
                onClick={handleExecuteDelete}
                className="rounded-[14px] bg-accent px-4 py-2 text-[var(--on-accent)] rounded-pill disabled:opacity-40"
              >
                Confirm permanent delete
              </button>
              <button
                type="button"
                onClick={() => setDeleteMode("none")}
                className="rounded-[14px] border px-3 py-1.5"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {deleteFeedback && (
          <p role="status" className="text-xs font-medium">
            {deleteFeedback}
          </p>
        )}
      </div>

      {/* 3. Grievance / Privacy Request Form */}
      <form onSubmit={handleSubmitRequest} className="space-y-2.5 border-t pt-4">
        <h3 className="text-xs font-semibold uppercase tracking-wide opacity-75">
          Grievance or Privacy Request (DPDP / GDPR)
        </h3>
        <p className="text-xs opacity-75">
          Do not paste conversations or personal IDs here. We acknowledge within 48 hours and aim to resolve within 30 days.
        </p>

        <select
          aria-label="Request type"
          value={reqType}
          onChange={(e) => setReqType(e.target.value as typeof reqType)}
          className="rounded-[14px] border border-hairline bg-surface px-2.5 py-1.5 text-xs"
        >
          <option value="grievance">Grievance / Complaint</option>
          <option value="access">Data Access Question</option>
          <option value="correction">Data Correction</option>
          <option value="erasure">Erasure Assistance</option>
          <option value="withdrawal_help">Consent Withdrawal Help</option>
          <option value="other">Other</option>
        </select>

        <textarea
          data-testid="grievance-summary-input"
          value={reqSummary}
          onChange={(e) => setReqSummary(e.target.value)}
          maxLength={1000}
          rows={3}
          placeholder="Briefly describe your privacy request (no personal details or conversations)..."
          className="w-full rounded-[14px] border border-hairline bg-surface p-2 text-xs"
        />

        {reqError && (
          <p role="alert" className="text-xs text-accent">
            {reqError}
          </p>
        )}

        {reqReceipt && (
          <div
            role="status"
            data-testid="grievance-receipt"
            className="rounded-[14px] border border-brass bg-brass-tint p-2.5 text-xs text-ink"
          >
            <p className="font-semibold">Reference: {reqReceipt.referenceCode}</p>
            <p className="mt-0.5">{reqReceipt.acknowledgement}</p>
          </div>
        )}

        <button
          type="submit"
          data-testid="submit-grievance-btn"
          disabled={reqSummary.trim().length < 5 || busyKey !== null}
          className="rounded-[20px] bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
        >
          Submit privacy request
        </button>
      </form>
    </section>
  );
}
