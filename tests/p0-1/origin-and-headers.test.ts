import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  assertJsonContentType,
  assertSameOrigin,
  OriginForbiddenError,
  UnsupportedMediaTypeError,
} from "@/lib/security/origin";
import { buildSecurityHeaders } from "@/lib/security/headers";
import { resetEnvCacheForTests } from "@/lib/env";
import { makeRawEnv, makeTestEnv } from "./helpers";

describe("P0.1 CSRF origin checks, JSON enforcement, logout & security headers", () => {
  beforeEach(() => {
    resetEnvCacheForTests();
    vi.unstubAllEnvs();
    const raw = makeRawEnv();
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined) vi.stubEnv(k, v);
    }
  });

  it("blocks wrong-origin and missing-origin POSTs with 403", () => {
    const env = makeTestEnv();

    const evilReq = new NextRequest(
      "https://doksim-git-staging-demo.vercel.app/api/auth/logout",
      {
        method: "POST",
        headers: { origin: "https://evil.com" },
      }
    );
    expect(() => assertSameOrigin(evilReq, env)).toThrow(OriginForbiddenError);

    const missingOriginReq = new NextRequest(
      "https://doksim-git-staging-demo.vercel.app/api/auth/logout",
      { method: "POST" }
    );
    expect(() => assertSameOrigin(missingOriginReq, env)).toThrow(
      OriginForbiddenError
    );

    const validReq = new NextRequest(
      "https://doksim-git-staging-demo.vercel.app/api/auth/logout",
      {
        method: "POST",
        headers: { origin: "https://doksim-git-staging-demo.vercel.app" },
      }
    );
    expect(() => assertSameOrigin(validReq, env)).not.toThrow();
  });

  it("rejects non-JSON Content-Type with 415", () => {
    const badCtReq = new NextRequest("https://doksim-git-staging-demo.vercel.app/api/chat", {
      method: "POST",
      headers: { "content-type": "text/plain" },
    });
    expect(() => assertJsonContentType(badCtReq)).toThrow(UnsupportedMediaTypeError);

    const okCtReq = new NextRequest("https://doksim-git-staging-demo.vercel.app/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
    });
    expect(() => assertJsonContentType(okCtReq)).not.toThrow();
  });

  it("enforces POST-only same-origin logout (204) and rejects GET (405)", async () => {
    const { POST: logoutPost, GET: logoutGet } = await import(
      "@/app/api/auth/logout/route"
    );

    const getRes = await logoutGet();
    expect(getRes.status).toBe(405);

    const badOriginPost = new NextRequest(
      "https://doksim-git-staging-demo.vercel.app/api/auth/logout",
      { method: "POST", headers: { origin: "https://evil.com" } }
    );
    expect((await logoutPost(badOriginPost)).status).toBe(403);

    const okPost = new NextRequest(
      "https://doksim-git-staging-demo.vercel.app/api/auth/logout",
      {
        method: "POST",
        headers: { origin: "https://doksim-git-staging-demo.vercel.app" },
      }
    );
    const okRes = await logoutPost(okPost);
    expect(okRes.status).toBe(204);
    expect(okRes.headers.get("set-cookie")).toContain("__Host-doksim_session=;");
    expect(okRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("builds required security headers with Report-Only vs Enforced CSP and microphone=(self)", () => {
    const reportOnly = buildSecurityHeaders({ cspMode: "report-only", isHttps: true });
    const roMap = Object.fromEntries(reportOnly.map((h) => [h.key, h.value]));

    expect(roMap["Content-Security-Policy-Report-Only"]).toContain("wasm-unsafe-eval");
    expect(roMap["Content-Security-Policy-Report-Only"]).toContain(
      "wss://generativelanguage.googleapis.com"
    );
    expect(roMap["Permissions-Policy"]).toContain("microphone=(self)");
    expect(roMap["Strict-Transport-Security"]).toContain("max-age=31536000");
    expect(roMap["X-Content-Type-Options"]).toBe("nosniff");
    expect(roMap["X-Frame-Options"]).toBe("DENY");

    const enforced = buildSecurityHeaders({ cspMode: "enforce", isHttps: true });
    expect(enforced.some((h) => h.key === "Content-Security-Policy")).toBe(true);
  });
});
