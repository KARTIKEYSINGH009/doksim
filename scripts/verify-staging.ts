#!/usr/bin/env tsx
/**
 * Doksim Step 2 — Automated Staging Environment Verifier
 * Verifies Neon roles/FORCE RLS, Upstash Redis PING, HTTP health, and OAuth staging isolation.
 *
 * Usage:
 *   npx tsx scripts/verify-staging.ts --base-url=https://YOUR-STAGING.vercel.app [--skip-db]
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;

export const REQUIRED_FORCE_RLS_TABLES = [
  "users",
  "cases",
  "audit_logs",
  "consent_records",
  "privacy_requests",
  "beta_invites",
  "beta_members",
  "beta_feedback",
  "beta_waitlist",
  "beta_allowlist",
  "beta_audit_log",
] as const;

export interface RlsAuditRow {
  tablename: string;
  rowsecurity: boolean;
  forcerowsecurity: boolean;
}

export function validateRlsTableAudit(rows: RlsAuditRow[]): {
  ok: boolean;
  failures: string[];
} {
  const byName = new Map(rows.map((r) => [r.tablename, r]));
  const failures: string[] = [];
  for (const tbl of REQUIRED_FORCE_RLS_TABLES) {
    const row = byName.get(tbl);
    if (!row) {
      failures.push(`${tbl}: table missing`);
    } else if (!row.rowsecurity || !row.forcerowsecurity) {
      failures.push(`${tbl}: RLS=${row.rowsecurity}, FORCE_RLS=${row.forcerowsecurity}`);
    }
  }
  return { ok: failures.length === 0, failures };
}

export function validateStagingBaseUrl(url: string): { ok: boolean; reason?: string } {
  if (!url.startsWith("https://")) {
    return { ok: false, reason: "Staging URL must use https://" };
  }
  if (url.includes("doksim.vercel.app") && !url.includes("staging") && !url.includes("git-")) {
    return {
      ok: false,
      reason: "Refusing to run staging verification against production URL doksim.vercel.app",
    };
  }
  return { ok: true };
}

export async function verifyStaging(argv: string[]): Promise<number> {
  const baseUrl = argv.find((a) => a.startsWith("--base-url="))?.split("=")[1]?.replace(/\/$/, "") ?? "";
  const skipDb = argv.includes("--skip-db");
  const failures: string[] = [];

  if (baseUrl) {
    const urlCheck = validateStagingBaseUrl(baseUrl);
    if (!urlCheck.ok) {
      console.error(`FAIL [url]: ${urlCheck.reason}`);
      return 2;
    }

    const healthRes = await fetch(`${baseUrl}/api/health?deep=1`);
    console.log(`${healthRes.status === 200 ? "PASS" : "FAIL"} [http.health?deep=1]: HTTP ${healthRes.status}`);
    if (healthRes.status !== 200) failures.push("health");

    const statusRes = await fetch(`${baseUrl}/api/beta/status`);
    console.log(`${statusRes.status === 200 ? "PASS" : "FAIL"} [http.beta_status]: HTTP ${statusRes.status}`);
    if (statusRes.status !== 200) failures.push("beta_status");

    const meRes = await fetch(`${baseUrl}/api/auth/me`);
    const meBody = (await meRes.json().catch(() => ({}))) as { configured?: boolean };
    const meOk = meRes.status === 200 && meBody.configured === true;
    console.log(`${meOk ? "PASS" : "FAIL"} [http.auth_me]: HTTP ${meRes.status} configured=${String(meBody.configured)}`);
    if (!meOk) failures.push("auth_me");
  }

  const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (redisUrl && redisToken) {
    try {
      const pingRes = await fetch(`${redisUrl}/ping`, {
        headers: { Authorization: `Bearer ${redisToken}` },
      });
      const pingBody = (await pingRes.json().catch(() => ({}))) as { result?: string };
      const pingOk = pingRes.status === 200 && pingBody.result === "PONG";
      console.log(`${pingOk ? "PASS" : "FAIL"} [redis.ping]: HTTP ${pingRes.status}`);
      if (!pingOk) failures.push("redis_ping");
    } catch {
      console.error("FAIL [redis.ping]: network error");
      failures.push("redis_ping");
    }
  } else if (!skipDb) {
    console.error("FAIL [redis]: UPSTASH_REDIS_REST_URL/TOKEN not set locally (pass --skip-db to skip infra checks)");
    failures.push("redis_env");
  }

  if (!skipDb) {
    const adminUrl = process.env.DATABASE_URL_ADMIN ?? process.env.DATABASE_URL_UNPOOLED;
    if (!adminUrl) {
      console.error("FAIL [db]: DATABASE_URL_ADMIN (or DATABASE_URL_UNPOOLED owner URL) not set (pass --skip-db to skip DB checks)");
      failures.push("db_env");
    } else {
      const pool = new Pool({ connectionString: adminUrl });
      try {
        const roleRes = await pool.query(
          `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'doksim_app'`
        );
        const role = roleRes.rows[0] as { rolsuper?: boolean; rolbypassrls?: boolean } | undefined;
        if (!role || role.rolsuper || role.rolbypassrls) {
          console.error("FAIL [db.role]: doksim_app missing or has SUPERUSER/BYPASSRLS");
          failures.push("db_role");
        } else {
          console.log("PASS [db.role]: doksim_app exists with NOBYPASSRLS & NOSUPERUSER");
        }

        const rlsRes = await pool.query(
          `SELECT c.relname AS tablename, c.relrowsecurity AS rowsecurity, c.relforcerowsecurity AS forcerowsecurity
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r'`
        );
        const audit = validateRlsTableAudit(rlsRes.rows as RlsAuditRow[]);
        if (!audit.ok) {
          console.error(`FAIL [db.rls]: ${audit.failures.join("; ")}`);
          failures.push("db_rls");
        } else {
          console.log(`PASS [db.rls]: All ${REQUIRED_FORCE_RLS_TABLES.length} required tables have ENABLE + FORCE RLS`);
        }
      } finally {
        await pool.end();
      }
    }
  }

  return failures.length === 0 ? 0 : 1;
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
  verifyStaging(process.argv.slice(2)).then((code) => process.exit(code));
}
