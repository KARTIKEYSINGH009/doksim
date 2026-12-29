// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PrivacySettingsPanel } from "@/components/privacy/PrivacySettingsPanel";
import type { StoredConsentState } from "@/lib/privacy/consent";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const SAMPLE_CONSENTS: StoredConsentState[] = [
  {
    consentType: "account_terms",
    version: "2026-12-v1",
    status: "granted",
    source: "signin_modal",
    grantedAt: "2026-12-29T10:00:00.000Z",
    withdrawnAt: null,
    updatedAt: "2026-12-29T10:00:00.000Z",
  },
  {
    consentType: "ai_processing",
    version: "2026-12-v1",
    status: "granted",
    source: "signin_modal",
    grantedAt: "2026-12-29T10:00:00.000Z",
    withdrawnAt: null,
    updatedAt: "2026-12-29T10:00:00.000Z",
  },
  {
    consentType: "cloud_sync",
    version: "2026-12-v1",
    status: "granted",
    source: "privacy_settings",
    grantedAt: "2026-12-29T10:00:00.000Z",
    withdrawnAt: null,
    updatedAt: "2026-12-29T10:00:00.000Z",
  },
];

describe("P0.4.1 PrivacySettingsPanel", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    URL.createObjectURL = vi.fn(() => "blob:mock-url");
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("withdraws cloud_sync with consequence confirmation and offers hard delete", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ offerHardDelete: true, requiresAccountDeletion: false }), {
        status: 200,
      })
    );
    const onRefresh = vi.fn();

    render(
      <PrivacySettingsPanel
        consents={SAMPLE_CONSENTS}
        onRefreshConsents={onRefresh}
      />
    );

    fireEvent.click(screen.getByTestId("withdraw-btn-cloud_sync"));
    expect(screen.getByText(/Consequence of withdrawing/i)).toBeTruthy();

    fireEvent.click(screen.getByTestId("confirm-withdraw-cloud_sync"));
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status").textContent).toContain("permanently delete synced cloud copies");
  });

  it("exports user data JSON from /api/account/export", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ schemaVersion: "doksim-export-v2" }), { status: 200 })
    );

    render(
      <PrivacySettingsPanel consents={SAMPLE_CONSENTS} onRefreshConsents={vi.fn()} />
    );

    fireEvent.click(screen.getByTestId("export-data-btn"));
    await waitFor(() => {
      expect(screen.getByText(/Export downloaded/i)).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/account/export",
      expect.objectContaining({ method: "GET" })
    );
  });

  it("requires typed confirmation for account deletion and honors explicit localStorage keep-vs-wipe choice", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ deleted: true, accountDeleted: true, deletedCasesCount: 2 }), {
        status: 200,
      })
    );
    const onAccountDeleted = vi.fn();

    render(
      <PrivacySettingsPanel
        consents={SAMPLE_CONSENTS}
        onRefreshConsents={vi.fn()}
        onAccountDeleted={onAccountDeleted}
      />
    );

    fireEvent.click(screen.getByTestId("open-delete-account-btn"));
    const confirmBtn = screen.getByTestId("execute-delete-btn") as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);

    // Local wipe defaults to unchecked (keep local copies)
    const wipeBox = screen.getByTestId("wipe-local-cases-checkbox") as HTMLInputElement;
    expect(wipeBox.checked).toBe(false);
    fireEvent.click(wipeBox);

    fireEvent.change(screen.getByTestId("delete-confirm-input"), {
      target: { value: "DELETE ACCOUNT" },
    });
    expect(confirmBtn.disabled).toBe(false);

    fireEvent.click(confirmBtn);
    await waitFor(() =>
      expect(onAccountDeleted).toHaveBeenCalledWith({ wipeLocalCases: true })
    );
  });

  it("submits grievance request and displays reference code + SLA acknowledgement", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          referenceCode: "DOK-PR-20261230-ABC123",
          acknowledgement: "We acknowledge within 48 hours and aim to resolve within 30 days.",
        }),
        { status: 201 }
      )
    );

    render(
      <PrivacySettingsPanel consents={SAMPLE_CONSENTS} onRefreshConsents={vi.fn()} />
    );

    fireEvent.change(screen.getByTestId("grievance-summary-input"), {
      target: { value: "Please clarify retention of my audit records." },
    });
    fireEvent.click(screen.getByTestId("submit-grievance-btn"));

    await waitFor(() => {
      const receipt = screen.getByTestId("grievance-receipt");
      expect(receipt.textContent).toContain("DOK-PR-20261230-ABC123");
      expect(receipt.textContent).toContain("48 hours");
    });
  });
});
