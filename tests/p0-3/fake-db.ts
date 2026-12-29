import crypto from "node:crypto";
import {
  CaseLimitExceededError,
  SyncOptInRequiredError,
  VersionConflictError,
  type SyncRepository,
} from "@/lib/db/repository";
import type { CaseRow, UserRow } from "@/lib/db/schema";
import {
  computeContentHash,
  MAX_CASES_PER_USER,
  type UpdateCaseInput,
  type UpsertCaseInput,
} from "@/lib/sync/validation";
import type { SessionUser } from "@/lib/auth/session";

/**
 * Deterministic in-memory SyncRepository for Vitest 2 (zero real Neon network calls).
 * Simulates PostgreSQL Row-Level Security (`rlsUserContext`) so tests can prove
 * cross-user isolation even if an app-layer WHERE filter were bypassed.
 */
export class FakeSyncRepository implements SyncRepository {
  public users = new Map<string, UserRow>();
  public cases = new Map<string, CaseRow>();
  public auditLogs: { userSub: string; action: string; metadata: Record<string, unknown> }[] = [];

  private assertOptedIn(userSub: string): UserRow {
    const u = this.users.get(userSub);
    if (!u || !u.syncOptIn) throw new SyncOptInRequiredError();
    return u;
  }

  /**
   * Simulates a raw SQL SELECT * FROM cases with NO app-layer WHERE user_id clause,
   * filtered purely by PostgreSQL RLS policy `user_id = current_setting('app.user_id')`.
   */
  public rawQueryCasesUnderRls(rlsAppUserId: string): CaseRow[] {
    return Array.from(this.cases.values()).filter((c) => c.userId === rlsAppUserId);
  }

  async upsertUserOnLogin(user: SessionUser): Promise<UserRow> {
    const existing = this.users.get(user.sub);
    const now = new Date();
    const row: UserRow = existing
      ? {
          ...existing,
          email: user.email,
          name: user.name,
          picture: user.picture ?? null,
          updatedAt: now,
        }
      : {
          googleSub: user.sub,
          email: user.email,
          name: user.name,
          picture: user.picture ?? null,
          sessionVersion: 1,
          syncOptIn: false,
          syncConsentVersion: null,
          syncConsentedAt: null,
          syncOptedOutAt: null,
          createdAt: now,
          updatedAt: now,
        };
    this.users.set(user.sub, row);
    return row;
  }

  async getUser(userSub: string): Promise<UserRow | null> {
    return this.users.get(userSub) ?? null;
  }

  async setSyncOptIn(userSub: string, consentVersion: string): Promise<UserRow> {
    const u = this.users.get(userSub);
    if (!u) throw new Error("User not found");
    const updated: UserRow = {
      ...u,
      syncOptIn: true,
      syncConsentVersion: consentVersion,
      syncConsentedAt: new Date(),
      syncOptedOutAt: null,
      updatedAt: new Date(),
    };
    this.users.set(userSub, updated);
    this.auditLogs.push({ userSub, action: "sync_opt_in", metadata: { consentVersion } });
    return updated;
  }

  async setSyncOptOut(userSub: string, deleteSyncedData: boolean): Promise<UserRow> {
    const u = this.users.get(userSub);
    if (!u) throw new Error("User not found");
    if (deleteSyncedData) {
      for (const [id, c] of Array.from(this.cases.entries())) {
        if (c.userId === userSub) this.cases.delete(id);
      }
    }
    const updated: UserRow = {
      ...u,
      syncOptIn: false,
      syncOptedOutAt: new Date(),
      updatedAt: new Date(),
    };
    this.users.set(userSub, updated);
    this.auditLogs.push({ userSub, action: "sync_opt_out", metadata: { deleteSyncedData } });
    return updated;
  }

  async incrementSessionVersion(userSub: string): Promise<number> {
    const u = this.users.get(userSub);
    const next = (u?.sessionVersion ?? 1) + 1;
    if (u) this.users.set(userSub, { ...u, sessionVersion: next, updatedAt: new Date() });
    this.auditLogs.push({ userSub, action: "logout_all", metadata: { sessionVersion: next } });
    return next;
  }

  async listCases(
    userSub: string,
    opts?: { limit?: number; cursorUpdatedAt?: Date; includeDeleted?: boolean }
  ): Promise<{ items: CaseRow[]; nextCursor: string | null }> {
    this.assertOptedIn(userSub);
    const limit = Math.min(Math.max(opts?.limit ?? 20, 1), 50);
    let rows = this.rawQueryCasesUnderRls(userSub);
    if (!opts?.includeDeleted) rows = rows.filter((c) => c.deletedAt === null);
    if (opts?.cursorUpdatedAt) {
      rows = rows.filter((c) => c.updatedAt < opts.cursorUpdatedAt!);
    }
    rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    return {
      items,
      nextCursor: hasMore ? items[items.length - 1]!.updatedAt.toISOString() : null,
    };
  }

  async getCaseById(userSub: string, caseId: string): Promise<CaseRow | null> {
    this.assertOptedIn(userSub);
    const c = this.cases.get(caseId);
    if (!c || c.userId !== userSub) return null;
    return c;
  }

  async upsertCase(
    userSub: string,
    input: UpsertCaseInput
  ): Promise<{ caseRow: CaseRow; created: boolean; duplicateContent: boolean }> {
    this.assertOptedIn(userSub);
    const contentHash = computeContentHash(input.redactedText);
    const mine = this.rawQueryCasesUnderRls(userSub);

    const byClient = mine.find((c) => c.clientCaseId === input.clientCaseId);
    if (byClient) return { caseRow: byClient, created: false, duplicateContent: true };

    const byHash = mine.find((c) => c.contentHash === contentHash && c.deletedAt === null);
    if (byHash) return { caseRow: byHash, created: false, duplicateContent: true };

    const activeCount = mine.filter((c) => c.deletedAt === null).length;
    if (activeCount >= MAX_CASES_PER_USER) throw new CaseLimitExceededError();

    const now = new Date();
    const row: CaseRow = {
      id: crypto.randomUUID(),
      userId: userSub,
      clientCaseId: input.clientCaseId,
      contentHash,
      title: input.title,
      redactedText: input.redactedText,
      dossier: input.dossier,
      deskDrawer: input.deskDrawer ?? {},
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.cases.set(row.id, row);
    return { caseRow: row, created: true, duplicateContent: false };
  }

  async updateCaseWithVersion(
    userSub: string,
    caseId: string,
    input: UpdateCaseInput
  ): Promise<CaseRow | null> {
    this.assertOptedIn(userSub);
    const existing = await this.getCaseById(userSub, caseId);
    if (!existing) return null;
    if (existing.version !== input.expectedVersion) {
      throw new VersionConflictError(existing);
    }

    const nextText = input.redactedText ?? existing.redactedText;
    const updated: CaseRow = {
      ...existing,
      title: input.title ?? existing.title,
      redactedText: nextText,
      contentHash: computeContentHash(nextText),
      dossier: input.dossier ?? existing.dossier,
      deskDrawer: input.deskDrawer ?? existing.deskDrawer,
      version: existing.version + 1,
      deletedAt: null,
      updatedAt: new Date(),
    };
    this.cases.set(caseId, updated);
    return updated;
  }

  async tombstoneDeleteCase(userSub: string, caseId: string): Promise<CaseRow | null> {
    this.assertOptedIn(userSub);
    const existing = await this.getCaseById(userSub, caseId);
    if (!existing) return null;
    const updated: CaseRow = {
      ...existing,
      deletedAt: new Date(),
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.cases.set(caseId, updated);
    return updated;
  }

  async exportUserData(userSub: string) {
    const u = this.users.get(userSub) ?? null;
    const myCases = this.rawQueryCasesUnderRls(userSub);
    this.auditLogs.push({
      userSub,
      action: "account_export",
      metadata: { caseCount: myCases.length },
    });
    return {
      exportedAt: new Date().toISOString(),
      user: u
        ? {
            googleSub: u.googleSub,
            email: u.email,
            name: u.name,
            syncOptIn: u.syncOptIn,
            syncConsentVersion: u.syncConsentVersion,
            syncConsentedAt: u.syncConsentedAt,
            createdAt: u.createdAt,
          }
        : null,
      cases: myCases,
    };
  }

  async hardDeleteUserData(userSub: string): Promise<{ deletedCasesCount: number }> {
    let count = 0;
    for (const [id, c] of Array.from(this.cases.entries())) {
      if (c.userId === userSub) {
        this.cases.delete(id);
        count += 1;
      }
    }
    const u = this.users.get(userSub);
    if (u) {
      this.users.set(userSub, {
        ...u,
        syncOptIn: false,
        syncOptedOutAt: new Date(),
        updatedAt: new Date(),
      });
    }
    this.auditLogs.push({
      userSub,
      action: "account_hard_delete",
      metadata: { deletedCasesCount: count },
    });
    return { deletedCasesCount: count };
  }
}
