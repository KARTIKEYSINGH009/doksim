import { describe, expect, it } from "vitest";
import {
  isValidLuhn,
  redactConversationText,
  REDACTION_VERSION,
} from "@/lib/privacy/redact";
import {
  buildConfirmedTransportPayload,
  confirmRedaction,
  loadExtractedText,
  runAutoRedaction,
  toggleSpanOverride,
  updateDraftText,
} from "@/lib/privacy/redaction-state";

describe("P0.4 On-Device Redaction Pipeline", () => {
  it("redacts emails and preserves token stability across occurrences", () => {
    const input =
      "Email me at rohan.verma@example.org or cc priya@test.in. Again: rohan.verma@example.org.";
    const res = redactConversationText(input);
    expect(res.redactedText).toBe(
      "Email me at [EMAIL_1] or cc [EMAIL_2]. Again: [EMAIL_1]."
    );
    expect(res.countsByCategory.EMAIL).toBe(3);
  });

  it("redacts Indian (+91, 0-prefixed, 10-digit) and international phone formats", () => {
    const input =
      "Call +91 98765 43210, or 9811122233, or US +1 415 555 2671, or (415) 555-0199.";
    const res = redactConversationText(input);
    expect(res.redactedText).not.toContain("98765");
    expect(res.redactedText).not.toContain("9811122233");
    expect(res.redactedText).not.toContain("415");
    expect(res.countsByCategory.PHONE).toBe(4);
  });

  it("redacts Indian UPI IDs without confusing them with standard emails", () => {
    const input = "Pay via UPI rahul.k@okaxis or 9876543210@ybl, receipt to rahul@gmail.com.";
    const res = redactConversationText(input);
    expect(res.redactedText).toBe(
      "Pay via UPI [UPI_1] or [UPI_2], receipt to [EMAIL_1]."
    );
  });

  it("redacts Indian PAN and Aadhaar-like 12-digit numbers", () => {
    const input = "My PAN is ABCDE1234F and Aadhaar is 2345 6789 0123.";
    const res = redactConversationText(input);
    expect(res.redactedText).toBe("My PAN is [PAN_1] and Aadhaar is [AADHAAR_1].");
  });

  it("validates payment cards with Luhn and does NOT redact invalid 16-digit numbers", () => {
    // 4532 0151 1283 0366 is Luhn-valid test number; 4532 0151 1283 0367 is Luhn-invalid
    expect(isValidLuhn("4532015112830366")).toBe(true);
    expect(isValidLuhn("4532015112830367")).toBe(false);

    const validRes = redactConversationText("Card: 4532 0151 1283 0366");
    expect(validRes.redactedText).toBe("Card: [CARD_1]");

    const invalidRes = redactConversationText("Order Ref: 4532015112830367");
    expect(invalidRes.countsByCategory.CARD).toBeUndefined();
    expect(invalidRes.redactedText).toContain("4532015112830367");
  });

  it("redacts URLs, IPv4/IPv6 addresses, and contextual OTP codes", () => {
    const input =
      "Visit https://docs.example.com/private?id=9 from 192.168.1.45 and enter OTP is 482910.";
    const res = redactConversationText(input);
    expect(res.redactedText).toBe(
      "Visit [URL_1] from [IP_1] and enter OTP is [OTP_1]."
    );
  });

  it("detects @handles and speaker names as heuristics while keeping generic labels", () => {
    const input = "Me: Hey @rohan_k\nRohan Sharma: I am on my way.\nSam: Noted.";
    const res = redactConversationText(input);
    expect(res.redactedText).toContain("Me: Hey [PERSON_1]");
    expect(res.redactedText).toContain("[PERSON_2]: I am on my way.");
    expect(res.redactedText).toContain("Sam: Noted.");
    expect(res.spans.every((s) => s.confidence === "heuristic")).toBe(true);
  });

  it("preserves stable tokens across multiple turns using existingTokenMap", () => {
    const turn1 = redactConversationText("Contact a@example.com first.");
    const turn2 = redactConversationText("Then reply to b@example.com and a@example.com.", {
      existingTokenMap: turn1.tokenMap,
    });
    expect(turn1.redactedText).toBe("Contact [EMAIL_1] first.");
    expect(turn2.redactedText).toBe("Then reply to [EMAIL_2] and [EMAIL_1].");
  });

  it("does NOT over-redact normal chat text, years, prices, or quoted dialogue", () => {
    const input =
      'He said "I will meet you in 2026 at 10:30 AM and bring Rs 500 for coffee." Nothing weird about that.';
    const res = redactConversationText(input);
    expect(res.spans).toHaveLength(0);
    expect(res.redactedText).toBe(input);
  });

  it("review-redact state machine blocks transport until explicitly confirmed", async () => {
    const extracted = loadExtractedText("Mail me at test@example.com");
    const auto = runAutoRedaction(extracted);
    expect(auto.stage).toBe("auto_redacted");
    await expect(buildConfirmedTransportPayload(auto)).rejects.toThrow(
      /REDACTION_NOT_CONFIRMED/
    );

    const confirmed = confirmRedaction(auto);
    const payload = await buildConfirmedTransportPayload(confirmed);
    expect(payload.redaction_confirmed).toBe(true);
    expect(payload.redaction_version).toBe(REDACTION_VERSION);
    expect(payload.text).toBe("Mail me at [EMAIL_1]");
  });

  it("editing draft text resets confirmed state back to user_reviewed", async () => {
    const auto = runAutoRedaction(loadExtractedText("Mail me at test@example.com"));
    const confirmed = confirmRedaction(auto);
    const edited = updateDraftText(confirmed, "Mail me at [EMAIL_1] soon.");
    expect(edited.stage).toBe("user_reviewed");
    await expect(buildConfirmedTransportPayload(edited)).rejects.toThrow(
      /REDACTION_NOT_CONFIRMED/
    );
  });

  it("false-positive override un-redacts token locally and emits SHA-256 digest without raw PII", async () => {
    const auto = runAutoRedaction(loadExtractedText("Ref 9876543210 is my order."));
    const spanId = auto.spans[0].id;
    const overridden = toggleSpanOverride(auto, spanId);
    expect(overridden.draftText).toBe("Ref 9876543210 is my order.");
    expect(overridden.stage).toBe("user_reviewed");

    const confirmed = confirmRedaction(overridden);
    const payload = await buildConfirmedTransportPayload(confirmed);
    expect(payload.redaction_overrides).toHaveLength(1);
    expect(payload.redaction_overrides[0].category).toBe("PHONE");
    expect(payload.redaction_overrides[0].sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(payload.redaction_overrides)).not.toContain("9876543210");
  });
});
