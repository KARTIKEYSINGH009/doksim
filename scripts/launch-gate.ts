#!/usr/bin/env tsx
/**
 * Doksim P0.8 Launch Verification — Go/No-Go Gate Runner
 * NEVER prints secret values; logs only presence & length.
 *
 * Usage:
 *   npx tsx scripts/launch-gate.ts --mode=local [--out=artifacts/p0-8-report.json]
 *   npx tsx scripts/launch-gate.ts --mode=staging --base-url=https://staging.example.com [--out=...]
 *   npx tsx scripts/launch-gate.ts --mode=prod --base-url=https://doksim.vercel.app [--out=...]
 *
 * Exit codes: 0 = GO, 1 = NO-GO, 2 = invalid args
 */

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export type GateStatus = "PASS" | "FAIL" | "SKIP";
export type GateMode = "local" | "staging" | "prod";

export interface GateCheckResult {
  id: string;
  name: string;
  status: GateStatus;
  detail: string;
  blocking: boolean;
}

export interface LaunchGateReport {
  mode: GateMode;
  generatedAt: string;
  decision: "GO" | "NO-GO";
  summary: { pass: number; fail: number; skip: number };
  checks: GateCheckResult[];
}

export const REQUIRED_ENV_KEYS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "SESSION_SIGNING_SECRET",
  "GROQ_API_KEY",
  "GEMINI_API_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "DATABASE_URL",
  "BETA_INVITE_PEPPER",
] as const;

export const REQUIRED_SECURITY_HEADERS = [
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
] as const;
// Doksim ships CSP report-only by default (CSP_MODE=enforce switches the
// header name); either form satisfies the launch gate, mode is reported.
export const CSP_HEADERS = [
  "content-security-policy",
  "content-security-policy-report-only",
] as const;

/**
 * Verifies required env vars exist without ever leaking values.
 * Also enforces independent BETA_INVITE_PEPPER (never equals AUTH_SECRET or SESSION_SIGNING_SECRET).
 */
export function checkEnvPresence(
  env: Record<string, string | undefined>,
  mode: GateMode
): GateCheckResult[] {
  const results: GateCheckResult[] = [];
  const missing: string[] = [];
  const presentSummary: string[] = [];

  for (const key of REQUIRED_ENV_KEYS) {
    let val = (env[key] ?? "").trim();
    // Preserve P0.1 merged legacy alias: AUTH_SECRET accepted for SESSION_SIGNING_SECRET
    if (!val && key === "SESSION_SIGNING_SECRET") {
      val = (env.AUTH_SECRET ?? "").trim();
    }
    if (!val) {
      missing.push(key);
    } else {
      presentSummary.push(`${key}=PRESENT(len=${val.length})`);
    }
  }

  results.push({
    id: "env.presence",
    name: "Required environment variables present (values redacted)",
    status: missing.length === 0 ? "PASS" : mode === "local" ? "SKIP" : "FAIL",
    detail:
      missing.length === 0
        ? presentSummary.join(", ")
        : `Missing: ${missing.join(", ")}`,
    blocking: mode !== "local",
  });

  const pepper = (env.BETA_INVITE_PEPPER ?? "").trim();
  const auth = (env.AUTH_SECRET ?? "").trim();
  const sess = (env.SESSION_SIGNING_SECRET ?? "").trim();
  const reused = Boolean(pepper && ((auth && pepper === auth) || (sess && pepper === sess)));

  results.push({
    id: "env.pepper_independent",
    name: "BETA_INVITE_PEPPER independent of AUTH_SECRET / SESSION_SIGNING_SECRET",
    status: reused ? "FAIL" : pepper ? "PASS" : mode === "local" ? "SKIP" : "FAIL",
    detail: reused
      ? "BETA_INVITE_PEPPER matches AUTH_SECRET or SESSION_SIGNING_SECRET — must be separate."
      : pepper
      ? `Independent pepper present (len=${pepper.length})`
      : "BETA_INVITE_PEPPER not set",
    blocking: true,
  });

  return results;
}

/**
 * Validates feature flag safety matrix (SYNC_ENABLED stays false until RLS proof).
 */
export function checkFlagSafety(
  env: Record<string, string | undefined>,
  rlsProofSigned: boolean
): GateCheckResult {
  const syncEnabled = env.SYNC_ENABLED === "true" || env.SYNC_ENABLED === "1";
  const betaEnabled = env.BETA_GATE_ENABLED === "true" || env.BETA_GATE_ENABLED === "1";
  const consentEnabled = env.CONSENT_GATE_ENABLED === "true" || env.CONSENT_GATE_ENABLED === "1";
  const redactionEnabled = env.REDACTION_GATE_ENABLED === "true" || env.REDACTION_GATE_ENABLED === "1";

  if (syncEnabled && !rlsProofSigned) {
    return {
      id: "flags.safety",
      name: "Feature flag safety (SYNC_ENABLED vs RLS proof)",
      status: "FAIL",
      detail: "SYNC_ENABLED=true is blocked until P0.3.1 staging RLS proof is signed.",
      blocking: true,
    };
  }

  return {
    id: "flags.safety",
    name: "Feature flag safety matrix",
    status: "PASS",
    detail: `BETA_GATE=${betaEnabled}, SYNC=${syncEnabled}, CONSENT=${consentEnabled}, REDACTION=${redactionEnabled}`,
    blocking: true,
  };
}

/**
 * Validates required HTTP security headers on live/staging deployment.
 */
export function checkSecurityHeaders(headers: Headers): GateCheckResult {
  const missing: string[] = [];
  for (const h of REQUIRED_SECURITY_HEADERS) {
    if (!headers.get(h)) missing.push(h);
  }
  const cspMode = headers.get("content-security-policy")
    ? "enforce"
    : headers.get("content-security-policy-report-only")
      ? "report-only"
      : null;
  if (!cspMode) missing.push("content-security-policy[-report-only]");
  return {
    id: "http.security_headers",
    name: "Security headers (HSTS, CSP, XFO, XCTO, Referrer-Policy)",
    status: missing.length === 0 ? "PASS" : "FAIL",
    detail:
      missing.length === 0
        ? `All required security headers present (CSP mode: ${cspMode}).`
        : `Missing headers: ${missing.join(", ")}`,
    blocking: true,
  };
}

/**
 * Validates /api/health?deep=1 JSON response payload.
 */
export function checkHealthPayload(
  status: number,
  body: Record<string, unknown>
): GateCheckResult {
  const ok = status === 200 && (body.ok === true || body.status === "ok");
  return {
    id: "http.health_deep",
    name: "GET /api/health?deep=1 healthy",
    status: ok ? "PASS" : "FAIL",
    detail: ok ? "HTTP 200 healthy" : `HTTP ${status} payload=${JSON.stringify(body).slice(0, 160)}`,
    blocking: true,
  };
}

export function evaluateLaunchReport(
  mode: GateMode,
  checks: GateCheckResult[]
): LaunchGateReport {
  const pass = checks.filter((c) => c.status === "PASS").length;
  const fail = checks.filter((c) => c.status === "FAIL").length;
  const skip = checks.filter((c) => c.status === "SKIP").length;
  const blockingFail = checks.some((c) => c.status === "FAIL" && c.blocking);

  return {
    mode,
    generatedAt: new Date().toISOString(),
    decision: blockingFail ? "NO-GO" : "GO",
    summary: { pass, fail, skip },
    checks,
  };
}

export function formatReportMarkdown(report: LaunchGateReport): string {
  const lines = [
    `# Doksim P0.8 Launch Gate Report (${report.mode.toUpperCase()})`,
    `- **Generated:** ${report.generatedAt}`,
    `- **Decision:** **${report.decision}** (PASS: ${report.summary.pass}, FAIL: ${report.summary.fail}, SKIP: ${report.summary.skip})`,
    "",
    "| Gate ID | Check | Status | Detail |",
    "|---|---|---|---|",
  ];
  for (const c of report.checks) {
    lines.push(`| \`${c.id}\` | ${c.name} | **${c.status}** | ${c.detail.replace(/\|/g, "/")} |`);
  }
  return lines.join("\n") + "\n";
}

function runShellCheck(id: string, name: string, cmd: string): GateCheckResult {
  try {
    execSync(cmd, { stdio: "pipe", encoding: "utf8" });
    return { id, name, status: "PASS", detail: `Command succeeded: ${cmd}`, blocking: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0] : "Command failed";
    return { id, name, status: "FAIL", detail: `${cmd} -> ${msg}`, blocking: true };
  }
}

export async function runLaunchGateCli(argv: string[]): Promise<number> {
  const modeArg = argv.find((a) => a.startsWith("--mode="))?.split("=")[1] as GateMode | undefined;
  const mode: GateMode = modeArg && ["local", "staging", "prod"].includes(modeArg) ? modeArg : "local";
  const baseUrl = argv.find((a) => a.startsWith("--base-url="))?.split("=")[1]?.replace(/\/$/, "");
  const outPath = argv.find((a) => a.startsWith("--out="))?.split("=")[1];
  const rlsSigned = argv.includes("--rls-proof-signed");
  const skipBuild = argv.includes("--skip-build");

  const checks: GateCheckResult[] = [];

  // 1. Local code quality gates
  if (!skipBuild) {
    checks.push(runShellCheck("code.test", "Vitest 2 always-on unit suite", "npm test"));
    checks.push(runShellCheck("code.typecheck", "TypeScript typecheck", "npx tsc --noEmit"));
    checks.push(runShellCheck("code.build", "Next.js 14 production build", "npm run build"));
    checks.push(runShellCheck("code.eval_ci", "Offline 100-case fixture eval gate", "npm run eval:ci"));
  } else {
    checks.push({ id: "code.test", name: "Local build/test checks", status: "SKIP", detail: "Skipped via --skip-build", blocking: false });
  }

  // 2. Env & flag checks (zero secret printing)
  checks.push(...checkEnvPresence(process.env, mode));
  checks.push(checkFlagSafety(process.env, rlsSigned));

  // 3. Live/staging HTTP gates
  if (baseUrl) {
    try {
      const healthRes = await fetch(`${baseUrl}/api/health?deep=1`);
      const healthJson = (await healthRes.json().catch(() => ({}))) as Record<string, unknown>;
      checks.push(checkHealthPayload(healthRes.status, healthJson));
      checks.push(checkSecurityHeaders(healthRes.headers));

      const statusRes = await fetch(`${baseUrl}/api/beta/status`);
      checks.push({
        id: "http.beta_status",
        name: "GET /api/beta/status reachable",
        status: statusRes.status === 200 ? "PASS" : "FAIL",
        detail: `HTTP ${statusRes.status}`,
        blocking: true,
      });

      const chatRes = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "probe" }),
      });
      checks.push({
        id: "http.chat_auth_guard",
        name: "POST /api/chat rejects unauthenticated probe (401)",
        status: chatRes.status === 401 ? "PASS" : "FAIL",
        detail: `HTTP ${chatRes.status} (expected 401)`,
        blocking: true,
      });
    } catch (err) {
      checks.push({
        id: "http.probe",
        name: "HTTP endpoint probes",
        status: "FAIL",
        detail: err instanceof Error ? err.message : "Network error",
        blocking: true,
      });
    }
  } else {
    checks.push({
      id: "http.probe",
      name: "HTTP health/headers/gate probes",
      status: mode === "local" ? "SKIP" : "FAIL",
      detail: "Pass --base-url=https://... to run live HTTP probes.",
      blocking: mode !== "local",
    });
  }

  const report = evaluateLaunchReport(mode, checks);
  const md = formatReportMarkdown(report);
  console.log(md);

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
    fs.writeFileSync(outPath.replace(/\.json$/i, ".md"), md, "utf8");
  }

  return report.decision === "GO" ? 0 : 1;
}

function isDirectRun(): boolean {
  try {
    const self = fileURLToPath(import.meta.url);
    return process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(self);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runLaunchGateCli(process.argv.slice(2)).then((code) => process.exit(code));
}
