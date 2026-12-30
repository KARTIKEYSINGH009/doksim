import { desc, eq, sql } from "drizzle-orm";
import { getBetaDb, withUserContext, type DoksimDb, type DoksimTx } from "@/lib/db";
import { users } from "@/lib/db/schema";
import {
  betaFeedback,
  betaMembers,
  type BetaFeedbackCategory,
  type BetaFeedbackTriageStatus,
  type BetaMemberSource,
  type BetaMemberStatus,
} from "@/lib/db/beta-schema";

export interface BetaMemberRecord {
  userId: string;
  source: BetaMemberSource;
  status: BetaMemberStatus;
  onboardedAt: string | null;
}

export interface RedeemResult {
  ok: boolean;
  reason:
    | "REDEEMED"
    | "ALREADY_MEMBER"
    | "ALREADY_REVOKED"
    | "COHORT_FULL"
    | "INVALID_OR_UNAVAILABLE";
  inviteId?: string | null;
}

export interface AllowlistEnrollResult {
  enrolled: boolean;
  reason: "ENROLLED" | "ALREADY_MEMBER" | "ALREADY_REVOKED" | "COHORT_FULL" | "NOT_ALLOWLISTED";
  onboardedAt: string | null;
}

export interface CohortStatusResult {
  activeCount: number;
  cohortFull: boolean;
}

export interface BetaUserProfile { email: string; name: string }

export interface FeedbackInsertInput {
  userSub: string;
  profile?: BetaUserProfile;
  category: BetaFeedbackCategory;
  rating: number | null;
  message: string;
  redactedExcerpt: string | null;
}

export interface FeedbackRecord {
  id: string;
  userId: string;
  category: BetaFeedbackCategory;
  rating: number | null;
  message: string;
  redactedExcerpt: string | null;
  triageStatus: BetaFeedbackTriageStatus;
  createdAt: string;
}

export interface BetaRepository {
  getMember(userSub: string): Promise<BetaMemberRecord | null>;
  getCohortStatus(cohortCap: number): Promise<CohortStatusResult>;
  enrollAllowlistMember(params: {
    userSub: string;
    profile?: BetaUserProfile;
    emailHash: string | null;
    envAllowlisted: boolean;
    cohortCap: number;
  }): Promise<AllowlistEnrollResult>;
  redeemInvite(
    userSub: string,
    codeHash: string,
    cohortCap: number,
    profile?: BetaUserProfile
  ): Promise<RedeemResult>;
  markOnboarded(userSub: string): Promise<string>;
  insertFeedback(input: FeedbackInsertInput): Promise<{ id: string; createdAt: string }>;
  listMyFeedback(userSub: string, limit?: number): Promise<FeedbackRecord[]>;
  insertWaitlist(params: {
    emailHash: string;
    emailMasked: string;
    note: string | null;
  }): Promise<{ id: string; created: boolean }>;
  deleteWaitlist(emailHash: string): Promise<number>;
}

/**
 * Minimal transaction runner interface matching P0.3.1 `withUserContext`.
 * Allows deterministic unit testing with a fake tx runner AND real Neon WebSocket Pool execution.
 */
export type UserContextRunner = <T>(
  userSub: string,
  fn: (tx: DoksimTx) => Promise<T>
) => Promise<T>;

export class BetaStoreUnavailableError extends Error {
  constructor() {
    super("Beta storage is not available yet.");
    this.name = "BetaStoreUnavailableError";
  }
}

function defaultRunner(): UserContextRunner {
  return async (userSub, fn) => {
    const db = getBetaDb();
    if (!db) throw new BetaStoreUnavailableError();
    return withUserContext(db, userSub, fn);
  };
}

export function betaRunnerForDb(db: DoksimDb): UserContextRunner {
  return (userSub, fn) => withUserContext(db, userSub, fn);
}

/**
 * Real Neon Postgres BetaRepository backed by P0.3.1 `withUserContext` interactive transactions.
 *
 * CRITICAL: Completely independent of `SYNC_ENABLED`.
 * Beta membership/invites/feedback/waitlist ALWAYS use Neon via `DATABASE_URL` when
 * `BETA_GATE_ENABLED=true`, even while `SYNC_ENABLED=false` (case sync stays disabled
 * until P0.3.1 staging RLS proof completes).
 */
export class NeonBetaRepository implements BetaRepository {
  private readonly runInUserContext: UserContextRunner;

  constructor(runner: UserContextRunner = defaultRunner()) {
    this.runInUserContext = runner;
  }

  async getMember(userSub: string): Promise<BetaMemberRecord | null> {
    return this.runInUserContext(userSub, async (tx) => {
      const rows = await tx
        .select({
          userId: betaMembers.userId,
          source: betaMembers.source,
          status: betaMembers.status,
          onboardedAt: betaMembers.onboardedAt,
        })
        .from(betaMembers)
        .where(eq(betaMembers.userId, userSub))
        .limit(1);

      const row = rows[0];
      if (!row) return null;
      return {
        userId: row.userId,
        source: row.source,
        status: row.status,
        onboardedAt: row.onboardedAt ? new Date(row.onboardedAt).toISOString() : null,
      };
    });
  }

  async getCohortStatus(cohortCap: number): Promise<CohortStatusResult> {
    // Uses controlled SECURITY DEFINER function so active count is readable without exposing member rows.
    return this.runInUserContext("__system_cohort_check__", async (tx) => {
      const res = await tx.execute(
        sql`SELECT active_count, cohort_full FROM get_beta_cohort_status(${cohortCap})`
      );
      const row = (res.rows?.[0] ?? {}) as {
        active_count?: number;
        cohort_full?: boolean;
      };
      const activeCount = Number(row.active_count ?? 0);
      return {
        activeCount,
        cohortFull: Boolean(row.cohort_full ?? activeCount >= cohortCap),
      };
    });
  }

  async enrollAllowlistMember(params: {
    userSub: string;
    profile?: BetaUserProfile;
    emailHash: string | null;
    envAllowlisted: boolean;
    cohortCap: number;
  }): Promise<AllowlistEnrollResult> {
    return this.runInUserContext(params.userSub, async (tx) => {
      const res = await tx.execute(
        sql`SELECT enrolled, reason, onboarded_at FROM enroll_allowlist_member(${params.userSub}, ${params.emailHash}, ${params.envAllowlisted}, ${params.cohortCap}, ${params.profile?.email ?? ""}, ${params.profile?.name ?? ""})`
      );
      const row = (res.rows?.[0] ?? {}) as {
        enrolled?: boolean;
        reason?: AllowlistEnrollResult["reason"];
        onboarded_at?: string | Date | null;
      };
      return {
        enrolled: Boolean(row.enrolled),
        reason: row.reason ?? "NOT_ALLOWLISTED",
        onboardedAt: row.onboarded_at ? new Date(row.onboarded_at).toISOString() : null,
      };
    });
  }

  async redeemInvite(
    userSub: string,
    codeHash: string,
    cohortCap: number,
    profile?: BetaUserProfile
  ): Promise<RedeemResult> {
    return this.runInUserContext(userSub, async (tx) => {
      const res = await tx.execute(
        sql`SELECT ok, reason, invite_id FROM redeem_beta_invite(${userSub}, ${codeHash}, ${cohortCap}, ${profile?.email ?? ""}, ${profile?.name ?? ""})`
      );
      const row = (res.rows?.[0] ?? {}) as {
        ok?: boolean;
        reason?: RedeemResult["reason"];
        invite_id?: string | null;
      };
      return {
        ok: Boolean(row.ok),
        reason: row.reason ?? "INVALID_OR_UNAVAILABLE",
        inviteId: row.invite_id ?? null,
      };
    });
  }

  async markOnboarded(userSub: string): Promise<string> {
    return this.runInUserContext(userSub, async (tx) => {
      const now = new Date();
      const rows = await tx
        .update(betaMembers)
        .set({ onboardedAt: now, updatedAt: now })
        .where(eq(betaMembers.userId, userSub))
        .returning({ onboardedAt: betaMembers.onboardedAt });
      const ts = rows[0]?.onboardedAt ?? now;
      return new Date(ts).toISOString();
    });
  }

  async insertFeedback(
    input: FeedbackInsertInput
  ): Promise<{ id: string; createdAt: string }> {
    return this.runInUserContext(input.userSub, async (tx) => {
      if (input.profile) {
        await tx.insert(users).values({
          googleSub: input.userSub,
          email: input.profile.email,
          name: input.profile.name,
        }).onConflictDoNothing();
      }
      const rows = await tx
        .insert(betaFeedback)
        .values({
          userId: input.userSub,
          category: input.category,
          rating: input.rating,
          message: input.message,
          redactedExcerpt: input.redactedExcerpt,
        })
        .returning({ id: betaFeedback.id, createdAt: betaFeedback.createdAt });

      const row = rows[0];
      return {
        id: row.id,
        createdAt: new Date(row.createdAt).toISOString(),
      };
    });
  }

  async listMyFeedback(userSub: string, limit = 20): Promise<FeedbackRecord[]> {
    return this.runInUserContext(userSub, async (tx) => {
      const rows = await tx
        .select()
        .from(betaFeedback)
        .where(eq(betaFeedback.userId, userSub))
        .orderBy(desc(betaFeedback.createdAt))
        .limit(limit);

      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        category: r.category,
        rating: r.rating ?? null,
        message: r.message,
        redactedExcerpt: r.redactedExcerpt ?? null,
        triageStatus: r.triageStatus,
        createdAt: new Date(r.createdAt).toISOString(),
      }));
    });
  }

  async insertWaitlist(params: {
    emailHash: string;
    emailMasked: string;
    note: string | null;
  }): Promise<{ id: string; created: boolean }> {
    return this.runInUserContext("__public_waitlist__", async (tx) => {
      const res = await tx.execute(
        sql`SELECT id, created FROM upsert_beta_waitlist(${params.emailHash}, ${params.emailMasked}, ${params.note})`
      );
      const row = (res.rows?.[0] ?? {}) as { id?: string; created?: boolean };
      return {
        id: String(row.id ?? ""),
        created: Boolean(row.created),
      };
    });
  }

  async deleteWaitlist(emailHash: string): Promise<number> {
    return this.runInUserContext("__public_waitlist__", async (tx) => {
      const res = await tx.execute(
        sql`SELECT delete_beta_waitlist_by_hash(${emailHash}) AS deleted_count`
      );
      const row = (res.rows?.[0] ?? {}) as { deleted_count?: number };
      return Number(row.deleted_count ?? 0);
    });
  }
}

let defaultRepoSingleton: BetaRepository | null = null;

export function getDefaultBetaRepository(): BetaRepository {
  if (!defaultRepoSingleton) {
    defaultRepoSingleton = new NeonBetaRepository();
  }
  return defaultRepoSingleton;
}

/**
 * Test-only hook to swap the default repository cleanly in Vitest without module mocks.
 */
export function setDefaultBetaRepositoryForTests(repo: BetaRepository | null): void {
  defaultRepoSingleton = repo;
}
