import { describe, expect, it } from "vitest";
import {
  createSafeAuditMetadata,
  scrubLogObject,
  scrubLogText,
} from "@/lib/privacy/log-scrub";

describe("P0.4 Logging & Telemetry Hygiene", () => {
  it("scrubs emails, Indian phones, PAN, Aadhaar, and UPI from log strings", () => {
    const raw =
      "User priya@example.com phone +91 98765 43210 PAN ABCDE1234F Aadhaar 2345 6789 0123 UPI user@okaxis";
    const clean = scrubLogText(raw);
    expect(clean).not.toContain("priya@example.com");
    expect(clean).not.toContain("98765");
    expect(clean).not.toContain("ABCDE1234F");
    expect(clean).not.toContain("2345 6789 0123");
    expect(clean).not.toContain("user@okaxis");
    expect(clean).toContain("[REDACTED_EMAIL]");
    expect(clean).toContain("[REDACTED_PAN]");
  });

  it("scrubs Bearer tokens, JWTs, and Groq/Gemini API keys", () => {
    const raw =
      "Authorization: Bearer super_secret_token_123 key=gsk_1234567890abcdef1234567890 gemini=AIzaSyA1234567890abcdefghijklmno";
    const clean = scrubLogText(raw);
    expect(clean).not.toContain("super_secret_token_123");
    expect(clean).not.toContain("gsk_1234567890");
    expect(clean).not.toContain("AIzaSyA1234567890");
    expect(clean).toContain("[REDACTED_TOKEN]");
    expect(clean).toContain("[REDACTED_API_KEY]");
  });

  it("strips banned conversation, prompt, and auth keys from nested objects", () => {
    const clean = scrubLogObject({
      route: "/api/chat",
      prompt: "Private conversation text",
      messages: [{ role: "user", content: "Secret" }],
      redactedText: "Should never be logged",
      headers: {
        authorization: "Bearer xyz",
        cookie: "__Host-doksim_session=abc",
      },
      err: new Error("Failed for test@example.com"),
    }) as Record<string, unknown>;

    expect(clean.prompt).toBe("[STRIPPED]");
    expect(clean.messages).toBe("[STRIPPED]");
    expect(clean.redactedText).toBe("[STRIPPED]");
    expect((clean.headers as Record<string, unknown>).authorization).toBe("[STRIPPED]");
    expect((clean.headers as Record<string, unknown>).cookie).toBe("[STRIPPED]");
    expect((clean.err as { message: string }).message).toContain("[REDACTED_EMAIL]");
  });

  it("createSafeAuditMetadata keeps only whitelisted counts, categories, and versions", () => {
    const meta = createSafeAuditMetadata({
      consentType: "ai_processing",
      version: "2026-12-v1",
      categories: ["EMAIL", "PHONE"],
      count: 2,
      rawText: "MUST BE DROPPED",
      email: "user@example.com",
    });

    expect(meta).toEqual({
      consentType: "ai_processing",
      version: "2026-12-v1",
      categories: ["EMAIL", "PHONE"],
      count: 2,
    });
  });
});
