import { describe, expect, it, vi } from "vitest";
import { ADMIN_HELP_TEXT, runAdminCommand, type AdminSqlClient } from "../../scripts/admin";

function makeFakeDb(rows: Array<Record<string, unknown>> = []): {
  db: AdminSqlClient;
  calls: Array<{ text: string; params?: unknown[] }>;
} {
  const calls: Array<{ text: string; params?: unknown[] }> = [];
  const db: AdminSqlClient = {
    query: vi.fn(async (text: string, params?: unknown[]) => {
      calls.push({ text, params });
      return { rows, rowCount: rows.length };
    }),
  };
  return { db, calls };
}

describe("P0.7.1 Unified Admin CLI (scripts/admin.ts)", () => {
  it("1. --help returns exitCode 0 and lists core + beta commands", async () => {
    const res = await runAdminCommand(["--help"]);
    expect(res.exitCode).toBe(0);
    expect(res.output).toBe(ADMIN_HELP_TEXT);
    expect(String(res.output)).toContain("beta invite create");
    expect(String(res.output)).toContain("beta allowlist add");
  });

  it("2. beta invite create --dry-run previews without DB writes (exitCode 0)", async () => {
    const { db, calls } = makeFakeDb();
    const res = await runAdminCommand(
      ["beta", "invite", "create", "--label=Wave1", "--max-uses=2", "--dry-run"],
      { db }
    );
    expect(res.exitCode).toBe(0);
    expect((res.output as Record<string, unknown>).dryRun).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("3. mutating command without --confirm exits with code 3", async () => {
    const { db, calls } = makeFakeDb();
    const res = await runAdminCommand(["beta", "member", "revoke", "sub_123"], { db });
    expect(res.exitCode).toBe(3);
    expect(calls).toHaveLength(0);
  });

  it("4. beta invite create --confirm inserts hashed invite and writes audit log", async () => {
    const { db, calls } = makeFakeDb([
      { id: "inv-uuid-1", label: "Wave1", max_uses: 1, uses: 0 },
    ]);
    const res = await runAdminCommand(
      ["beta", "invite", "create", "--label=Wave1", "--confirm"],
      { db, actor: "kartikey" }
    );
    expect(res.exitCode).toBe(0);
    const out = res.output as Record<string, unknown>;
    expect(String(out.inviteCodeOnce)).toMatch(/^DOK-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // Cohort-slot check runs before insert (active + open slots + requested <= cap).
    expect(calls).toHaveLength(3);
    expect(calls[0].text).toContain("beta_members");
    expect(calls[1].text).toContain("INSERT INTO beta_invites");
    expect(calls[2].text).toContain("INSERT INTO beta_audit_log");
  });

  it("5. beta allowlist add rejects domain wildcard and accepts personal email", async () => {
    const { db } = makeFakeDb([{ id: "al-1", email_masked: "te***@example.com" }]);
    const bad = await runAdminCommand(["beta", "allowlist", "add", "@example.com", "--confirm"], { db });
    expect(bad.exitCode).toBe(2);

    const ok = await runAdminCommand(
      ["beta", "allowlist", "add", "tester@example.com", "--confirm"],
      { db }
    );
    expect(ok.exitCode).toBe(0);
  });

  it("6. unknown command returns exitCode 2", async () => {
    const res = await runAdminCommand(["beta", "unknown-sub"]);
    expect(res.exitCode).toBe(2);
  });
});
