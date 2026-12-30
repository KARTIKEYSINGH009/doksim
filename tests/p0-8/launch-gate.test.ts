import { describe, expect, it } from "vitest";
import {
  checkEnvPresence,
  checkFlagSafety,
  checkHealthPayload,
  checkSecurityHeaders,
  evaluateLaunchReport,
  formatReportMarkdown,
} from "../../scripts/launch-gate";

const FULL_ENV: Record<string, string> = {
  GOOGLE_CLIENT_ID: "cid_placeholder_1234567890",
  GOOGLE_CLIENT_SECRET: "csec_placeholder_1234567890",
  SESSION_SIGNING_SECRET: "sess_secret_placeholder_1234567890",
  GROQ_API_KEY: "gsk_placeholder_1234567890",
  GEMINI_API_KEY: "ai_placeholder_1234567890",
  UPSTASH_REDIS_REST_URL: "https://redis.example.upstash.io",
  UPSTASH_REDIS_REST_TOKEN: "tok_placeholder_1234567890",
  DATABASE_URL: "postgresql://doksim_app:pass@host/neondb",
  BETA_INVITE_PEPPER: "pepper_independent_placeholder_abcdef0123456789",
};

describe("P0.8 Launch Gate Runner (always-on unit tests)", () => {
  it("1. checkEnvPresence passes when all required vars are set and NEVER leaks values", () => {
    const res = checkEnvPresence(FULL_ENV, "staging");
    expect(res.every((r) => r.status === "PASS")).toBe(true);
    const combined = JSON.stringify(res);
    expect(combined).not.toContain("csec_placeholder");
    expect(combined).not.toContain(FULL_ENV.BETA_INVITE_PEPPER);
    expect(combined).toContain("PRESENT(len=");
  });

  it("2. accepts legacy AUTH_SECRET alias for SESSION_SIGNING_SECRET", () => {
    const env = { ...FULL_ENV };
    delete env.SESSION_SIGNING_SECRET;
    env.AUTH_SECRET = "legacy_auth_secret_1234567890";
    const res = checkEnvPresence(env, "staging");
    expect(res[0].status).toBe("PASS");
  });

  it("3. fails when BETA_INVITE_PEPPER reuses AUTH_SECRET or SESSION_SIGNING_SECRET", () => {
    const env = { ...FULL_ENV, BETA_INVITE_PEPPER: FULL_ENV.SESSION_SIGNING_SECRET };
    const res = checkEnvPresence(env, "staging");
    const pepperCheck = res.find((r) => r.id === "env.pepper_independent");
    expect(pepperCheck?.status).toBe("FAIL");
  });

  it("4. fails missing env vars in staging/prod mode but skips in local mode", () => {
    const localRes = checkEnvPresence({}, "local");
    const stagingRes = checkEnvPresence({}, "staging");
    expect(localRes[0].status).toBe("SKIP");
    expect(stagingRes[0].status).toBe("FAIL");
  });

  it("5. checkFlagSafety blocks SYNC_ENABLED=true when RLS proof is unsigned", () => {
    const res = checkFlagSafety({ SYNC_ENABLED: "true", BETA_GATE_ENABLED: "true" }, false);
    expect(res.status).toBe("FAIL");
  });

  it("6. checkFlagSafety passes closed-beta mode (BETA_GATE=true, SYNC=false)", () => {
    const res = checkFlagSafety({ SYNC_ENABLED: "false", BETA_GATE_ENABLED: "true" }, false);
    expect(res.status).toBe("PASS");
  });

  it("7. checkSecurityHeaders passes when all 5 headers are present and fails if CSP missing", () => {
    const h = new Headers({
      "strict-transport-security": "max-age=63072000",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "strict-origin-when-cross-origin",
      "content-security-policy": "default-src 'self'",
    });
    expect(checkSecurityHeaders(h).status).toBe("PASS");
    h.delete("content-security-policy");
    expect(checkSecurityHeaders(h).status).toBe("FAIL");
  });

  it("8. checkHealthPayload validates HTTP 200 ok=true", () => {
    expect(checkHealthPayload(200, { ok: true }).status).toBe("PASS");
    expect(checkHealthPayload(503, { ok: false }).status).toBe("FAIL");
  });

  it("9. evaluateLaunchReport returns GO only when zero blocking checks fail", () => {
    const go = evaluateLaunchReport("staging", [
      { id: "a", name: "A", status: "PASS", detail: "ok", blocking: true },
      { id: "b", name: "B", status: "SKIP", detail: "skip", blocking: false },
    ]);
    expect(go.decision).toBe("GO");

    const nogo = evaluateLaunchReport("staging", [
      { id: "a", name: "A", status: "FAIL", detail: "bad", blocking: true },
    ]);
    expect(nogo.decision).toBe("NO-GO");
  });

  it("10. formatReportMarkdown renders clean Markdown table with decision", () => {
    const report = evaluateLaunchReport("local", [
      { id: "code.test", name: "Tests", status: "PASS", detail: "198/198", blocking: true },
    ]);
    const md = formatReportMarkdown(report);
    expect(md).toContain("Decision:** **GO**");
    expect(md).toContain("| `code.test` |");
  });

  it("11. accepts CSP report-only header (Doksim default CSP_MODE)", () => {
    const h = new Headers({
      "strict-transport-security": "max-age=31536000",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "strict-origin-when-cross-origin",
      "content-security-policy-report-only": "default-src 'self'",
    });
    const res = checkSecurityHeaders(h);
    expect(res.status).toBe("PASS");
    expect(res.detail).toContain("report-only");
  });
});
