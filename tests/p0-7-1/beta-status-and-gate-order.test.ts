import { describe, expect, it } from "vitest";
import { enforceBetaGate, checkRedeemRateLimit } from "@/lib/beta/gate";
import {
  BetaPepperConfigError,
  getCandidateInviteHashes,
  resolveBetaInvitePepper,
  timingSafeEqualHex,
} from "@/lib/beta/invite";
import type { BetaRepository } from "@/lib/beta/repository";

function makeStubRepo(overrides: Partial<BetaRepository> = {}): BetaRepository {
  return {
    getMember: async () => null,
    getCohortStatus: async () => ({ activeCount: 3, cohortFull: false }),
    enrollAllowlistMember: async () => ({
      enrolled: false,
      reason: "NOT_ALLOWLISTED",
      onboardedAt: null,
    }),
    redeemInvite: async () => ({ ok: false, reason: "INVALID_OR_UNAVAILABLE" }),
    markOnboarded: async () => new Date().toISOString(),
    insertFeedback: async () => ({ id: "fb-1", createdAt: new Date().toISOString() }),
    listMyFeedback: async () => [],
    insertWaitlist: async () => ({ id: "wl-1", created: true }),
    deleteWaitlist: async () => 1,
    ...overrides,
  };
}

describe("P0.7.1 Beta Gate, Independent Pepper & Brute-Force Guard", () => {
  it("1. gate OFF is 100% inert without touching repository", async () => {
    let called = false;
    const repo = makeStubRepo({
      getMember: async () => {
        called = true;
        return null;
      },
    });
    const res = await enforceBetaGate({
      userSub: "sub_any",
      email: "user@example.com",
      enabled: false,
      repo,
    });
    expect(res.allowed).toBe(true);
    expect(res.source).toBe("gate_off");
    expect(called).toBe(false);
  });

  it("2. ADMIN_EMAILS bypasses gate even when non-member", async () => {
    const res = await enforceBetaGate({
      userSub: "sub_admin",
      email: "founder@example.com",
      emailVerified: true,
      enabled: true,
      adminEmailsRaw: "founder@example.com",
      repo: makeStubRepo(),
    });
    expect(res.allowed).toBe(true);
    expect(res.source).toBe("admin");
  });

  it("3. active member is allowed with onboardedAt preserved", async () => {
    const repo = makeStubRepo({
      getMember: async () => ({
        userId: "sub_m1",
        source: "invite",
        status: "active",
        onboardedAt: "2026-12-29T05:00:00.000Z",
      }),
    });
    const res = await enforceBetaGate({
      userSub: "sub_m1",
      email: "m1@example.com",
      enabled: true,
      repo,
    });
    expect(res.allowed).toBe(true);
    expect(res.source).toBe("member");
    expect(res.onboardedAt).toBe("2026-12-29T05:00:00.000Z");
  });

  it("4. revoked member is blocked with 403 BETA_ACCESS_REQUIRED even if on allowlist", async () => {
    const repo = makeStubRepo({
      getMember: async () => ({
        userId: "sub_rev",
        source: "allowlist",
        status: "revoked",
        onboardedAt: null,
      }),
    });
    const res = await enforceBetaGate({
      userSub: "sub_rev",
      email: "revoked@example.com",
      enabled: true,
      allowlistRaw: "revoked@example.com",
      repo,
    });
    expect(res.allowed).toBe(false);
    expect(res.errorResponse?.status).toBe(403);
    const body = await res.errorResponse?.json();
    expect(body.code).toBe("BETA_ACCESS_REQUIRED");
  });

  it("5. non-member blocked returns cohortFull=true when cohort is at cap", async () => {
    const repo = makeStubRepo({
      getCohortStatus: async () => ({ activeCount: 20, cohortFull: true }),
    });
    const res = await enforceBetaGate({
      userSub: "sub_21",
      email: "new@example.com",
      enabled: true,
      repo,
    });
    expect(res.allowed).toBe(false);
    expect(res.cohortFull).toBe(true);
    const body = await res.errorResponse?.json();
    expect(body.cohortFull).toBe(true);
  });

  it("6. rejects BETA_INVITE_PEPPER equal to AUTH_SECRET or SESSION_SIGNING_SECRET", () => {
    const prevAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = "super-secret-auth-key-value-1234";
    try {
      expect(() => resolveBetaInvitePepper("super-secret-auth-key-value-1234")).toThrow(
        BetaPepperConfigError
      );
    } finally {
      process.env.AUTH_SECRET = prevAuth;
    }
  });

  it("7. supports key rotation via BETA_INVITE_PEPPER_PREVIOUS + timingSafeEqualHex", () => {
    const hashes = getCandidateInviteHashes(
      "DOK-ABCD-EFGH",
      "new-independent-pepper-00000000",
      "old-independent-pepper-00000000"
    );
    expect(hashes).toHaveLength(2);
    expect(timingSafeEqualHex(hashes[0], hashes[0])).toBe(true);
    expect(timingSafeEqualHex(hashes[0], hashes[1])).toBe(false);
  });

  it("8. Redis redeem brute-force cap blocks after 5 attempts/hr per user", async () => {
    const counts = new Map<string, number>();
    const fakeRedis = {
      incr: async (k: string) => {
        const next = (counts.get(k) ?? 0) + 1;
        counts.set(k, next);
        return next;
      },
      expire: async () => 1,
    } as unknown as Parameters<typeof checkRedeemRateLimit>[0]["redis"];

    for (let i = 1; i <= 5; i++) {
      const r = await checkRedeemRateLimit({ userSub: "sub_bf", ip: "1.2.3.4", redis: fakeRedis });
      expect(r.allowed).toBe(true);
    }
    const sixth = await checkRedeemRateLimit({ userSub: "sub_bf", ip: "1.2.3.4", redis: fakeRedis });
    expect(sixth.allowed).toBe(false);
  });
});
