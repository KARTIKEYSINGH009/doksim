import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  buildGoogleRedirectUri,
  computePkceChallenge,
  createOAuthTransaction,
  getOAuthTxCookieName,
  sanitizeNextPath,
} from "@/lib/auth/oauth";
import { resetEnvCacheForTests } from "@/lib/env";
import { makeRawEnv, makeTestEnv } from "./helpers";

describe("P0.1 OAuth state, PKCE, redirect allowlist & callback replay protection", () => {
  beforeEach(() => {
    resetEnvCacheForTests();
    vi.unstubAllEnvs();
    const raw = makeRawEnv();
    for (const [k, v] of Object.entries(raw)) {
      if (v !== undefined) vi.stubEnv(k, v);
    }
  });

  it("blocks open-redirect attempts and allows only relative app paths", () => {
    expect(sanitizeNextPath("//evil.com")).toBe("/");
    expect(sanitizeNextPath("https://evil.com/phish")).toBe("/");
    expect(sanitizeNextPath("/\evil.com")).toBe("/");
    expect(sanitizeNextPath("javascript:alert(1)")).toBe("/");
    expect(sanitizeNextPath("/unknown-route")).toBe("/");
    expect(sanitizeNextPath("/desk")).toBe("/desk");
    expect(sanitizeNextPath("/case/abc123?tab=dossier")).toBe("/case/abc123?tab=dossier");
  });

  it("derives redirect_uri strictly from APP_ORIGIN", () => {
    const env = makeTestEnv();
    expect(buildGoogleRedirectUri(env)).toBe(
      "https://doksim-git-staging-demo.vercel.app/api/auth/callback/google"
    );
  });

  it("generates S256 PKCE challenge and minimal openid email profile scope", async () => {
    const env = makeTestEnv();
    const { tx, authorizeUrl } = await createOAuthTransaction("/desk", env);
    const url = new URL(authorizeUrl);

    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(
      computePkceChallenge(tx.code_verifier)
    );
    expect(url.searchParams.get("state")).toBe(tx.state);
    expect(url.searchParams.get("nonce")).toBe(tx.nonce);
  });

  it("returns 400 and clears transaction cookie on state mismatch or replay", async () => {
    const { GET: callbackGet } = await import("@/app/api/auth/callback/google/route");
    const env = makeTestEnv();
    const { signedCookieValue } = await createOAuthTransaction("/desk", env);
    const txCookieName = getOAuthTxCookieName(env);

    // Mismatched state
    const badStateReq = new NextRequest(
      "https://doksim-git-staging-demo.vercel.app/api/auth/callback/google?code=fake-code&state=wrong-state",
      {
        headers: {
          cookie: `${txCookieName}=${signedCookieValue}`,
        },
      }
    );

    const res = await callbackGet(badStateReq);
    expect(res.status).toBe(400);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${txCookieName}=;`);
    expect(setCookie).toContain("Max-Age=0");

    // Replayed callback with no transaction cookie (already cleared)
    const replayReq = new NextRequest(
      "https://doksim-git-staging-demo.vercel.app/api/auth/callback/google?code=fake-code&state=any"
    );
    const replayRes = await callbackGet(replayReq);
    expect(replayRes.status).toBe(400);
  });
});
