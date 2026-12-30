#!/usr/bin/env tsx
/**
 * Doksim P0.7 Admin CLI Extensions (local-only with `.env.admin`, never deployed).
 *
 * Commands:
 *   npx tsx scripts/admin-beta.ts invite create [--label="Wave 1"] [--max-uses=1] [--expires-days=14] [--dry-run] [--confirm]
 *   npx tsx scripts/admin-beta.ts invite list
 *   npx tsx scripts/admin-beta.ts invite revoke <inviteId> [--confirm]
 *   npx tsx scripts/admin-beta.ts member list
 *   npx tsx scripts/admin-beta.ts member revoke <userSub> [--confirm]
 *   npx tsx scripts/admin-beta.ts feedback list [--status=new]
 *   npx tsx scripts/admin-beta.ts feedback triage <feedbackId> <triaged|added_to_eval|resolved> [--confirm]
 *   npx tsx scripts/admin-beta.ts waitlist export
 */

import { generateInviteCode, hashInviteCode } from "../src/lib/beta/invite";

export interface BetaAdminDeps {
  cohortCap: number;
  countActiveMembers: () => Promise<number>;
  countOpenInviteSlots: () => Promise<number>;
  insertInvite: (row: {
    codeHash: string;
    label: string;
    maxUses: number;
    expiresAt: string | null;
  }) => Promise<{ id: string }>;
  revokeInvite: (inviteId: string) => Promise<void>;
  revokeMember: (userSub: string) => Promise<void>;
  triageFeedback: (feedbackId: string, status: string) => Promise<void>;
  recordAudit: (action: string, meta: Record<string, unknown>) => Promise<void>;
}

export async function runBetaAdminCommand(
  argv: string[],
  deps: BetaAdminDeps
): Promise<Record<string, unknown>> {
  const flags = argv.filter((a) => a.startsWith("--"));
  const pos = argv.filter((a) => !a.startsWith("--"));
  const group = pos[0];
  const sub = pos[1];
  const dryRun = flags.includes("--dry-run");
  const confirm = flags.includes("--confirm");

  const getFlag = (prefix: string) =>
    flags.find((f) => f.startsWith(prefix))?.slice(prefix.length);

  if (group === "invite" && sub === "create") {
    const label = getFlag("--label=") ?? "beta-wave";
    const maxUses = Math.max(1, Math.min(20, Number(getFlag("--max-uses=") ?? 1)));
    const expiresDays = Number(getFlag("--expires-days=") ?? 14);
    const active = await deps.countActiveMembers();
    const openSlots = await deps.countOpenInviteSlots();

    if (active + openSlots + maxUses > deps.cohortCap) {
      throw new Error(
        `Cohort cap (${deps.cohortCap}) exceeded: ${active} active + ${openSlots} open slots + ${maxUses} requested.`
      );
    }

    if (dryRun || !confirm) {
      return {
        command: "invite create",
        mode: "dry-run",
        label,
        maxUses,
        activeMembers: active,
        cohortCap: deps.cohortCap,
        message: "Pass --confirm to create invite code (plaintext shown once locally).",
      };
    }

    const plaintextCode = generateInviteCode();
    const codeHash = hashInviteCode(plaintextCode);
    const expiresAt =
      expiresDays > 0
        ? new Date(Date.now() + expiresDays * 86_400_000).toISOString()
        : null;

    const inserted = await deps.insertInvite({ codeHash, label, maxUses, expiresAt });
    await deps.recordAudit("admin_beta_invite_created", {
      inviteId: inserted.id,
      label,
      maxUses,
    });

    return {
      command: "invite create",
      executed: true,
      inviteId: inserted.id,
      // Shown ONCE locally for Kartikey to copy to WhatsApp/email; never stored in DB
      shareableCodeOnce: plaintextCode,
      expiresAt,
    };
  }

  if (group === "member" && sub === "revoke") {
    const userSub = pos[2];
    if (!userSub) throw new Error("Usage: member revoke <userSub> [--confirm]");
    if (dryRun || !confirm) {
      return { command: "member revoke", mode: "dry-run", userSub };
    }
    await deps.revokeMember(userSub);
    await deps.recordAudit("admin_beta_member_revoked", { target: "redacted" });
    return { command: "member revoke", executed: true };
  }

  if (group === "feedback" && sub === "triage") {
    const id = pos[2];
    const status = pos[3];
    if (!id || !["triaged", "added_to_eval", "resolved"].includes(status ?? "")) {
      throw new Error("Usage: feedback triage <id> <triaged|added_to_eval|resolved> [--confirm]");
    }
    if (dryRun || !confirm) {
      return { command: "feedback triage", mode: "dry-run", id, status };
    }
    await deps.triageFeedback(id, status);
    return { command: "feedback triage", executed: true, id, status };
  }

  throw new Error(`Unsupported beta admin command: ${pos.join(" ")}`);
}
