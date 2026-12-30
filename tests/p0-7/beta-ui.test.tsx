// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BetaInviteSheet } from "@/components/beta/BetaInviteSheet";
import { BetaOnboardingSheet } from "@/components/beta/BetaOnboardingSheet";
import { BetaFeedbackSheet } from "@/components/beta/BetaFeedbackSheet";
import { BetaLimitBanner } from "@/components/beta/BetaLimitBanner";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

describe("P0.7 Additive Beta UI Components", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("BetaInviteSheet redeems invite code and keeps waitlist consent unchecked by default", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ redeemed: true }), { status: 200 })
    );
    const onRedeemed = vi.fn();

    render(<BetaInviteSheet open={true} onRedeemed={onRedeemed} />);

    const wlBox = screen.getByTestId("waitlist-consent-checkbox") as HTMLInputElement;
    expect(wlBox.checked).toBe(false);

    fireEvent.change(screen.getByTestId("beta-invite-input"), {
      target: { value: "DOK-AB23-CD45" },
    });
    fireEvent.click(screen.getByTestId("beta-redeem-btn"));
    await waitFor(() => expect(onRedeemed).toHaveBeenCalledTimes(1));
  });

  it("BetaOnboardingSheet renders non-lie-detector notice and supports sample try-it & skip", () => {
    const onComplete = vi.fn();
    const onSkip = vi.fn();
    render(<BetaOnboardingSheet open={true} onComplete={onComplete} onSkip={onSkip} />);

    expect(screen.getByText(/Not a lie detector/i)).toBeTruthy();
    fireEvent.click(screen.getByTestId("onboarding-try-sample-btn"));
    expect(onComplete).toHaveBeenCalledWith({ loadSample: true });

    fireEvent.click(screen.getByTestId("onboarding-skip-btn"));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("BetaFeedbackSheet auto-redacts PII before POST and keeps excerpt opt-in unchecked", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ received: true, message: "Thanks!" }), { status: 201 })
    );

    render(
      <BetaFeedbackSheet
        open={true}
        currentRedactedExcerpt="[PERSON_1]: Hello"
        onClose={vi.fn()}
      />
    );

    const optIn = screen.getByTestId("feedback-attach-excerpt-checkbox") as HTMLInputElement;
    expect(optIn.checked).toBe(false);

    fireEvent.change(screen.getByTestId("feedback-message-input"), {
      target: { value: "Contact test@example.com for details about the wrong read." },
    });
    fireEvent.click(screen.getByTestId("feedback-submit-btn"));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const postedBody = String(fetchMock.mock.calls[0][1].body);
    expect(postedBody).not.toContain("test@example.com");
    expect(postedBody).toContain("[EMAIL_1]");
  });

  it("BetaLimitBanner shows friendly limit-reached notice with UTC/IST reset time", () => {
    render(<BetaLimitBanner limitReachedFeature="chat" />);
    const banner = screen.getByTestId("beta-limit-reached-banner");
    expect(banner.textContent).toContain("00:00 UTC (05:30 IST)");
    expect(banner.textContent).toContain("chat");
  });
});
