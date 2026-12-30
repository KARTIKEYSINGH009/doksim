import { describe, expect, it } from "vitest";
import { feedbackSchema, waitlistSchema } from "@/lib/beta/validation";
import { scanIncomingTextForPii } from "@/lib/privacy/pii-check";
import { hashWaitlistEmail } from "@/lib/beta/invite";

describe("P0.7 Feedback & Waitlist Validation", () => {
  it("validates feedback categories, optional rating, and defaults attachRedactedExcerpt to false", () => {
    const parsed = feedbackSchema.parse({
      category: "wrong_read",
      rating: 4,
      message: "Sam missed the sarcasm in the second line.",
    });
    expect(parsed.attachRedactedExcerpt).toBe(false);
    expect(parsed.rating).toBe(4);
  });

  it("catches raw PII in feedback message before storage", () => {
    const scan = scanIncomingTextForPii("My friend rohan@example.com called +91 98765 43210");
    expect(scan.hasPii).toBe(true);
    expect(scan.categories).toEqual(["EMAIL", "PHONE"]);
  });

  it("waitlist requires explicit consent=true (rejects unchecked)", () => {
    const bad = waitlistSchema.safeParse({
      email: "user@example.com",
      consent: false,
    });
    expect(bad.success).toBe(false);

    const ok = waitlistSchema.safeParse({
      email: "user@example.com",
      consent: true,
    });
    expect(ok.success).toBe(true);
  });

  it("waitlist accepts hidden honeypot field cleanly for silent bot drop", () => {
    const bot = waitlistSchema.safeParse({
      email: "bot@example.com",
      consent: true,
      website: "https://spam.example.com",
    });
    expect(bot.success).toBe(true);
    if (bot.success) {
      expect(bot.data.website).toBe("https://spam.example.com");
    }
  });

  it("hashes waitlist email consistently for dedup and self-delete", () => {
    expect(hashWaitlistEmail("User@Example.com", "p")).toBe(
      hashWaitlistEmail("user@example.com", "p")
    );
  });
});
