import { describe, expect, it, beforeEach } from "vitest";
import { getEnv, isEphemeralPrPreview, resetEnvCacheForTests } from "@/lib/env";
import { makeRawEnv } from "./helpers";

describe("P0.1 env validation", () => {
  beforeEach(() => {
    resetEnvCacheForTests();
  });

  it("passes with valid staging configuration", () => {
    const env = getEnv(makeRawEnv());
    expect(env.APP_ENV).toBe("staging");
    expect(env.ALLOWED_ORIGINS).toEqual(["https://doksim-git-staging-demo.vercel.app"]);
    expect(isEphemeralPrPreview(env)).toBe(false);
  });

  it("fails fast when SESSION_SIGNING_SECRET is missing or < 32 chars", () => {
    expect(() =>
      getEnv(makeRawEnv({ SESSION_SIGNING_SECRET: "too-short-secret" }))
    ).toThrow(/SESSION_SIGNING_SECRET/);
  });

  it("fails when VERCEL_ENV=production but APP_ENV=staging", () => {
    expect(() =>
      getEnv(
        makeRawEnv({
          VERCEL_ENV: "production",
          APP_ENV: "staging",
        })
      )
    ).toThrow(/VERCEL_ENV is "production"/);
  });

  it("blocks preview deployments from using the production origin", () => {
    expect(() =>
      getEnv(
        makeRawEnv({
          VERCEL_ENV: "preview",
          APP_ENV: "staging",
          APP_ORIGIN: "https://doksim.vercel.app",
          ALLOWED_ORIGINS: "https://doksim.vercel.app",
        })
      )
    ).toThrow(/must not use production origin/);
  });

  it("identifies non-staging preview branches as ephemeral PR previews", () => {
    const env = getEnv(makeRawEnv({ VERCEL_GIT_COMMIT_REF: "feat/oauth-hardening" }));
    expect(isEphemeralPrPreview(env)).toBe(true);
  });
});
