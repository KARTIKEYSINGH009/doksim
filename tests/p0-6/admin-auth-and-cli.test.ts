import { describe, expect, it, vi } from "vitest";
import { requireAdminSession } from "@/lib/observability/admin-auth";
import {
  executeAdminCommand,
  parseAdminArgs,
  type AdminDeps,
} from "../../scripts/admin";
import type { RedisLike } from "@/lib/redis";

function makeFakeDeps() {
  const store = new Map<string, string | number>();
  const audits: Array<{ action: string; meta: Record<string, unknown> }> = [];
  const redis: RedisLike = {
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
    async eval() {
      throw new Error("eval not used in admin CLI tests");
    },
  };

  const deps: AdminDeps = {
    redis,
    listUsers: vi.fn(async () => [
      {
        googleSub: "sub-1",
        email: "beta@example.com",
        syncOptIn: false,
        createdAt: "2026-12-29T00:00:00Z",
      },
    ]),
    bumpUserSessionVersion: vi.fn(async () => 2),
    recordAdminAudit: vi.fn(async (action, meta) => {
      audits.push({ action, meta });
    }),
    getConsentCounts: vi.fn(async () => [
      { consentType: "ai_processing", status: "granted", count: 5 },
    ]),
    listPrivacyRequests: vi.fn(async () => []),
    hashSub: (s) => `hash_${s}`,
  };
  return { deps, store, audits };
}

describe("P0.6 Admin Auth Gate & CLI", () => {
  it("returns 401 for guest and 403 for non-admin or empty ADMIN_EMAILS (fail-closed)", async () => {
    const guest = await requireAdminSession({
      sessionOverride: null,
      adminEmailsRaw: "admin@example.com",
    });
    expect(guest.ok).toBe(false);
    expect(guest.errorResponse?.status).toBe(401);

    const nonAdmin = await requireAdminSession({
      sessionOverride: { sub: "u1", ver: 1, iat: 0, exp: 0, abs_exp: 0, user: { sub: "u1", email: "user@example.com", name: "User" } },
      adminEmailsRaw: "admin@example.com",
    });
    expect(nonAdmin.ok).toBe(false);
    expect(nonAdmin.errorResponse?.status).toBe(403);

    const emptyAllowlist = await requireAdminSession({
      sessionOverride: { sub: "u1", ver: 1, iat: 0, exp: 0, abs_exp: 0, user: { sub: "u1", email: "admin@example.com", name: "Admin" } },
      adminEmailsRaw: "",
    });
    expect(emptyAllowlist.ok).toBe(false);
    expect(emptyAllowlist.errorResponse?.status).toBe(403);
  });

  it("allows allowlisted admin email case-insensitively", async () => {
    const ok = await requireAdminSession({
      sessionOverride: { sub: "u1", ver: 1, iat: 0, exp: 0, abs_exp: 0, user: { sub: "u1", email: "ADMIN@Example.com", name: "Founder" } },
      adminEmailsRaw: "other@example.com, admin@example.com",
    });
    expect(ok.ok).toBe(true);
  });

  it("parses CLI arguments cleanly and rejects unknown commands", () => {
    const parsed = parseAdminArgs(["usage", "--days=7", "--show-email"]);
    expect(parsed.command).toBe("usage");
    expect(parsed.days).toBe(7);
    expect(parsed.showEmail).toBe(true);
    expect(() => parseAdminArgs(["invalid-cmd"])).toThrow();
  });

  it("CLI users command masks emails by default and reveals only with --show-email", async () => {
    const { deps } = makeFakeDeps();
    const masked = await executeAdminCommand(parseAdminArgs(["users"]), deps);
    expect(JSON.stringify(masked)).not.toContain("beta@example.com");

    const shown = await executeAdminCommand(parseAdminArgs(["users", "--show-email"]), deps);
    expect(JSON.stringify(shown)).toContain("beta@example.com");
  });

  it("CLI revoke defaults to dry-run without mutating Redis/DB unless --confirm is passed", async () => {
    const { deps, store, audits } = makeFakeDeps();
    const dry = await executeAdminCommand(parseAdminArgs(["revoke", "sub-1", "--dry-run"]), deps);
    expect(dry.mode).toBe("dry-run");
    expect(store.size).toBe(0);
    expect(audits).toHaveLength(0);

    const exec = await executeAdminCommand(parseAdminArgs(["revoke", "sub-1", "--confirm"]), deps);
    expect(exec.executed).toBe(true);
    expect(store.get("doksim:revoked_ver:hash_sub-1")).toBe(2);
    expect(audits[0].action).toBe("admin_user_revoked");
  });

  it("CLI kill-switch toggles Redis key with --confirm and records audit event", async () => {
    const { deps, store, audits } = makeFakeDeps();
    await executeAdminCommand(parseAdminArgs(["kill-switch", "voice", "on", "--confirm"]), deps);
    expect(store.get("doksim:kill:voice")).toBe("1");
    expect(audits[0].action).toBe("admin_kill_switch");
  });
});
