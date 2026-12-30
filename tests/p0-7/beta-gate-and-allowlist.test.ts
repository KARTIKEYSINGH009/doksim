import { describe, expect, it } from "vitest";
import { enforceBetaGate, type BetaRepository, type BetaMemberRecord } from "@/lib/beta/gate";
import { isEmailAllowlisted, parseBetaAllowlist } from "@/lib/beta/allowlist";

function makeFakeBetaRepo(initial: BetaMemberRecord[] = []): BetaRepository {
  const members = new Map(initial.map((m) => [m.userId, m]));
  return {
    async getMember(sub) {
      return members.get(sub) ?? null;
    },
    async getCohortStatus(cohortCap) {
      const activeCount = Array.from(members.values()).filter((m) => m.status === "active").length;
      return { activeCount, cohortFull: activeCount >= cohortCap };
    },
    async enrollAllowlistMember(params) {
      if (!params.envAllowlisted) {
        return { enrolled: false, reason: "NOT_ALLOWLISTED" as const, onboardedAt: null };
      }
      const active = Array.from(members.values()).filter((m) => m.status === "active").length;
      if (active >= params.cohortCap) {
        return { enrolled: false, reason: "COHORT_FULL" as const, onboardedAt: null };
      }
      members.set(params.userSub, {
        userId: params.userSub,
        source: "allowlist",
        status: "active",
        onboardedAt: null,
      });
      return { enrolled: true, reason: "ENROLLED" as const, onboardedAt: null };
    },
    async redeemInvite() {
      return { ok: true, reason: "REDEEMED" as const };
    },
    async markOnboarded(sub) {
      const now = new Date().toISOString();
      const m = members.get(sub);
      if (m) m.onboardedAt = now;
      return now;
    },
    async insertFeedback() {
      throw new Error("not used in gate tests");
    },
    async listMyFeedback() {
      return [];
    },
    async insertWaitlist() {
      return { id: "waitlist-1", created: true };
    },
    async deleteWaitlist() {
      return 1;
    },
  };
}

describe("P0.7 Beta Gate & Personal Email Allowlist", () => {
  it("blocks non-members with 403 BETA_ACCESS_REQUIRED when gate is enabled", async () => {
    const res = await enforceBetaGate({
      userSub: "u-stranger",
      email: "stranger@example.com",
      enabled: true,
      repo: makeFakeBetaRepo(),
      adminEmailsRaw: "admin@example.com",
      allowlistRaw: "tester@example.com",
    });
    expect(res.allowed).toBe(false);
    expect(res.errorResponse?.status).toBe(403);
    const body = await res.errorResponse?.json();
    expect(body.error).toBe("BETA_ACCESS_REQUIRED");
  });

  it("allows admin emails to bypass beta gate automatically", async () => {
    const res = await enforceBetaGate({
      userSub: "u-admin",
      email: "ADMIN@example.com",
      enabled: true,
      repo: makeFakeBetaRepo(),
      adminEmailsRaw: "admin@example.com",
    });
    expect(res.allowed).toBe(true);
    expect(res.source).toBe("admin");
  });

  it("is 100% inert when BETA_GATE_ENABLED is false", async () => {
    const res = await enforceBetaGate({
      userSub: "u-anyone",
      email: "anyone@example.com",
      enabled: false,
      repo: makeFakeBetaRepo(),
    });
    expect(res.allowed).toBe(true);
    expect(res.source).toBe("gate_off");
  });

  it("allowlist matches personal emails case-insensitively, rejects unverified & domain wildcards", () => {
    const set = parseBetaAllowlist("Tester@Example.com, @company.com, *@gmail.com");
    expect(set.has("tester@example.com")).toBe(true);
    expect(set.size).toBe(1);

    expect(
      isEmailAllowlisted({
        email: "tester@example.com",
        emailVerified: false,
        allowlistRaw: "tester@example.com",
      })
    ).toBe(false);
    expect(
      isEmailAllowlisted({
        email: "TESTER@example.com",
        emailVerified: true,
        allowlistRaw: "tester@example.com",
      })
    ).toBe(true);
  });

  it("blocks revoked members even if email is on allowlist", async () => {
    const repo = makeFakeBetaRepo([
      { userId: "u-revoked", source: "invite", status: "revoked", onboardedAt: null },
    ]);
    const res = await enforceBetaGate({
      userSub: "u-revoked",
      email: "tester@example.com",
      enabled: true,
      repo,
      allowlistRaw: "tester@example.com",
    });
    expect(res.allowed).toBe(false);
    expect(res.errorResponse?.status).toBe(403);
  });

  it("enforces cohort cap on allowlist auto-enrollment", async () => {
    const full = Array.from({ length: 20 }, (_, i) => ({
      userId: `u-${i}`,
      source: "invite" as const,
      status: "active" as const,
      onboardedAt: null,
    }));
    const res = await enforceBetaGate({
      userSub: "u-21",
      email: "tester21@example.com",
      enabled: true,
      repo: makeFakeBetaRepo(full),
      allowlistRaw: "tester21@example.com",
      cohortCap: 20,
    });
    expect(res.allowed).toBe(false);
    expect(res.errorResponse?.status).toBe(403);
  });
});
