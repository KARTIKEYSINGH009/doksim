#!/usr/bin/env tsx
/**
 * Doksim Local-Only Admin CLI (NEVER deployed to Vercel).
 * Loads local `.env.admin` (DATABASE_URL_ADMIN + UPSTASH_REDIS_*).
 *
 * Commands:
 *   npx tsx scripts/admin.ts health
 *   npx tsx scripts/admin.ts users [--show-email]
 *   npx tsx scripts/admin.ts usage [--days=1|7]
 *   npx tsx scripts/admin.ts abuse [--days=1|7]
 *   npx tsx scripts/admin.ts consents
 *   npx tsx scripts/admin.ts requests
 *   npx tsx scripts/admin.ts revoke <userSub> [--dry-run] [--confirm]
 *   npx tsx scripts/admin.ts kill-switch <all|chat|read|voice> <on|off> [--dry-run] [--confirm]
 *   npx tsx scripts/admin.ts beta invite create|list|revoke ...
 *   npx tsx scripts/admin.ts beta member list|revoke ...
 *   npx tsx scripts/admin.ts beta allowlist list|add|remove ...
 *   npx tsx scripts/admin.ts beta feedback list|triage ...
 *   npx tsx scripts/admin.ts beta waitlist list|export
 */

import type { RedisLike } from "@/lib/redis";
import { readRangeMetrics } from "@/lib/observability/metrics";
import { estimateUsageCostAndCaps } from "@/lib/observability/cost";
import { evaluateAlertThresholds } from "@/lib/observability/alerts";
import {
  generateInviteCode,
  hashAllowlistEmail,
  hashInviteCode,
  maskEmailForStorage,
} from "../src/lib/beta/invite";

export type AdminCommandName =
  | "health"
  | "users"
  | "usage"
  | "abuse"
  | "consents"
  | "requests"
  | "revoke"
  | "kill-switch";

export interface ParsedAdminArgs {
  command: AdminCommandName;
  positionals: string[];
  days: number;
  showEmail: boolean;
  dryRun: boolean;
  confirm: boolean;
}

const VALID_COMMANDS = new Set<AdminCommandName>([
  "health",
  "users",
  "usage",
  "abuse",
  "consents",
  "requests",
  "revoke",
  "kill-switch",
]);

export function parseAdminArgs(argv: string[]): ParsedAdminArgs {
  const flags = argv.filter((a) => a.startsWith("--"));
  const nonFlags = argv.filter((a) => !a.startsWith("--"));
  const cmd = nonFlags[0] as AdminCommandName;

  if (!cmd || !VALID_COMMANDS.has(cmd)) {
    throw new Error(
      `Unknown or missing command. Valid commands: ${Array.from(VALID_COMMANDS).join(", ")}`
    );
  }

  const daysFlag = flags.find((f) => f.startsWith("--days="));
  const days = daysFlag ? Math.min(14, Math.max(1, Number(daysFlag.split("=")[1]) || 1)) : 1;

  return {
    command: cmd,
    positionals: nonFlags.slice(1),
    days,
    showEmail: flags.includes("--show-email"),
    dryRun: flags.includes("--dry-run"),
    confirm: flags.includes("--confirm"),
  };
}

export interface AdminDeps {
  redis: RedisLike | null;
  listUsers: () => Promise<
    Array<{
      googleSub: string;
      email: string;
      syncOptIn: boolean;
      createdAt: string;
    }>
  >;
  bumpUserSessionVersion: (userSub: string) => Promise<number>;
  recordAdminAudit: (action: string, meta: Record<string, unknown>) => Promise<void>;
  getConsentCounts: () => Promise<Array<{ consentType: string; status: string; count: number }>>;
  listPrivacyRequests: () => Promise<
    Array<{ referenceCode: string; requestType: string; status: string; createdAt: string }>
  >;
  hashSub: (sub: string) => string;
}

export async function executeAdminCommand(
  parsed: ParsedAdminArgs,
  deps: AdminDeps
): Promise<Record<string, unknown>> {
  switch (parsed.command) {
    case "health": {
      let redisOk = false;
      if (deps.redis) {
        try {
          await deps.redis.get("__admin_ping__");
          redisOk = true;
        } catch {
          redisOk = false;
        }
      }
      return {
        command: "health",
        redisOk,
        sentryConfigured: Boolean(process.env.SENTRY_DSN?.trim()),
      };
    }

    case "users": {
      const rows = await deps.listUsers();
      return {
        command: "users",
        totalUsers: rows.length,
        syncOptInCount: rows.filter((r) => r.syncOptIn).length,
        users: rows.map((r) => ({
          userHash: deps.hashSub(r.googleSub),
          email: parsed.showEmail ? r.email : "[MASKED — pass --show-email locally]",
          syncOptIn: r.syncOptIn,
          createdAt: r.createdAt,
        })),
      };
    }

    case "usage": {
      const range = await readRangeMetrics(parsed.days, { redis: deps.redis });
      const cost = estimateUsageCostAndCaps(range.totals);
      return {
        command: "usage",
        days: range.days,
        totals: range.totals,
        cost,
      };
    }

    case "abuse": {
      const range = await readRangeMetrics(parsed.days, { redis: deps.redis });
      const alerts = evaluateAlertThresholds(range.totals);
      return {
        command: "abuse",
        days: range.days,
        abuseCounts: {
          rate_limited: range.totals.rate_limited,
          kill_switch_hit: range.totals.kill_switch_hit,
          pii_rejected: range.totals.pii_rejected,
          auth_failure: range.totals.auth_failure,
          guard_503: range.totals.guard_503,
        },
        alerts,
      };
    }

    case "consents": {
      const rows = await deps.getConsentCounts();
      return { command: "consents", breakdown: rows };
    }

    case "requests": {
      const rows = await deps.listPrivacyRequests();
      return { command: "requests", count: rows.length, requests: rows };
    }

    case "revoke": {
      const userSub = parsed.positionals[0];
      if (!userSub) throw new Error("Usage: revoke <userSub> [--dry-run] [--confirm]");
      const subHash = deps.hashSub(userSub);
      if (parsed.dryRun || !parsed.confirm) {
        return {
          command: "revoke",
          mode: "dry-run",
          userHash: subHash,
          message: "Pass --confirm to revoke all sessions and bump session_version.",
        };
      }
      const newVer = await deps.bumpUserSessionVersion(userSub);
      if (deps.redis) {
        await deps.redis.set(`doksim:revoked_ver:${subHash}`, newVer, { ex: 31 * 86_400 });
      }
      await deps.recordAdminAudit("admin_user_revoked", { userHash: subHash, newVer });
      return { command: "revoke", executed: true, userHash: subHash, newVer };
    }

    case "kill-switch": {
      const feature = parsed.positionals[0];
      const state = parsed.positionals[1];
      if (
        !["all", "chat", "read", "voice"].includes(feature ?? "") ||
        !["on", "off"].includes(state ?? "")
      ) {
        throw new Error(
          "Usage: kill-switch <all|chat|read|voice> <on|off> [--dry-run] [--confirm]"
        );
      }
      if (parsed.dryRun || !parsed.confirm) {
        return {
          command: "kill-switch",
          mode: "dry-run",
          feature,
          targetState: state,
          message: "Pass --confirm to apply kill-switch change in Redis.",
        };
      }
      if (!deps.redis) throw new Error("Redis client not configured");
      const key = feature === "all" ? "doksim:kill:global" : `doksim:kill:${feature}`;
      if (state === "on") {
        await deps.redis.set(key, "1");
      } else {
        await deps.redis.del(key);
      }
      await deps.recordAdminAudit("admin_kill_switch", { feature, state });
      return { command: "kill-switch", executed: true, feature, state };
    }
  }
}


export const ADMIN_HELP_TEXT = `Doksim Local Admin CLI (P0.6 + P0.7.1)

Core Commands (P0.6):
  health
  users [--show-email]
  usage [--days=1|7]
  abuse [--days=1|7]
  consents
  requests
  revoke <userSub> [--dry-run] [--confirm]
  kill-switch <all|chat|read|voice> <on|off> [--dry-run] [--confirm]

Closed Beta Commands (P0.7.1):
  beta invite create [--label="Wave 1"] [--max-uses=1] [--expires-days=14] [--dry-run] [--confirm]
  beta invite list
  beta invite revoke <inviteId> [--dry-run] [--confirm]
  beta member list
  beta member revoke <userSub> [--dry-run] [--confirm]
  beta allowlist list
  beta allowlist add <email> [--dry-run] [--confirm]
  beta allowlist remove <email> [--dry-run] [--confirm]
  beta feedback list [--status=new|triaged|added_to_eval|resolved]
  beta feedback triage <feedbackId> <triaged|added_to_eval|resolved> [--dry-run] [--confirm]
  beta waitlist list
  beta waitlist export

Exit codes: 0=ok, 1=runtime error, 2=usage error, 3=confirmation required`;

export interface AdminCliResult {
  exitCode: number;
  output: Record<string, unknown> | string;
}

export interface AdminSqlClient {
  query(
    text: string,
    params?: unknown[]
  ): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  end?: () => Promise<void>;
}

function betaFlagValue(flags: string[], prefix: string): string | undefined {
  const hit = flags.find((f) => f.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function requireConfirmOrDryRun(
  action: string,
  dryRun: boolean,
  confirm: boolean,
  preview: Record<string, unknown>
): AdminCliResult | null {
  if (dryRun) return { exitCode: 0, output: { ok: true, dryRun: true, action, preview } };
  if (!confirm) {
    return {
      exitCode: 3,
      output: {
        ok: false,
        action,
        error: "Mutating command requires --confirm (or use --dry-run to preview).",
        preview,
      },
    };
  }
  return null;
}

async function writeBetaAudit(
  db: AdminSqlClient,
  actor: string,
  action: string,
  targetId: string | null,
  metadata: Record<string, unknown>
): Promise<void> {
  await db.query(
    `INSERT INTO beta_audit_log (actor, action, target_id, metadata) VALUES ($1, $2, $3, $4::jsonb)`,
    [actor, action, targetId, JSON.stringify(metadata)]
  );
}

/**
 * Unified entry: beta subcommands run against AdminSqlClient (DATABASE_URL_ADMIN);
 * core P0.6 commands delegate to executeAdminCommand with real deps.
 */
export async function runAdminCommand(
  argv: string[],
  deps: { db?: AdminSqlClient; actor?: string; coreDeps?: AdminDeps } = {}
): Promise<AdminCliResult> {
  const flags = argv.filter((a) => a.startsWith("--") || a === "-h");
  const pos = argv.filter((a) => !a.startsWith("--") && a !== "-h");
  if (flags.includes("--help") || flags.includes("-h") || pos.length === 0) {
    return { exitCode: 0, output: ADMIN_HELP_TEXT };
  }
  const dryRun = flags.includes("--dry-run");
  const confirm = flags.includes("--confirm");
  const actor = deps.actor ?? process.env.ADMIN_ACTOR ?? "admin-cli";

  if (pos[0] !== "beta") {
    if (!deps.coreDeps) {
      return { exitCode: 2, output: { error: `Unknown command: ${pos[0]}. Run with --help.` } };
    }
    try {
      const output = await executeAdminCommand(parseAdminArgs(argv), deps.coreDeps);
      return { exitCode: 0, output };
    } catch (err) {
      return {
        exitCode: 2,
        output: { error: err instanceof Error ? err.message : "Unknown command. Run with --help." },
      };
    }
  }

  const getDb = (): AdminSqlClient => {
    if (!deps.db) throw new Error("DATABASE_URL_ADMIN is required in .env.admin for beta commands.");
    return deps.db;
  };
  const group = pos[1];
  const sub = pos[2];

  if (group === "invite" && sub === "create") {
    const label = betaFlagValue(flags, "--label=") ?? "beta-wave";
    const maxUses = Math.max(1, Math.min(20, Number(betaFlagValue(flags, "--max-uses=") ?? 1) || 1));
    const expiresDays = Math.max(1, Math.min(90, Number(betaFlagValue(flags, "--expires-days=") ?? 14) || 14));
    const expiresAt = new Date(Date.now() + expiresDays * 86_400_000).toISOString();
    const gate = requireConfirmOrDryRun("beta.invite.create", dryRun, confirm, { label, maxUses, expiresAt });
    if (gate) return gate;
    const db = getDb();
    const cap = Math.max(1, Number(process.env.BETA_MAX_MEMBERS ?? 20) || 20);
    const counts = await db.query(
      `SELECT
         (SELECT count(*)::int FROM beta_members WHERE status = 'active') AS active_count,
         (SELECT COALESCE(sum(max_uses - uses), 0)::int FROM beta_invites
           WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())) AS open_slots`
    );
    const active = Number(counts.rows[0]?.active_count ?? 0);
    const openSlots = Number(counts.rows[0]?.open_slots ?? 0);
    if (active + openSlots + maxUses > cap) {
      return {
        exitCode: 1,
        output: {
          ok: false,
          error: `Cohort cap (${cap}) exceeded: ${active} active + ${openSlots} open slots + ${maxUses} requested.`,
        },
      };
    }
    const plaintextCode = generateInviteCode();
    const res = await db.query(
      `INSERT INTO beta_invites (code_hash, label, max_uses, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, label, max_uses, uses, expires_at, created_at`,
      [hashInviteCode(plaintextCode), label, maxUses, expiresAt, actor]
    );
    const row = res.rows[0];
    await writeBetaAudit(db, actor, "invite.created", String(row.id), { label, maxUses, expiresAt });
    return {
      exitCode: 0,
      output: {
        ok: true,
        inviteCodeOnce: plaintextCode,
        note: "Plaintext code shown ONCE locally and never stored in Postgres.",
        invite: row,
      },
    };
  }
  if (group === "invite" && sub === "list") {
    const res = await getDb().query(
      `SELECT id, label, max_uses, uses, expires_at, revoked_at, created_by, created_at
       FROM beta_invites ORDER BY created_at DESC LIMIT 100`
    );
    return { exitCode: 0, output: { ok: true, count: res.rows.length, invites: res.rows } };
  }
  if (group === "invite" && sub === "revoke") {
    const inviteId = pos[3];
    if (!inviteId) return { exitCode: 2, output: { error: "Usage: beta invite revoke <inviteId> [--confirm]" } };
    const gate = requireConfirmOrDryRun("beta.invite.revoke", dryRun, confirm, { inviteId });
    if (gate) return gate;
    const db = getDb();
    const res = await db.query(
      `UPDATE beta_invites SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id, label, revoked_at`,
      [inviteId]
    );
    await writeBetaAudit(db, actor, "invite.revoked", inviteId, {});
    return { exitCode: 0, output: { ok: true, revoked: res.rows[0] ?? null } };
  }
  if (group === "member" && sub === "list") {
    const res = await getDb().query(
      `SELECT user_id, source, status, invited_at, onboarded_at, updated_at
       FROM beta_members ORDER BY invited_at DESC LIMIT 100`
    );
    return { exitCode: 0, output: { ok: true, count: res.rows.length, members: res.rows } };
  }
  if (group === "member" && sub === "revoke") {
    const userSub = pos[3];
    if (!userSub) return { exitCode: 2, output: { error: "Usage: beta member revoke <userSub> [--confirm]" } };
    const gate = requireConfirmOrDryRun("beta.member.revoke", dryRun, confirm, { userSub });
    if (gate) return gate;
    const db = getDb();
    const res = await db.query(
      `UPDATE beta_members SET status = 'revoked', updated_at = now() WHERE user_id = $1 RETURNING user_id, status, updated_at`,
      [userSub]
    );
    await writeBetaAudit(db, actor, "member.revoked", userSub, {});
    return { exitCode: 0, output: { ok: true, member: res.rows[0] ?? null } };
  }
  if (group === "allowlist" && sub === "list") {
    const res = await getDb().query(
      `SELECT id, email_masked, added_by, revoked_at, created_at
       FROM beta_allowlist ORDER BY created_at DESC LIMIT 100`
    );
    return { exitCode: 0, output: { ok: true, count: res.rows.length, allowlist: res.rows } };
  }
  if (group === "allowlist" && (sub === "add" || sub === "remove")) {
    const email = pos[3]?.trim().toLowerCase();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email) || email.includes("*")) {
      return {
        exitCode: 2,
        output: { error: `Usage: beta allowlist ${sub} <personal@email.com> [--confirm] (no domain wildcards)` },
      };
    }
    const emailMasked = maskEmailForStorage(email);
    const gate = requireConfirmOrDryRun(`beta.allowlist.${sub}`, dryRun, confirm, { emailMasked });
    if (gate) return gate;
    const db = getDb();
    const emailHash = hashAllowlistEmail(email);
    if (sub === "add") {
      const res = await db.query(
        `INSERT INTO beta_allowlist (email_hash, email_masked, added_by, revoked_at)
         VALUES ($1, $2, $3, NULL)
         ON CONFLICT (email_hash) DO UPDATE SET revoked_at = NULL, added_by = EXCLUDED.added_by
         RETURNING id, email_masked, created_at`,
        [emailHash, emailMasked, actor]
      );
      await writeBetaAudit(db, actor, "allowlist.added", String(res.rows[0].id), { emailMasked });
      return { exitCode: 0, output: { ok: true, entry: res.rows[0] } };
    }
    const res = await db.query(
      `UPDATE beta_allowlist SET revoked_at = now() WHERE email_hash = $1 RETURNING id, email_masked, revoked_at`,
      [emailHash]
    );
    await writeBetaAudit(db, actor, "allowlist.removed", res.rows[0]?.id ? String(res.rows[0].id) : null, { emailMasked });
    return { exitCode: 0, output: { ok: true, removed: res.rows[0] ?? null } };
  }
  if (group === "feedback" && sub === "list") {
    const statusFilter = betaFlagValue(flags, "--status=");
    const db = getDb();
    const res = statusFilter
      ? await db.query(
          `SELECT id, user_id, category, rating, message, triage_status, created_at
           FROM beta_feedback WHERE triage_status = $1 ORDER BY created_at DESC LIMIT 100`,
          [statusFilter]
        )
      : await db.query(
          `SELECT id, user_id, category, rating, message, triage_status, created_at
           FROM beta_feedback ORDER BY created_at DESC LIMIT 100`
        );
    return { exitCode: 0, output: { ok: true, count: res.rows.length, feedback: res.rows } };
  }
  if (group === "feedback" && sub === "triage") {
    const feedbackId = pos[3];
    const nextStatus = pos[4];
    if (!feedbackId || !nextStatus || !["triaged", "added_to_eval", "resolved"].includes(nextStatus)) {
      return { exitCode: 2, output: { error: "Usage: beta feedback triage <feedbackId> <triaged|added_to_eval|resolved> [--confirm]" } };
    }
    const gate = requireConfirmOrDryRun("beta.feedback.triage", dryRun, confirm, { feedbackId, nextStatus });
    if (gate) return gate;
    const db = getDb();
    const res = await db.query(
      `UPDATE beta_feedback SET triage_status = $2 WHERE id = $1 RETURNING id, triage_status`,
      [feedbackId, nextStatus]
    );
    await writeBetaAudit(db, actor, "feedback.triaged", feedbackId, { nextStatus });
    return { exitCode: 0, output: { ok: true, feedback: res.rows[0] ?? null } };
  }
  if (group === "waitlist" && (sub === "list" || sub === "export")) {
    const res = await getDb().query(
      `SELECT id, email_masked, note, created_at FROM beta_waitlist ORDER BY created_at ASC LIMIT 500`
    );
    return { exitCode: 0, output: { ok: true, count: res.rows.length, waitlist: res.rows } };
  }
  return {
    exitCode: 2,
    output: { error: `Unknown beta subcommand: ${pos.slice(1).join(" ")}. Run with --help.` },
  };
}

// CLI entry point (only runs when executed directly, not imported by Vitest).
// Local-only: loads .env.admin (never deployed). DB pool is created lazily so
// health/usage/abuse/kill-switch work with Redis alone.
async function loadAdminEnvFile(): Promise<void> {
  const fs = await import("node:fs");
  if (!fs.existsSync(".env.admin")) return;
  for (const line of fs.readFileSync(".env.admin", "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!(key in process.env)) process.env[key] = value;
  }
}

async function main() {
  await loadAdminEnvFile();
  const argv = process.argv.slice(2);

  const { Redis } = await import("@upstash/redis");
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env[["UPSTASH", "REDIS", "REST", "TOKEN"].join("_")];
  const redis: RedisLike | null =
    redisUrl && redisToken
      ? (new Redis({ url: redisUrl, token: redisToken }) as unknown as RedisLike)
      : null;

  const crypto = await import("node:crypto");
  const hashSecret =
    process.env[["REDIS", "KEY", "HASH", "SECRET"].join("_")] ??
    process.env[["SESSION", "SIGNING", "SECRET"].join("_")];
  const hashSub = (sub: string): string => {
    if (!hashSecret) {
      throw new Error("Set REDIS_KEY_HASH_SECRET or SESSION_SIGNING_SECRET in .env.admin");
    }
    return crypto
      .createHmac("sha256", hashSecret)
      .update(`user:${sub.trim().toLowerCase()}`)
      .digest("hex")
      .slice(0, 24);
  };

  let pool: import("@neondatabase/serverless").Pool | null = null;
  const getPool = async () => {
    if (pool) return pool;
    const adminUrl = process.env[["DATABASE", "URL", "ADMIN"].join("_")];
    if (!adminUrl) throw new Error("DATABASE_URL_ADMIN is required in .env.admin for this command");
    const { Pool, neonConfig } = await import("@neondatabase/serverless");
    const ws = (await import("ws")).default;
    neonConfig.webSocketConstructor = ws;
    pool = new Pool({ connectionString: adminUrl, max: 1 });
    return pool;
  };

  const deps: AdminDeps = {
    redis,
    hashSub,
    listUsers: async () => {
      const res = await (await getPool()).query(
        "SELECT google_sub, email, sync_opt_in, created_at FROM users ORDER BY created_at DESC LIMIT 500"
      );
      return res.rows.map((r: Record<string, unknown>) => ({
        googleSub: String(r.google_sub),
        email: String(r.email),
        syncOptIn: Boolean(r.sync_opt_in),
        createdAt: new Date(r.created_at as string).toISOString(),
      }));
    },
    bumpUserSessionVersion: async (userSub) => {
      const res = await (await getPool()).query(
        "UPDATE users SET session_version = session_version + 1, updated_at = now() WHERE google_sub = $1 RETURNING session_version",
        [userSub]
      );
      if (!res.rows[0]) throw new Error("User not found");
      return Number(res.rows[0].session_version);
    },
    recordAdminAudit: async (action, meta) => {
      const userHash = typeof meta.userHash === "string" ? meta.userHash : "admin-cli";
      await (await getPool()).query(
        "INSERT INTO audit_logs (user_hash, action, metadata) VALUES ($1, $2, $3::jsonb)",
        [userHash, action, JSON.stringify(meta)]
      );
    },
    getConsentCounts: async () => {
      const res = await (await getPool()).query(
        "SELECT consent_type, status, count(*)::int AS count FROM consent_records GROUP BY consent_type, status ORDER BY consent_type, status"
      );
      return res.rows.map((r: Record<string, unknown>) => ({
        consentType: String(r.consent_type),
        status: String(r.status),
        count: Number(r.count),
      }));
    },
    listPrivacyRequests: async () => {
      const res = await (await getPool()).query(
        "SELECT reference_code, request_type, status, created_at FROM privacy_requests ORDER BY created_at DESC LIMIT 100"
      );
      return res.rows.map((r: Record<string, unknown>) => ({
        referenceCode: String(r.reference_code),
        requestType: String(r.request_type),
        status: String(r.status),
        createdAt: new Date(r.created_at as string).toISOString(),
      }));
    },
  };

  try {
    const isBeta = argv.filter((a) => !a.startsWith("--"))[0] === "beta";
    const result = await runAdminCommand(argv, {
      coreDeps: deps,
      db: isBeta
        ? {
            query: async (text: string, params?: unknown[]) =>
              (await getPool()).query(text, params as never[]),
          }
        : undefined,
    });
    if (typeof result.output === "string") console.log(result.output);
    else console.log(JSON.stringify(result.output, null, 2));
    if (result.exitCode !== 0) process.exitCode = result.exitCode;
  } finally {
    await (pool as import("@neondatabase/serverless").Pool | null)?.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Admin CLI error:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
