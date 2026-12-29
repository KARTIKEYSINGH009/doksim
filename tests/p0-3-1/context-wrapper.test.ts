import { describe, expect, it, vi } from "vitest";
import { withUserContext, type DoksimDb } from "@/lib/db";
import { NeonSyncRepository } from "@/lib/db/repository";
import type { ServerEnv } from "@/lib/env";

function makeMockDb() {
  const callOrder: string[] = [];

  const txMock = {
    execute: vi.fn(async () => {
      callOrder.push("set_config");
      return { rows: [] };
    }),
    insert: vi.fn(() => {
      callOrder.push("tx.insert");
      return {
        values: vi.fn(() => ({
          onConflictDoUpdate: vi.fn(() => ({
            returning: vi.fn(async () => [
              {
                googleSub: "sub-1",
                email: "u@example.com",
                name: "User 1",
                picture: null,
                sessionVersion: 1,
                syncOptIn: true,
                syncConsentVersion: "v1",
                syncConsentedAt: new Date(),
                syncOptedOutAt: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
          })),
          returning: vi.fn(async () => []),
        })),
      };
    }),
    update: vi.fn(() => {
      callOrder.push("tx.update");
      return {
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn(async () => [
              {
                googleSub: "sub-1",
                email: "u@example.com",
                name: "User 1",
                picture: null,
                sessionVersion: 1,
                syncOptIn: true,
                syncConsentVersion: "p0.3-v1",
                syncConsentedAt: new Date(),
                syncOptedOutAt: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]),
          })),
        })),
      };
    }),
    delete: vi.fn(() => {
      callOrder.push("tx.delete");
      return {
        where: vi.fn(() => ({
          returning: vi.fn(async () => [{ id: "case-1" }]),
        })),
      };
    }),
  };

  const dbMock = {
    transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => {
      callOrder.push("BEGIN");
      const out = await cb(txMock);
      callOrder.push("COMMIT");
      return out;
    }),
  } as unknown as DoksimDb;

  return { dbMock, txMock, callOrder };
}

const DUMMY_ENV = {
  SESSION_SIGNING_SECRET: "test_secret_at_least_32_characters_long_00001",
} as unknown as ServerEnv;

describe("P0.3.1 withUserContext transaction & single-tx audit guarantees (always-on)", () => {
  it("fails closed when userSub is empty or whitespace before touching DB", async () => {
    const { dbMock } = makeMockDb();
    await expect(withUserContext(dbMock, "", async () => "x")).rejects.toThrow(/userSub/);
    await expect(withUserContext(dbMock, "   ", async () => "x")).rejects.toThrow(/userSub/);
    expect((dbMock as unknown as { transaction: ReturnType<typeof vi.fn> }).transaction).not.toHaveBeenCalled();
  });

  it("executes set_config as the FIRST statement inside BEGIN..COMMIT before caller queries", async () => {
    const { dbMock, callOrder } = makeMockDb();
    await withUserContext(dbMock, "google-sub-abc", async () => {
      callOrder.push("caller_query");
      return true;
    });
    expect(callOrder).toEqual(["BEGIN", "set_config", "caller_query", "COMMIT"]);
  });

  it("runs setSyncOptIn and its audit_logs insert inside the EXACT same transaction", async () => {
    const { dbMock, callOrder } = makeMockDb();
    const repo = new NeonSyncRepository(dbMock, DUMMY_ENV);
    await repo.setSyncOptIn("sub-1", "p0.3-v1");
    expect(callOrder).toEqual(["BEGIN", "set_config", "tx.update", "tx.insert", "COMMIT"]);
  });

  it("runs hardDeleteUserData (delete cases + update user + audit_logs) inside one transaction", async () => {
    const { dbMock, callOrder } = makeMockDb();
    const repo = new NeonSyncRepository(dbMock, DUMMY_ENV);
    const res = await repo.hardDeleteUserData("sub-1");
    expect(res.deletedCasesCount).toBe(1);
    expect(callOrder).toEqual([
      "BEGIN",
      "set_config",
      "tx.delete",
      "tx.update",
      "tx.insert",
      "COMMIT",
    ]);
  });
});
