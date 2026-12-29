import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { getDb, withUserContext, type DoksimDb, type DoksimTx } from "@/lib/db";
import {
  auditLogs,
  cases,
  users,
  type CaseRow,
  type UserRow,
} from "@/lib/db/schema";
import { getEnv, type ServerEnv } from "@/lib/env";
import { hashIdentifier } from "@/lib/security/identifiers";
import {
  computeContentHash,
  MAX_CASES_PER_USER,
  type UpdateCaseInput,
  type UpsertCaseInput,
} from "@/lib/sync/validation";
import type { SessionUser } from "@/lib/auth/session";

export class SyncOptInRequiredError extends Error {
  readonly status = 403;
  constructor() {
    super("Cloud sync is opt-in. Enable sync consent before saving cases.");
    this.name = "SyncOptInRequiredError";
  }
}

export class CaseLimitExceededError extends Error {
  readonly status = 422;
  constructor() {
    super(`Beta sync limit reached (max ${MAX_CASES_PER_USER} synced cases per account).`);
    this.name = "CaseLimitExceededError";
  }
}

export class VersionConflictError extends Error {
  readonly status = 409;
  constructor(public readonly serverCase: CaseRow) {
    super("Case was modified on another device.");
    this.name = "VersionConflictError";
  }
}

export interface SyncRepository {
  upsertUserOnLogin(user: SessionUser): Promise<UserRow>;
  getUser(userSub: string): Promise<UserRow | null>;
  setSyncOptIn(userSub: string, consentVersion: string): Promise<UserRow>;
  setSyncOptOut(userSub: string, deleteSyncedData: boolean): Promise<UserRow>;
  incrementSessionVersion(userSub: string): Promise<number>;

  listCases(
    userSub: string,
    opts?: { limit?: number; cursorUpdatedAt?: Date; includeDeleted?: boolean }
  ): Promise<{ items: CaseRow[]; nextCursor: string | null }>;
  getCaseById(userSub: string, caseId: string): Promise<CaseRow | null>;
  upsertCase(
    userSub: string,
    input: UpsertCaseInput
  ): Promise<{ caseRow: CaseRow; created: boolean; duplicateContent: boolean }>;
  updateCaseWithVersion(
    userSub: string,
    caseId: string,
    input: UpdateCaseInput
  ): Promise<CaseRow | null>;
  tombstoneDeleteCase(userSub: string, caseId: string): Promise<CaseRow | null>;

  exportUserData(userSub: string): Promise<{
    exportedAt: string;
    user: Pick<
      UserRow,
      | "googleSub"
      | "email"
      | "name"
      | "syncOptIn"
      | "syncConsentVersion"
      | "syncConsentedAt"
      | "createdAt"
    > | null;
    cases: CaseRow[];
  }>;
  hardDeleteUserData(userSub: string): Promise<{ deletedCasesCount: number }>;
}

/**
 * P0.3.1 Refactored Repository:
 * EVERY operation executes inside `withUserContext(this.db, userSub, async (tx) => ...)`.
 * Zero queries run directly on `this.db` outside a transaction with `app.user_id` set,
 * and every audit log insert commits atomically inside the same transaction as its action.
 */
export class NeonSyncRepository implements SyncRepository {
  constructor(
    private readonly db: DoksimDb,
    private readonly env: ServerEnv
  ) {}

  private async logAudit(
    tx: DoksimTx,
    userSub: string,
    action: string,
    metadata: Record<string, unknown> = {}
  ): Promise<void> {
    const userHash = hashIdentifier("user", userSub, this.env);
    await tx.insert(auditLogs).values({
      userHash,
      action,
      metadata,
    });
  }

  private async assertOptedIn(tx: DoksimTx, userSub: string): Promise<UserRow> {
    const [user] = await tx
      .select()
      .from(users)
      .where(eq(users.googleSub, userSub))
      .limit(1);
    if (!user || !user.syncOptIn) {
      throw new SyncOptInRequiredError();
    }
    return user;
  }

  async upsertUserOnLogin(user: SessionUser): Promise<UserRow> {
    return withUserContext(this.db, user.sub, async (tx) => {
      const now = new Date();
      const [row] = await tx
        .insert(users)
        .values({
          googleSub: user.sub,
          email: user.email,
          name: user.name,
          picture: user.picture ?? null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: users.googleSub,
          set: {
            email: user.email,
            name: user.name,
            picture: user.picture ?? null,
            updatedAt: now,
          },
        })
        .returning();
      return row!;
    });
  }

  async getUser(userSub: string): Promise<UserRow | null> {
    return withUserContext(this.db, userSub, async (tx) => {
      const [row] = await tx
        .select()
        .from(users)
        .where(eq(users.googleSub, userSub))
        .limit(1);
      return row ?? null;
    });
  }

  async setSyncOptIn(userSub: string, consentVersion: string): Promise<UserRow> {
    return withUserContext(this.db, userSub, async (tx) => {
      const now = new Date();
      const [row] = await tx
        .update(users)
        .set({
          syncOptIn: true,
          syncConsentVersion: consentVersion,
          syncConsentedAt: now,
          syncOptedOutAt: null,
          updatedAt: now,
        })
        .where(eq(users.googleSub, userSub))
        .returning();

      if (!row) {
        throw new Error("User record not found — sign in again to initialize profile");
      }

      await this.logAudit(tx, userSub, "sync_opt_in", { consentVersion });
      return row;
    });
  }

  async setSyncOptOut(userSub: string, deleteSyncedData: boolean): Promise<UserRow> {
    return withUserContext(this.db, userSub, async (tx) => {
      const now = new Date();

      if (deleteSyncedData) {
        await tx.delete(cases).where(eq(cases.userId, userSub));
      }

      const [row] = await tx
        .update(users)
        .set({
          syncOptIn: false,
          syncOptedOutAt: now,
          updatedAt: now,
        })
        .where(eq(users.googleSub, userSub))
        .returning();

      if (!row) {
        throw new Error("User record not found");
      }

      await this.logAudit(tx, userSub, "sync_opt_out", { deleteSyncedData });
      return row;
    });
  }

  async incrementSessionVersion(userSub: string): Promise<number> {
    return withUserContext(this.db, userSub, async (tx) => {
      const [row] = await tx
        .update(users)
        .set({
          sessionVersion: sql`${users.sessionVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(users.googleSub, userSub))
        .returning({ sessionVersion: users.sessionVersion });

      const nextVer = row?.sessionVersion ?? 2;
      await this.logAudit(tx, userSub, "logout_all", { sessionVersion: nextVer });
      return nextVer;
    });
  }

  async listCases(
    userSub: string,
    opts?: { limit?: number; cursorUpdatedAt?: Date; includeDeleted?: boolean }
  ): Promise<{ items: CaseRow[]; nextCursor: string | null }> {
    return withUserContext(this.db, userSub, async (tx) => {
      await this.assertOptedIn(tx, userSub);
      const limit = Math.min(Math.max(opts?.limit ?? 20, 1), 50);

      const conditions = [eq(cases.userId, userSub)];
      if (!opts?.includeDeleted) {
        conditions.push(isNull(cases.deletedAt));
      }
      if (opts?.cursorUpdatedAt) {
        conditions.push(lt(cases.updatedAt, opts.cursorUpdatedAt));
      }

      const rows = await tx
        .select()
        .from(cases)
        .where(and(...conditions))
        .orderBy(desc(cases.updatedAt))
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore
        ? items[items.length - 1]!.updatedAt.toISOString()
        : null;
      return { items, nextCursor };
    });
  }

  async getCaseById(userSub: string, caseId: string): Promise<CaseRow | null> {
    return withUserContext(this.db, userSub, async (tx) => {
      await this.assertOptedIn(tx, userSub);
      const [row] = await tx
        .select()
        .from(cases)
        .where(and(eq(cases.id, caseId), eq(cases.userId, userSub)))
        .limit(1);
      return row ?? null;
    });
  }

  async upsertCase(
    userSub: string,
    input: UpsertCaseInput
  ): Promise<{ caseRow: CaseRow; created: boolean; duplicateContent: boolean }> {
    return withUserContext(this.db, userSub, async (tx) => {
      await this.assertOptedIn(tx, userSub);
      const contentHash = computeContentHash(input.redactedText);

      const [byClientId] = await tx
        .select()
        .from(cases)
        .where(
          and(eq(cases.userId, userSub), eq(cases.clientCaseId, input.clientCaseId))
        )
        .limit(1);

      if (byClientId) {
        return { caseRow: byClientId, created: false, duplicateContent: true };
      }

      const [byHash] = await tx
        .select()
        .from(cases)
        .where(
          and(
            eq(cases.userId, userSub),
            eq(cases.contentHash, contentHash),
            isNull(cases.deletedAt)
          )
        )
        .limit(1);

      if (byHash) {
        return { caseRow: byHash, created: false, duplicateContent: true };
      }

      const [countRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(cases)
        .where(and(eq(cases.userId, userSub), isNull(cases.deletedAt)));

      if ((countRow?.count ?? 0) >= MAX_CASES_PER_USER) {
        throw new CaseLimitExceededError();
      }

      const [inserted] = await tx
        .insert(cases)
        .values({
          userId: userSub,
          clientCaseId: input.clientCaseId,
          contentHash,
          title: input.title,
          redactedText: input.redactedText,
          dossier: input.dossier,
          deskDrawer: input.deskDrawer ?? {},
          version: 1,
        })
        .returning();

      return { caseRow: inserted!, created: true, duplicateContent: false };
    });
  }

  async updateCaseWithVersion(
    userSub: string,
    caseId: string,
    input: UpdateCaseInput
  ): Promise<CaseRow | null> {
    return withUserContext(this.db, userSub, async (tx) => {
      await this.assertOptedIn(tx, userSub);
      const [existing] = await tx
        .select()
        .from(cases)
        .where(and(eq(cases.id, caseId), eq(cases.userId, userSub)))
        .limit(1);
      if (!existing) return null;

      if (existing.version !== input.expectedVersion) {
        throw new VersionConflictError(existing);
      }

      const nextRedacted = input.redactedText ?? existing.redactedText;
      const [updated] = await tx
        .update(cases)
        .set({
          title: input.title ?? existing.title,
          redactedText: nextRedacted,
          contentHash: computeContentHash(nextRedacted),
          dossier: input.dossier ?? existing.dossier,
          deskDrawer: input.deskDrawer ?? existing.deskDrawer,
          version: existing.version + 1,
          deletedAt: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(cases.id, caseId),
            eq(cases.userId, userSub),
            eq(cases.version, input.expectedVersion)
          )
        )
        .returning();

      if (!updated) {
        const [latest] = await tx
          .select()
          .from(cases)
          .where(and(eq(cases.id, caseId), eq(cases.userId, userSub)))
          .limit(1);
        if (latest) throw new VersionConflictError(latest);
        return null;
      }

      return updated;
    });
  }

  async tombstoneDeleteCase(userSub: string, caseId: string): Promise<CaseRow | null> {
    return withUserContext(this.db, userSub, async (tx) => {
      await this.assertOptedIn(tx, userSub);
      const now = new Date();
      const [updated] = await tx
        .update(cases)
        .set({
          deletedAt: now,
          version: sql`${cases.version} + 1`,
          updatedAt: now,
        })
        .where(and(eq(cases.id, caseId), eq(cases.userId, userSub)))
        .returning();

      return updated ?? null;
    });
  }

  async exportUserData(userSub: string) {
    return withUserContext(this.db, userSub, async (tx) => {
      const [user] = await tx
        .select({
          googleSub: users.googleSub,
          email: users.email,
          name: users.name,
          syncOptIn: users.syncOptIn,
          syncConsentVersion: users.syncConsentVersion,
          syncConsentedAt: users.syncConsentedAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.googleSub, userSub))
        .limit(1);

      const userCases = await tx
        .select()
        .from(cases)
        .where(eq(cases.userId, userSub))
        .orderBy(desc(cases.updatedAt));

      await this.logAudit(tx, userSub, "account_export", {
        caseCount: userCases.length,
      });

      return {
        exportedAt: new Date().toISOString(),
        user: user ?? null,
        cases: userCases,
      };
    });
  }

  async hardDeleteUserData(userSub: string): Promise<{ deletedCasesCount: number }> {
    return withUserContext(this.db, userSub, async (tx) => {
      const deleted = await tx
        .delete(cases)
        .where(eq(cases.userId, userSub))
        .returning({ id: cases.id });

      await tx
        .update(users)
        .set({
          syncOptIn: false,
          syncOptedOutAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(users.googleSub, userSub));

      await this.logAudit(tx, userSub, "account_hard_delete", {
        deletedCasesCount: deleted.length,
      });

      return { deletedCasesCount: deleted.length };
    });
  }
}

let testRepoOverride: SyncRepository | null = null;

export function getSyncRepository(env: ServerEnv = getEnv()): SyncRepository | null {
  if (testRepoOverride) return testRepoOverride;
  const db = getDb(env);
  if (!db) return null;
  return new NeonSyncRepository(db, env);
}

export function setSyncRepositoryForTests(repo: SyncRepository | null): void {
  testRepoOverride = repo;
}
