import { describe, expect, it, vi } from "vitest";
import {
  generateInviteCode,
  hashInviteCode,
  isValidInviteCodeFormat,
} from "@/lib/beta/invite";
import { checkInviteRedeemBruteForce } from "@/lib/beta/gate";
import { runBetaAdminCommand, type BetaAdminDeps } from "../../scripts/admin-beta";
import type { RedisLike } from "@/lib/redis";

function makeFakeRedis(): RedisLike {
  const store = new Map<string, number | string>();
  return {
    async get<T>(k: string) {
      return (store.get(k) as T) ?? null;
    },
    async set(k: string, v: string | number) {
      store.set(k, v);
      return "OK";
    },
    async del(k: string) {
      return store.delete(k) ? 1 : 0;
    },
    async incr(k: string) {
      const next = Number(store.get(k) ?? 0) + 1;
      store.set(k, next);
      return next;
    },
    async incrby(k: string, amt: number) {
      const next = Number(store.get(k) ?? 0) + amt;
      store.set(k, next);
      return next;
    },
    async expire() {
      return 1;
    },
    async eval<T>() {
      return 0 as T;
    },
  };
}

describe("P0.7 Invite Codes, Brute-Force Protection & Admin Beta CLI", () => {
  it("generates human-shareable DOK-XXXX-XXXX codes and hashes deterministically with pepper", () => {
    const code = generateInviteCode();
    expect(isValidInviteCodeFormat(code)).toBe(true);
    const h1 = hashInviteCode(code, "test-pepper");
    const h2 = hashInviteCode(code.toLowerCase(), "test-pepper");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).not.toContain(code);
  });

  it("enforces per-user (5/hr) brute-force cap on invite redemption", async () => {
    const redis = makeFakeRedis();
    const env = {
      APP_ENV: "staging",
      SESSION_SIGNING_SECRET: "a".repeat(32),
    } as never;

    for (let i = 0; i < 5; i++) {
      const r = await checkInviteRedeemBruteForce({
        userSub: "u1",
        clientIp: "1.2.3.4",
        env,
        redis,
      });
      expect(r.allowed).toBe(true);
    }
    const sixth = await checkInviteRedeemBruteForce({
      userSub: "u1",
      clientIp: "1.2.3.4",
      env,
      redis,
    });
    expect(sixth.allowed).toBe(false);
  });

  it("admin CLI invite create blocks creation when cohort cap (20) would be exceeded", async () => {
    const deps: BetaAdminDeps = {
      cohortCap: 20,
      countActiveMembers: async () => 19,
      countOpenInviteSlots: async () => 1,
      insertInvite: vi.fn(async () => ({ id: "inv-1" })),
      revokeInvite: vi.fn(),
      revokeMember: vi.fn(),
      triageFeedback: vi.fn(),
      recordAudit: vi.fn(),
    };

    await expect(
      runBetaAdminCommand(["invite", "create", "--max-uses=1", "--confirm"], deps)
    ).rejects.toThrow(/Cohort cap/);
  });

  it("admin CLI invite create supports --dry-run and returns shareableCodeOnce on --confirm", async () => {
    const insertInvite = vi.fn(async () => ({ id: "inv-1" }));
    const deps: BetaAdminDeps = {
      cohortCap: 20,
      countActiveMembers: async () => 5,
      countOpenInviteSlots: async () => 0,
      insertInvite,
      revokeInvite: vi.fn(),
      revokeMember: vi.fn(),
      triageFeedback: vi.fn(),
      recordAudit: vi.fn(),
    };

    const dry = await runBetaAdminCommand(["invite", "create", "--dry-run"], deps);
    expect(dry.mode).toBe("dry-run");
    expect(insertInvite).not.toHaveBeenCalled();

    const created = await runBetaAdminCommand(
      ["invite", "create", "--label=Wave1", "--confirm"],
      deps
    );
    expect(created.executed).toBe(true);
    expect(isValidInviteCodeFormat(String(created.shareableCodeOnce))).toBe(true);
    expect(insertInvite).toHaveBeenCalledTimes(1);
  });

  it("admin CLI member revoke & feedback triage require --confirm", async () => {
    const revokeMember = vi.fn();
    const triageFeedback = vi.fn();
    const deps: BetaAdminDeps = {
      cohortCap: 20,
      countActiveMembers: async () => 5,
      countOpenInviteSlots: async () => 0,
      insertInvite: vi.fn(),
      revokeInvite: vi.fn(),
      revokeMember,
      triageFeedback,
      recordAudit: vi.fn(),
    };

    await runBetaAdminCommand(["member", "revoke", "u-9", "--confirm"], deps);
    expect(revokeMember).toHaveBeenCalledWith("u-9");

    await runBetaAdminCommand(["feedback", "triage", "fb-1", "added_to_eval", "--confirm"], deps);
    expect(triageFeedback).toHaveBeenCalledWith("fb-1", "added_to_eval");
  });
});
