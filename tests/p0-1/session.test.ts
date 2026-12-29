import { describe, expect, it } from "vitest";
import {
  buildSessionCookieOptions,
  createSessionToken,
  getSessionCookieName,
  SESSION_ABSOLUTE_TTL_SEC,
  SESSION_ROLLING_TTL_SEC,
  shouldRefreshSession,
  verifySessionToken,
} from "@/lib/auth/session";
import { makeTestEnv, TEST_PREVIOUS_SECRET, TEST_SIGNING_SECRET } from "./helpers";

const SAMPLE_USER = {
  sub: "google-sub-123456",
  email: "tester@example.com",
  name: "Test User",
};

describe("P0.1 session signing, cookie flags & expiry", () => {
  it("creates and verifies a valid HS256 session token", async () => {
    const env = makeTestEnv();
    const now = 1_750_000_000;
    const { token } = await createSessionToken(SAMPLE_USER, { nowSec: now, env });
    const verified = await verifySessionToken(token, { nowSec: now + 60, env });

    expect(verified).not.toBeNull();
    expect(verified?.sub).toBe(SAMPLE_USER.sub);
    expect(verified?.ver).toBe(1);
    expect(verified?.abs_exp).toBe(now + SESSION_ABSOLUTE_TTL_SEC);
  });

  it("rejects a tampered session cookie (returns null -> 401)", async () => {
    const env = makeTestEnv();
    const { token } = await createSessionToken(SAMPLE_USER, { env });
    const parts = token.split(".");
    // Flip a character in the payload segment
    const tamperedPayload =
      (parts[1]![0] === "A" ? "B" : "A") + parts[1]!.slice(1);
    const tampered = `${parts[0]}.${tamperedPayload}.${parts[2]}`;

    const verified = await verifySessionToken(tampered, { env });
    expect(verified).toBeNull();
  });

  it("rejects expired rolling exp and expired abs_exp", async () => {
    const env = makeTestEnv();
    const now = 1_750_000_000;
    const { token } = await createSessionToken(SAMPLE_USER, { nowSec: now, env });

    // Past 7-day rolling expiry
    expect(
      await verifySessionToken(token, {
        nowSec: now + SESSION_ROLLING_TTL_SEC + 120,
        env,
      })
    ).toBeNull();

    // Token with abs_exp already elapsed
    const shortAbs = await createSessionToken(SAMPLE_USER, {
      nowSec: now,
      absExp: now + 300,
      env,
    });
    expect(
      await verifySessionToken(shortAbs.token, { nowSec: now + 301, env })
    ).toBeNull();
  });

  it("rejects tokens below SESSION_MIN_VERSION", async () => {
    const envV1 = makeTestEnv({ SESSION_MIN_VERSION: 1 });
    const envV2 = makeTestEnv({ SESSION_MIN_VERSION: 2 });
    const { token } = await createSessionToken(SAMPLE_USER, {
      version: 1,
      env: envV1,
    });

    expect(await verifySessionToken(token, { env: envV2 })).toBeNull();
  });

  it("supports zero-downtime dual-secret rotation via SESSION_SIGNING_SECRET_PREVIOUS", async () => {
    const oldEnv = makeTestEnv({ SESSION_SIGNING_SECRET: TEST_PREVIOUS_SECRET });
    const rotatedEnv = makeTestEnv({
      SESSION_SIGNING_SECRET: TEST_SIGNING_SECRET,
      SESSION_SIGNING_SECRET_PREVIOUS: TEST_PREVIOUS_SECRET,
    });

    const { token } = await createSessionToken(SAMPLE_USER, { env: oldEnv });
    const verified = await verifySessionToken(token, { env: rotatedEnv });
    expect(verified?.sub).toBe(SAMPLE_USER.sub);
  });

  it("uses __Host- prefix + Secure on HTTPS and plain name on HTTP localhost", () => {
    const httpsEnv = makeTestEnv();
    expect(getSessionCookieName(httpsEnv)).toBe("__Host-doksim_session");
    expect(buildSessionCookieOptions(604800, httpsEnv)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 604800,
    });

    const localEnv = makeTestEnv({
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost:3000",
      ALLOWED_ORIGINS: ["http://localhost:3000"],
    });
    expect(getSessionCookieName(localEnv)).toBe("doksim_session");
    expect(buildSessionCookieOptions(604800, localEnv).secure).toBe(false);
  });

  it("flags session for rolling refresh when < 3.5 days remain", async () => {
    const env = makeTestEnv();
    const now = 1_750_000_000;
    const { data } = await createSessionToken(SAMPLE_USER, { nowSec: now, env });

    expect(shouldRefreshSession(data, now + 60)).toBe(false);
    expect(shouldRefreshSession(data, now + 4 * 24 * 60 * 60)).toBe(true);
  });
});
