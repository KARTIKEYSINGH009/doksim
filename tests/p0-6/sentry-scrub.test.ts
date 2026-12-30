import { describe, expect, it } from "vitest";
import {
  buildSentryInitOptions,
  normalizeUrlPath,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
} from "@/lib/observability/sentry-scrub";

describe("P0.6 Sentry PII & Conversation Scrubber", () => {
  it("scrubs email, Indian phone, PAN, Bearer token, cookies, request body, and conversation text", () => {
    const rawEvent = {
      message: "Chat failed for priya@example.com phone +91 98765 43210 PAN ABCDE1234F",
      user: {
        id: "0123456789abcdef01234567",
        email: "priya@example.com",
        ip_address: "203.0.113.42",
      },
      request: {
        method: "POST",
        url: "https://doksim.vercel.app/api/cases/550e8400-e29b-41d4-a716-446655440000?token=secret123",
        headers: {
          authorization: "Bearer super_secret_jwt_value",
          cookie: "__Host-doksim_session=raw_cookie_val",
          "x-request-id": "req-123",
        },
        data: { prompt: "PRIVATE CONVERSATION TEXT" },
        cookies: { "__Host-doksim_session": "raw_cookie_val" },
      },
      extra: {
        prompt: "PRIVATE CONVERSATION TEXT",
        redactedText: "SHOULD BE STRIPPED",
      },
    };

    const clean = scrubSentryEvent(rawEvent);
    expect(clean).not.toBeNull();
    const serialized = JSON.stringify(clean);

    expect(serialized).not.toContain("priya@example.com");
    expect(serialized).not.toContain("98765");
    expect(serialized).not.toContain("ABCDE1234F");
    expect(serialized).not.toContain("super_secret_jwt_value");
    expect(serialized).not.toContain("raw_cookie_val");
    expect(serialized).not.toContain("PRIVATE CONVERSATION TEXT");
    expect(serialized).not.toContain("SHOULD BE STRIPPED");
    expect(serialized).not.toContain("203.0.113.42");
    expect(clean?.user).toEqual({ id: "0123456789abcdef01234567" });
    expect(clean?.request?.url).toContain("/api/cases/[CASE_ID]");
    expect(clean?.request?.headers?.["x-request-id"]).toBe("req-123");
  });

  it("normalizes UUIDs and redacts sensitive query parameters in URLs", () => {
    const url = normalizeUrlPath(
      "https://doksim.vercel.app/api/cases/550e8400-e29b-41d4-a716-446655440000?code=oauth123&page=2"
    );
    expect(url).toContain("/api/cases/[CASE_ID]");
    expect(url).toContain("code=%5BREDACTED%5D");
    expect(url).toContain("page=2");
  });

  it("drops expected product/noise errors (429, 403 CONSENT_REQUIRED, 422 PII_DETECTED)", () => {
    expect(scrubSentryEvent({ message: "403 CONSENT_REQUIRED" })).toBeNull();
    expect(scrubSentryEvent({ message: "422 PII_DETECTED" })).toBeNull();
    expect(
      scrubSentryEvent({ exception: { values: [{ type: "Error", value: "rate_limited 429" }] } })
    ).toBeNull();
  });

  it("scrubs breadcrumbs and removes raw request/response bodies", () => {
    const crumb = scrubSentryBreadcrumb({
      category: "http",
      message: "POST failed for test@example.com",
      data: {
        url: "https://doksim.vercel.app/api/cases/550e8400-e29b-41d4-a716-446655440000",
        body: "RAW CONVERSATION",
        prompt: "SECRET",
      },
    });
    const str = JSON.stringify(crumb);
    expect(str).not.toContain("test@example.com");
    expect(str).not.toContain("RAW CONVERSATION");
    expect(str).not.toContain("SECRET");
    expect(str).toContain("[CASE_ID]");
  });

  it("disables Sentry cleanly when DSN is absent (local dev + CI)", () => {
    const disabled = buildSentryInitOptions({ dsn: "", runtime: "server" });
    expect(disabled.enabled).toBe(false);
    expect(disabled.dsn).toBeUndefined();
    expect(disabled.sendDefaultPii).toBe(false);
    expect(disabled.replaysSessionSampleRate).toBe(0);
    expect(disabled.profilesSampleRate).toBe(0);
  });

  it("enables Sentry with privacy-safe defaults when DSN is provided", () => {
    const enabled = buildSentryInitOptions({
      dsn: "https://placeholder@o0.ingest.sentry.io/0",
      runtime: "server",
    });
    expect(enabled.enabled).toBe(true);
    expect(enabled.sampleRate).toBe(1.0);
    expect(enabled.tracesSampleRate).toBe(0.05);
    expect(enabled.sendDefaultPii).toBe(false);
  });
});
