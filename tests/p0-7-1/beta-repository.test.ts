import { describe, expect, it, vi } from "vitest";
import { NeonBetaRepository, type UserContextRunner } from "@/lib/beta/repository";

function makeFakeRunner(handlers: {
  selectRows?: unknown[];
  executeResult?: { rows: unknown[] };
  updateRows?: unknown[];
  insertRows?: unknown[];
}) {
  const capturedUsers: string[] = [];
  const runner = (async (userId: string, fn: (tx: unknown) => Promise<unknown>) => {
    capturedUsers.push(userId);
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => handlers.selectRows ?? [],
            orderBy: () => ({
              limit: async () => handlers.selectRows ?? [],
            }),
          }),
        }),
      }),
      execute: vi.fn(async () => handlers.executeResult ?? { rows: [] }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => handlers.updateRows ?? [],
          }),
        }),
      }),
      insert: () => ({
        values: () => ({
          returning: async () => handlers.insertRows ?? [],
        }),
      }),
    };
    return fn(tx);
  }) as unknown as UserContextRunner;

  return { runner, capturedUsers };
}

describe("P0.7.1 NeonBetaRepository (unit with fake withUserContext tx)", () => {
  it("1. getMember returns active member via withUserContext(userSub)", async () => {
    const { runner, capturedUsers } = makeFakeRunner({
      selectRows: [
        {
          userId: "sub_1",
          source: "invite",
          status: "active",
          onboardedAt: new Date("2026-12-29T00:00:00Z"),
        },
      ],
    });
    const repo = new NeonBetaRepository(runner);
    const member = await repo.getMember("sub_1");
    expect(capturedUsers).toEqual(["sub_1"]);
    expect(member).toEqual({
      userId: "sub_1",
      source: "invite",
      status: "active",
      onboardedAt: "2026-12-29T00:00:00.000Z",
    });
  });

  it("2. getMember returns null when user has no beta_members row", async () => {
    const { runner } = makeFakeRunner({ selectRows: [] });
    const repo = new NeonBetaRepository(runner);
    expect(await repo.getMember("sub_missing")).toBeNull();
  });

  it("3. redeemInvite returns REDEEMED from atomic DB function", async () => {
    const { runner, capturedUsers } = makeFakeRunner({
      executeResult: { rows: [{ ok: true, reason: "REDEEMED", invite_id: "inv-1" }] },
    });
    const repo = new NeonBetaRepository(runner);
    const res = await repo.redeemInvite("sub_2", "hash_abc", 20);
    expect(capturedUsers).toEqual(["sub_2"]);
    expect(res).toEqual({ ok: true, reason: "REDEEMED", inviteId: "inv-1" });
  });

  it("4. redeemInvite propagates COHORT_FULL cleanly", async () => {
    const { runner } = makeFakeRunner({
      executeResult: { rows: [{ ok: false, reason: "COHORT_FULL", invite_id: null }] },
    });
    const repo = new NeonBetaRepository(runner);
    const res = await repo.redeemInvite("sub_21", "hash_xyz", 20);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("COHORT_FULL");
  });

  it("5. enrollAllowlistMember returns ENROLLED for allowlisted user", async () => {
    const { runner } = makeFakeRunner({
      executeResult: { rows: [{ enrolled: true, reason: "ENROLLED", onboarded_at: null }] },
    });
    const repo = new NeonBetaRepository(runner);
    const res = await repo.enrollAllowlistMember({
      userSub: "sub_allow",
      emailHash: "hash_email",
      envAllowlisted: true,
      cohortCap: 20,
    });
    expect(res).toEqual({ enrolled: true, reason: "ENROLLED", onboardedAt: null });
  });

  it("6. insertFeedback persists row scoped to userSub", async () => {
    const { runner, capturedUsers } = makeFakeRunner({
      insertRows: [{ id: "fb-1", createdAt: new Date("2026-12-29T10:00:00Z") }],
    });
    const repo = new NeonBetaRepository(runner);
    const saved = await repo.insertFeedback({
      userSub: "sub_1",
      category: "wrong_read",
      rating: 4,
      message: "Sam missed the sarcasm in line 3.",
      redactedExcerpt: null,
    });
    expect(capturedUsers).toEqual(["sub_1"]);
    expect(saved.id).toBe("fb-1");
  });

  it("7. insertWaitlist and deleteWaitlist call controlled DB functions", async () => {
    const { runner: r1 } = makeFakeRunner({
      executeResult: { rows: [{ id: "wl-1", created: true }] },
    });
    const saved = await new NeonBetaRepository(r1).insertWaitlist({
      emailHash: "h1",
      emailMasked: "ka***@example.com",
      note: "Excited",
    });
    expect(saved).toEqual({ id: "wl-1", created: true });

    const { runner: r2 } = makeFakeRunner({
      executeResult: { rows: [{ deleted_count: 1 }] },
    });
    expect(await new NeonBetaRepository(r2).deleteWaitlist("h1")).toBe(1);
  });

  it("8. works completely independently when SYNC_ENABLED=false", async () => {
    const prev = process.env.SYNC_ENABLED;
    process.env.SYNC_ENABLED = "false";
    try {
      const { runner } = makeFakeRunner({
        executeResult: { rows: [{ active_count: 5, cohort_full: false }] },
      });
      const status = await new NeonBetaRepository(runner).getCohortStatus(20);
      expect(status).toEqual({ activeCount: 5, cohortFull: false });
    } finally {
      process.env.SYNC_ENABLED = prev;
    }
  });
});
