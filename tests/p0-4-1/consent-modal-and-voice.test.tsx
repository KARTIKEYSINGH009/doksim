// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConsentModal } from "@/components/privacy/ConsentModal";
import { VoiceConsentSheet } from "@/components/privacy/VoiceConsentSheet";
import { CURRENT_CONSENT_VERSIONS } from "@/lib/privacy/consent";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

describe("P0.4.1 ConsentModal & VoiceConsentSheet", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders all 4 granular checkboxes UNCHECKED and links to /privacy and /terms", () => {
    render(
      <ConsentModal
        open={true}
        missing={[]}
        dismissible={true}
        onComplete={vi.fn()}
        onDecline={vi.fn()}
      />
    );

    for (const type of ["account_terms", "ai_processing", "cloud_sync", "voice_live"]) {
      const box = screen.getByTestId(`consent-checkbox-${type}`) as HTMLInputElement;
      expect(box.checked).toBe(false);
    }

    const privacyLink = screen.getByRole("link", { name: /privacy policy/i });
    const termsLink = screen.getByRole("link", { name: /terms of use/i });
    expect(privacyLink.getAttribute("href")).toBe("/privacy");
    expect(termsLink.getAttribute("href")).toBe("/terms");
  });

  it("allows declining optional consents (cloud_sync, voice_live) without blocking submit", async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          consent: {
            consentType: body.consentType,
            version: body.version,
            status: "granted",
            source: body.source,
            grantedAt: new Date().toISOString(),
            withdrawnAt: null,
            updatedAt: new Date().toISOString(),
          },
        }),
        { status: 200 }
      );
    });

    const onComplete = vi.fn();
    render(
      <ConsentModal
        open={true}
        missing={[]}
        dismissible={true}
        onComplete={onComplete}
        onDecline={vi.fn()}
      />
    );

    const submitBtn = screen.getByRole("button", { name: /continue with selected/i }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId("consent-checkbox-account_terms"));
    fireEvent.click(screen.getByTestId("consent-checkbox-ai_processing"));
    expect(submitBtn.disabled).toBe(false);

    fireEvent.click(submitBtn);

    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const postedTypes = fetchMock.mock.calls.map((c) => JSON.parse(String(c[1].body)).consentType);
    expect(postedTypes).toEqual(["account_terms", "ai_processing"]);
  });

  it("handles partial failure on submit without losing already-saved consents", async () => {
    let call = 0;
    fetchMock.mockImplementation(async (_url, init) => {
      call += 1;
      const body = JSON.parse(String(init?.body));
      if (call === 2) {
        return new Response(JSON.stringify({ error: "db_busy" }), { status: 503 });
      }
      return new Response(
        JSON.stringify({
          consent: {
            consentType: body.consentType,
            version: body.version,
            status: "granted",
            source: body.source,
            grantedAt: new Date().toISOString(),
            withdrawnAt: null,
            updatedAt: new Date().toISOString(),
          },
        }),
        { status: 200 }
      );
    });

    const onComplete = vi.fn();
    render(
      <ConsentModal
        open={true}
        missing={[]}
        dismissible={true}
        onComplete={onComplete}
        onDecline={vi.fn()}
      />
    );

    fireEvent.click(screen.getByTestId("consent-checkbox-account_terms"));
    fireEvent.click(screen.getByTestId("consent-checkbox-ai_processing"));
    fireEvent.click(screen.getByRole("button", { name: /continue with selected/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("ai_processing");
    });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("supports decline and Escape key when dismissible", () => {
    const onDecline = vi.fn();
    render(
      <ConsentModal
        open={true}
        missing={[]}
        dismissible={true}
        onComplete={vi.fn()}
        onDecline={onDecline}
      />
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it("VoiceConsentSheet blocks grant until checkbox is ticked and posts voice_live consent", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          consent: {
            consentType: "voice_live",
            version: CURRENT_CONSENT_VERSIONS.voice_live,
            status: "granted",
            source: "voice_panel_sheet",
            grantedAt: new Date().toISOString(),
            withdrawnAt: null,
            updatedAt: new Date().toISOString(),
          },
        }),
        { status: 200 }
      )
    );

    const onGranted = vi.fn();
    render(
      <VoiceConsentSheet open={true} onGranted={onGranted} onDeclined={vi.fn()} />
    );

    const grantBtn = screen.getByTestId("voice-consent-grant-btn") as HTMLButtonElement;
    expect(grantBtn.disabled).toBe(true);

    fireEvent.click(screen.getByTestId("voice-consent-checkbox"));
    expect(grantBtn.disabled).toBe(false);

    fireEvent.click(grantBtn);
    await waitFor(() => expect(onGranted).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).consentType).toBe("voice_live");
  });

  it("VoiceConsentSheet decline invokes onDeclined without posting to server", () => {
    const onDeclined = vi.fn();
    render(
      <VoiceConsentSheet open={true} onGranted={vi.fn()} onDeclined={onDeclined} />
    );

    fireEvent.click(screen.getByRole("button", { name: /not now/i }));
    expect(onDeclined).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
