// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ReviewRedactSheet } from "@/components/privacy/ReviewRedactSheet";
import { REDACTION_VERSION } from "@/lib/privacy/redact";
import { classifyOutgoingText } from "@/lib/privacy/send-gate";
import { executeWithGateRecovery } from "@/lib/privacy/gated-fetch";

describe("P0.4.1 ReviewRedactSheet & Gate Recovery", () => {
  afterEach(() => {
    cleanup();
  });

  it("auto-redacts PII, supports false-positive override, and attaches confirmed payload fields", async () => {
    const onConfirm = vi.fn();
    render(
      <ReviewRedactSheet
        open={true}
        initialText="Mail priya@example.com or Ref 9876543210"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />
    );

    const textarea = screen.getByTestId("review-redact-textarea") as HTMLTextAreaElement;
    expect(textarea.value).toBe("Mail [EMAIL_1] or Ref [PHONE_1]");

    // Toggle false-positive override on the phone token (span_2)
    fireEvent.click(screen.getByTestId("toggle-override-span_2"));
    expect(textarea.value).toBe("Mail [EMAIL_1] or Ref 9876543210");

    fireEvent.click(screen.getByTestId("confirm-redaction-btn"));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));

    const [payload] = onConfirm.mock.calls[0];
    expect(payload.redaction_confirmed).toBe(true);
    expect(payload.redaction_version).toBe(REDACTION_VERSION);
    expect(payload.redaction_overrides).toHaveLength(1);
    expect(payload.redaction_overrides[0].category).toBe("PHONE");
    expect(payload.redaction_overrides[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("cancel sends nothing and calls onCancel to preserve local draft", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ReviewRedactSheet
        open={true}
        initialText="Draft text with test@example.com"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("allows short clean chat messages inline after one-time ack, but opens sheet on PII", () => {
    const clean = classifyOutgoingText("What do you make of that tone?", "chat_message", {
      inlineAcknowledged: true,
    });
    expect(clean.requiresReviewSheet).toBe(false);

    const withPii = classifyOutgoingText("Call me at +91 98765 43210", "chat_message", {
      inlineAcknowledged: true,
    });
    expect(withPii.requiresReviewSheet).toBe(true);
    expect(withPii.detectedCategories).toContain("PHONE");
  });

  it("403 CONSENT_REQUIRED opens consent recovery and retries original request ONCE", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "CONSENT_REQUIRED",
            required: [{ type: "ai_processing", requiredVersion: "2026-12-v1", status: "missing" }],
          }),
          { status: 403 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ reply: "Sam reply" }), { status: 200 }));

    const requestConsentRecovery = vi.fn().mockResolvedValue(true);

    const res = await executeWithGateRecovery({
      initialText: "Hello Sam",
      send,
      gatesEnabled: { consent: true, redaction: true },
      recovery: {
        requestConsentRecovery,
        requestRedactionRecovery: vi.fn(),
      },
    });

    expect(requestConsentRecovery).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(res.response?.status).toBe(200);
    expect(res.retried).toBe(true);
  });

  it("422 PII_DETECTED reopens review sheet with categories only (never echoing PII) and retries once", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: "PII_DETECTED", categories: ["EMAIL", "PAN"], count: 2 }),
          { status: 422 }
        )
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const requestRedactionRecovery = vi.fn().mockResolvedValue({
      text: "Reach [EMAIL_1] with [PAN_1]",
      redaction_confirmed: true,
      redaction_version: REDACTION_VERSION,
      redaction_overrides: [],
    });

    const res = await executeWithGateRecovery({
      initialText: "Raw draft",
      send,
      gatesEnabled: { consent: true, redaction: true },
      recovery: {
        requestConsentRecovery: vi.fn(),
        requestRedactionRecovery,
      },
    });

    expect(requestRedactionRecovery).toHaveBeenCalledTimes(1);
    expect(requestRedactionRecovery.mock.calls[0][0].flaggedCategories).toEqual(["EMAIL", "PAN"]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(res.finalText).toBe("Reach [EMAIL_1] with [PAN_1]");
    expect(res.response?.status).toBe(200);
  });

  it("enforces strict retry-once guard (no infinite loops) and stays inert when gates are OFF", async () => {
    const always403 = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "CONSENT_REQUIRED", required: [] }), { status: 403 })
    );
    const consentCb = vi.fn().mockResolvedValue(true);

    const guarded = await executeWithGateRecovery({
      initialText: "Draft preserved",
      send: always403,
      gatesEnabled: { consent: true, redaction: true },
      recovery: {
        requestConsentRecovery: consentCb,
        requestRedactionRecovery: vi.fn(),
      },
    });
    expect(always403).toHaveBeenCalledTimes(2); // initial + max 1 retry
    expect(guarded.finalText).toBe("Draft preserved");
    expect(guarded.calmError).toBeTruthy();

    // Gates OFF -> zero recovery calls
    const inertSend = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "CONSENT_REQUIRED" }), { status: 403 })
    );
    const inertConsent = vi.fn();
    await executeWithGateRecovery({
      initialText: "Draft",
      send: inertSend,
      gatesEnabled: { consent: false, redaction: false },
      recovery: {
        requestConsentRecovery: inertConsent,
        requestRedactionRecovery: vi.fn(),
      },
    });
    expect(inertConsent).not.toHaveBeenCalled();
  });
});
