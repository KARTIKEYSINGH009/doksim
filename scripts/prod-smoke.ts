#!/usr/bin/env tsx
/**
 * Doksim Step 5 — Production Smoke Verifier
 * Verifies health, security headers, flag states, auth guard, legal pages, and zero debug leaks.
 *
 * Usage:
 *   npx tsx scripts/prod-smoke.ts --base-url=https://doksim.vercel.app [--expect-beta=true|false]
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

export interface SmokeCheck {
  name: string;
  ok: boolean;
  detail: string;
}

const REQUIRED_HEADERS = [
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
];
// CSP ships report-only by default (CSP_MODE=enforce renames the header).
const CSP_HEADERS = ["content-security-policy", "content-security-policy-report-only"];

export async function runProdSmoke(params: {
  baseUrl: string;
  expectBeta?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; checks: SmokeCheck[] }> {
  const fetchFn = params.fetchImpl ?? fetch;
  const base = params.baseUrl.replace(/\/$/, "");
  const checks: SmokeCheck[] = [];

  // 1. /api/health?deep=1
  const health = await fetchFn(`${base}/api/health?deep=1`);
  const healthBody = (await health.json().catch(() => ({}))) as Record<string, unknown>;
  checks.push({
    name: "health.deep",
    ok: health.status === 200 && (healthBody.ok === true || healthBody.status === "ok"),
    detail: `HTTP ${health.status} status=${String(healthBody.status ?? healthBody.ok)}`,
  });

  // 2. Security headers & zero x-powered-by leak
  const missingHeaders = REQUIRED_HEADERS.filter((h) => !health.headers.get(h));
  if (!CSP_HEADERS.some((h) => health.headers.get(h))) {
    missingHeaders.push("content-security-policy[-report-only]");
  }
  const hasPoweredBy = Boolean(health.headers.get("x-powered-by"));
  checks.push({
    name: "headers.security",
    ok: missingHeaders.length === 0 && !hasPoweredBy,
    detail:
      missingHeaders.length === 0 && !hasPoweredBy
        ? "All 5 headers present, no x-powered-by"
        : `missing=[${missingHeaders.join(",")}] x-powered-by=${hasPoweredBy}`,
  });

  // 3. /api/beta/status matches expected flag
  const betaRes = await fetchFn(`${base}/api/beta/status`);
  const betaBody = (await betaRes.json().catch(() => ({}))) as { gateEnabled?: boolean };
  const betaMatches =
    params.expectBeta === undefined
      ? betaRes.status === 200
      : betaRes.status === 200 && betaBody.gateEnabled === params.expectBeta;
  checks.push({
    name: "beta.status",
    ok: betaMatches,
    detail: `HTTP ${betaRes.status} gateEnabled=${String(betaBody.gateEnabled)}`,
  });

  // 4. Unauthenticated /api/chat must reject with 401
  const chatRes = await fetchFn(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "smoke" }),
  });
  checks.push({
    name: "auth.chat_401",
    ok: chatRes.status === 401,
    detail: `HTTP ${chatRes.status} (expected 401)`,
  });

  // 5. Legal pages /privacy and /terms return 200
  const [priv, terms] = await Promise.all([
    fetchFn(`${base}/privacy`),
    fetchFn(`${base}/terms`),
  ]);
  checks.push({
    name: "legal.pages",
    ok: priv.status === 200 && terms.status === 200,
    detail: `/privacy=${priv.status}, /terms=${terms.status}`,
  });

  return { ok: checks.every((c) => c.ok), checks };
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const baseUrl = argv.find((a) => a.startsWith("--base-url="))?.split("=")[1];
  const expectBetaRaw = argv.find((a) => a.startsWith("--expect-beta="))?.split("=")[1];
  const expectBeta =
    expectBetaRaw === "true" ? true : expectBetaRaw === "false" ? false : undefined;

  if (!baseUrl) {
    console.error("Usage: npx tsx scripts/prod-smoke.ts --base-url=https://doksim.vercel.app [--expect-beta=true|false]");
    return 2;
  }

  const res = await runProdSmoke({ baseUrl, expectBeta });
  console.log(JSON.stringify(res, null, 2));
  return res.ok ? 0 : 1;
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
  main().then((code) => process.exit(code));
}
