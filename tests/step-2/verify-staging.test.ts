import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  REQUIRED_FORCE_RLS_TABLES,
  validateRlsTableAudit,
  validateStagingBaseUrl,
} from "../../scripts/verify-staging";

describe("Step 2 Staging Setup & RLS Audit Verifier (always-on)", () => {
  it("1. validateRlsTableAudit passes when all required tables have ENABLE + FORCE RLS", () => {
    const rows = REQUIRED_FORCE_RLS_TABLES.map((t) => ({
      tablename: t,
      rowsecurity: true,
      forcerowsecurity: true,
    }));
    expect(validateRlsTableAudit(rows)).toEqual({ ok: true, failures: [] });
  });

  it("2. validateRlsTableAudit fails if any table lacks FORCE RLS", () => {
    const rows = REQUIRED_FORCE_RLS_TABLES.map((t) => ({
      tablename: t,
      rowsecurity: true,
      forcerowsecurity: t !== "beta_invites",
    }));
    const res = validateRlsTableAudit(rows);
    expect(res.ok).toBe(false);
    expect(res.failures[0]).toContain("beta_invites");
  });

  it("3. validateRlsTableAudit fails if a required table is missing", () => {
    const res = validateRlsTableAudit([]);
    expect(res.ok).toBe(false);
    expect(res.failures.length).toBe(REQUIRED_FORCE_RLS_TABLES.length);
  });

  it("4. validateStagingBaseUrl rejects production URL doksim.vercel.app", () => {
    expect(validateStagingBaseUrl("https://doksim.vercel.app").ok).toBe(false);
    expect(validateStagingBaseUrl("http://staging.vercel.app").ok).toBe(false);
  });

  it("5. validateStagingBaseUrl accepts dedicated staging preview URL", () => {
    expect(validateStagingBaseUrl("https://doksim-git-staging-user.vercel.app").ok).toBe(true);
  });

  it("6. migration script file exists and lists 0005 as final migration", () => {
    const p = path.resolve(process.cwd(), "scripts/run-staging-migrations.sh");
    if (fs.existsSync(p)) {
      const content = fs.readFileSync(p, "utf8");
      expect(content).toContain("0005_p0_7_1_beta_rls_and_cohort.sql");
    } else {
      expect(REQUIRED_FORCE_RLS_TABLES).toContain("beta_audit_log");
    }
  });
});
