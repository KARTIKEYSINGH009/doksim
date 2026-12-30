import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";
import { drizzle } from "drizzle-orm/neon-serverless";
import { NeonBetaRepository, betaRunnerForDb } from "@/lib/beta/repository";
import { doksimSchema } from "@/lib/db";
import { enforceBetaGate } from "@/lib/beta/gate";
import { hashAllowlistEmail, hashInviteCode } from "@/lib/beta/invite";

neonConfig.webSocketConstructor = ws;

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const ADMIN_DB_URL = process.env.DATABASE_URL_ADMIN ?? TEST_DB_URL;

/**
 * Real-Postgres RLS + Cohort Concurrency Integration Suite (8 tests).
 * Gated on TEST_DATABASE_URL (Neon staging branch, non-owner `doksim_app` -pooler URL).
 */
describe.skipIf(!TEST_DB_URL)("P0.7.1 Real-Postgres Beta RLS & Cohort Race Suite", () => {
  const suffix = `t_${Date.now()}`;
  const subA = `test_sub_a_${suffix}`;
  const subB = `test_sub_b_${suffix}`;
  const subC = `test_sub_c_${suffix}`;
  const subAllow = `test_sub_allow_${suffix}`;
  const subRevoked = `test_sub_rev_${suffix}`;
  let repo: NeonBetaRepository;

  let adminPool: Pool;
  let appPool: Pool;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: ADMIN_DB_URL });
    appPool = new Pool({ connectionString: TEST_DB_URL });
    // Repository must use TEST_DATABASE_URL (doksim_app), never DATABASE_URL.
    repo = new NeonBetaRepository(betaRunnerForDb(drizzle(appPool, { schema: doksimSchema })));
  });

  afterAll(async () => {
    await adminPool.query(
      `DELETE FROM beta_feedback WHERE user_id = ANY($1::text[])`,
      [[subA, subB, subC, subAllow, subRevoked]]
    );
    await adminPool.query(
      `DELETE FROM beta_members WHERE user_id = ANY($1::text[])`,
      [[subA, subB, subC, subAllow, subRevoked]]
    );
    await adminPool.query(`DELETE FROM beta_waitlist WHERE note = $1`, [`int_${suffix}`]);
    await adminPool.query(`DELETE FROM beta_audit_log WHERE target_id = ANY($1::text[])`, [
      [subA, subB, subC, subAllow, subRevoked],
    ]);
    await adminPool.query(`DELETE FROM beta_invites WHERE label LIKE $1`, [`int_${suffix}%`]);
    await adminPool.query(`DELETE FROM beta_allowlist WHERE added_by = $1`, [`int_${suffix}`]);
    await adminPool.query(`DELETE FROM users WHERE google_sub = ANY($1::text[])`, [
      [subA, subB, subC, subAllow, subRevoked, `cap_u1_${suffix}`, `cap_u2_${suffix}`, `stranger_${suffix}`],
    ]);
    await adminPool.end();
    await appPool.end();
  });

  it("1. invite redeem persists in beta_members and increments uses", async () => {
    const code = "DOK-TEST-1111";
    const hash = hashInviteCode(code);
    await adminPool.query(
      `INSERT INTO beta_invites (code_hash, label, max_uses) VALUES ($1, $2, 1)`,
      [hash, `int_${suffix}_1`]
    );

    const res = await repo.redeemInvite(subA, hash, 100, { email: "a@example.com", name: "Test A" });
    expect(res.ok).toBe(true);
    expect(res.reason).toBe("REDEEMED");

    const member = await repo.getMember(subA);
    expect(member?.status).toBe("active");
    expect(member?.source).toBe("invite");
  });

  it("2. same-code double-redeem race produces strictly one winner", async () => {
    const code = "DOK-RACE-2222";
    const hash = hashInviteCode(code);
    await adminPool.query(
      `INSERT INTO beta_invites (code_hash, label, max_uses) VALUES ($1, $2, 1)`,
      [hash, `int_${suffix}_2`]
    );

    const [r1, r2] = await Promise.all([
      repo.redeemInvite(subB, hash, 100, { email: "b@example.com", name: "Test B" }),
      repo.redeemInvite(subC, hash, 100, { email: "c@example.com", name: "Test C" }),
    ]);

    const winners = [r1, r2].filter((r) => r.ok);
    const losers = [r1, r2].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0].reason).toBe("INVALID_OR_UNAVAILABLE");
  });

  it("3. last-seat cohort cap race strictly enforces cohort cap via advisory lock", async () => {
    const { activeCount } = await repo.getCohortStatus(100);
    const tightCap = activeCount + 1; // exactly 1 seat remaining

    const hash1 = hashInviteCode("DOK-CAP1-3333");
    const hash2 = hashInviteCode("DOK-CAP2-4444");
    await adminPool.query(
      `INSERT INTO beta_invites (code_hash, label, max_uses) VALUES ($1, $2, 1), ($3, $4, 1)`,
      [hash1, `int_${suffix}_3a`, hash2, `int_${suffix}_3b`]
    );

    const [r1, r2] = await Promise.all([
      repo.redeemInvite(`cap_u1_${suffix}`, hash1, tightCap, { email: "cap1@example.com", name: "Cap One" }),
      repo.redeemInvite(`cap_u2_${suffix}`, hash2, tightCap, { email: "cap2@example.com", name: "Cap Two" }),
    ]);

    const winners = [r1, r2].filter((r) => r.ok);
    const fulls = [r1, r2].filter((r) => r.reason === "COHORT_FULL");
    expect(winners).toHaveLength(1);
    expect(fulls).toHaveLength(1);

    // Cleanup temp cap users
    await adminPool.query(`DELETE FROM beta_members WHERE user_id = ANY($1::text[])`, [
      [`cap_u1_${suffix}`, `cap_u2_${suffix}`],
    ]);
  });

  it("4. cross-user isolation on beta_members and beta_feedback under FORCE RLS", async () => {
    await repo.insertFeedback({
      userSub: subA,
      profile: { email: "a@example.com", name: "Test A" },
      category: "bug",
      rating: 5,
      message: "Private feedback from user A.",
      redactedExcerpt: null,
    });

    const listAsOther = await repo.listMyFeedback(subB, 50);
    expect(listAsOther.some((f) => f.userId === subA)).toBe(false);
  });

  it("5. non-member cannot enumerate beta_invites under doksim_app", async () => {
    let deniedOrEmpty = false;
    try {
      const res = await appPool.query(`SELECT id, code_hash FROM beta_invites LIMIT 5`);
      deniedOrEmpty = res.rows.length === 0;
    } catch {
      deniedOrEmpty = true; // permission denied for table beta_invites
    }
    expect(deniedOrEmpty).toBe(true);
  });

  it("6. revoked member is blocked by enforceBetaGate", async () => {
    await adminPool.query(`INSERT INTO users (google_sub, email, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [
      subRevoked,
      "revoked@example.com",
      "Revoked User",
    ]);
    await adminPool.query(
      `INSERT INTO beta_members (user_id, source, status) VALUES ($1, 'invite', 'revoked')`,
      [subRevoked]
    );
    const gate = await enforceBetaGate({
      userSub: subRevoked,
      email: "revoked@example.com",
      enabled: true,
      repo,
    });
    expect(gate.allowed).toBe(false);
    expect(gate.errorResponse?.status).toBe(403);
  });

  it("7. DB allowlist member auto-enrolls cleanly under cohort cap", async () => {
    const email = `allow_${suffix}@example.com`;
    await adminPool.query(
      `INSERT INTO beta_allowlist (email_hash, email_masked, added_by) VALUES ($1, $2, $3)`,
      [hashAllowlistEmail(email), "al***@example.com", `int_${suffix}`]
    );

    const gate = await enforceBetaGate({
      userSub: subAllow,
      email,
      emailVerified: true,
      enabled: true,
      cohortCap: 100,
      repo,
    });
    expect(gate.allowed).toBe(true);
    expect(gate.source).toBe("allowlist");
  });

  it("8. protected route gate allows active member and blocks stranger with 403 BETA_ACCESS_REQUIRED", async () => {
    const allowed = await enforceBetaGate({
      userSub: subA,
      email: "member@example.com",
      enabled: true,
      repo,
    });
    expect(allowed.allowed).toBe(true);

    const blocked = await enforceBetaGate({
      userSub: `stranger_${suffix}`,
      email: "stranger@example.com",
      enabled: true,
      repo,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.errorResponse?.status).toBe(403);
    const body = await blocked.errorResponse?.json();
    expect(body.code).toBe("BETA_ACCESS_REQUIRED");
  });
});
