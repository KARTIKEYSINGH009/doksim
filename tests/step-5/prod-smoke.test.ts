import { describe, expect, it } from "vitest";
import { runProdSmoke } from "../../scripts/prod-smoke";

function makeMockFetch(overrides: {
  healthStatus?: number;
  omitCsp?: boolean;
  poweredBy?: boolean;
  gateEnabled?: boolean;
  chatStatus?: number;
  privacyStatus?: number;
} = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const headers = new Headers({
      "strict-transport-security": "max-age=63072000",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "strict-origin-when-cross-origin",
      ...(overrides.omitCsp ? {} : { "content-security-policy": "default-src 'self'" }),
      ...(overrides.poweredBy ? { "x-powered-by": "Next.js" } : {}),
    });

    if (url.includes("/api/health")) {
      return new Response(JSON.stringify({ ok: (overrides.healthStatus ?? 200) === 200 }), {
        status: overrides.healthStatus ?? 200,
        headers,
      });
    }
    if (url.includes("/api/beta/status")) {
      return new Response(JSON.stringify({ gateEnabled: overrides.gateEnabled ?? true }), {
        status: 200,
        headers,
      });
    }
    if (url.includes("/api/chat")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: overrides.chatStatus ?? 401,
        headers,
      });
    }
    if (url.includes("/privacy")) {
      return new Response("ok", { status: overrides.privacyStatus ?? 200, headers });
    }
    return new Response("ok", { status: 200, headers });
  }) as typeof fetch;
}

describe("Step 5 Production Smoke Verifier (always-on)", () => {
  it("1. passes when health, headers, beta flag, 401 chat guard, and legal pages are green", async () => {
    const res = await runProdSmoke({
      baseUrl: "https://doksim.vercel.app",
      expectBeta: true,
      fetchImpl: makeMockFetch({ gateEnabled: true }),
    });
    expect(res.ok).toBe(true);
    expect(res.checks).toHaveLength(5);
  });

  it("2. fails when /api/health?deep=1 returns 503", async () => {
    const res = await runProdSmoke({
      baseUrl: "https://doksim.vercel.app",
      fetchImpl: makeMockFetch({ healthStatus: 503 }),
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.name === "health.deep")?.ok).toBe(false);
  });

  it("3. fails when CSP header is missing or x-powered-by leaks", async () => {
    const r1 = await runProdSmoke({
      baseUrl: "https://doksim.vercel.app",
      fetchImpl: makeMockFetch({ omitCsp: true }),
    });
    expect(r1.checks.find((c) => c.name === "headers.security")?.ok).toBe(false);

    const r2 = await runProdSmoke({
      baseUrl: "https://doksim.vercel.app",
      fetchImpl: makeMockFetch({ poweredBy: true }),
    });
    expect(r2.checks.find((c) => c.name === "headers.security")?.ok).toBe(false);
  });

  it("4. fails when beta gateEnabled mismatches --expect-beta", async () => {
    const res = await runProdSmoke({
      baseUrl: "https://doksim.vercel.app",
      expectBeta: true,
      fetchImpl: makeMockFetch({ gateEnabled: false }),
    });
    expect(res.checks.find((c) => c.name === "beta.status")?.ok).toBe(false);
  });

  it("5. fails if unauthenticated /api/chat does not return 401", async () => {
    const res = await runProdSmoke({
      baseUrl: "https://doksim.vercel.app",
      fetchImpl: makeMockFetch({ chatStatus: 200 }),
    });
    expect(res.checks.find((c) => c.name === "auth.chat_401")?.ok).toBe(false);
  });

  it("6. fails if /privacy page is not 200", async () => {
    const res = await runProdSmoke({
      baseUrl: "https://doksim.vercel.app",
      fetchImpl: makeMockFetch({ privacyStatus: 404 }),
    });
    expect(res.checks.find((c) => c.name === "legal.pages")?.ok).toBe(false);
  });
});
