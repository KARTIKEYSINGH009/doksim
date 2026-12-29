import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getPrivacyDb, withUserContext, type DoksimDb } from "@/lib/db";
import { auditLogs, cases, users } from "@/lib/db/schema";
import {
  consentRecords,
  privacyRequests,
  type ConsentRecordRow,
  type ConsentType,
  type PrivacyRequestRow,
  type PrivacyRequestType,
} from "@/lib/db/privacy-schema";
import { getEnv, type ServerEnv } from "@/lib/env";
import { hashIdentifier } from "@/lib/security/identifiers";
import {
  CURRENT_CONSENT_VERSIONS,
  type StoredConsentState,
} from "@/lib/privacy/consent";
import {
  createSafeAuditMetadata,
  type PrivacyAuditAction,
} from "@/lib/privacy/log-scrub";

export interface PrivacyRepository {
  listConsents(userSub: string): Promise<StoredConsentState[]>;
  grantConsent(
    userSub: string,
    input: {
      consentType: ConsentType;
      version?: string;
      source: string;
      userProfile?: PrivacyUserProfile;
    }
  ): Promise<StoredConsentState>;
  withdrawConsent(
    userSub: string,
    input: { consentType: ConsentType; source: string; userProfile?: PrivacyUserProfile }
  ): Promise<{
    record: StoredConsentState;
    offerHardDelete: boolean;
    requiresAccountDeletion: boolean;
  }>;
  updateProfileName(userSub: string, displayName: string, userProfile?: PrivacyUserProfile): Promise<{ name: string }>;
  createPrivacyRequest(
    userSub: string,
    input: { requestType: PrivacyRequestType; summary: string; userProfile?: PrivacyUserProfile }
  ): Promise<{ referenceCode: string; status: "received"; createdAt: string }>;
  listPrivacyRequests(userSub: string): Promise<
    Array<{
      referenceCode: string;
      requestType: PrivacyRequestType;
      status: string;
      createdAt: string;
    }>
  >;
  hardDeleteAccountOrSync(
    userSub: string,
    scope: "sync" | "account"
  ): Promise<{
    deletedCasesCount: number;
    deletedConsentsCount: number;
    deletedRequestsCount: number;
    accountDeleted: boolean;
  }>;
  recordAuditEvent(
    userSub: string,
    action: PrivacyAuditAction,
    metadata: Record<string, unknown>
  ): Promise<void>;
}
export interface PrivacyUserProfile { email: string; name: string; picture?: string | null }

function toStoredConsent(row: ConsentRecordRow): StoredConsentState {
  return {
    consentType: row.consentType,
    version: row.version,
    status: row.status,
    source: row.source,
    grantedAt: row.grantedAt ? row.grantedAt.toISOString() : null,
    withdrawnAt: row.withdrawnAt ? row.withdrawnAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function generateReferenceCode(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `DOK-PR-${datePart}-${rand}`;
}

/**
 * Neon Postgres implementation using P0.3.1 `withUserContext` interactive transactions
 * so every query runs under non-owner `doksim_app` with FORCE RLS.
 */
export class NeonPrivacyRepository implements PrivacyRepository {
  constructor(
    private readonly db: DoksimDb,
    private readonly env: ServerEnv
  ) {}

  private async ensureUser(tx: Parameters<Parameters<DoksimDb["transaction"]>[0]>[0], userSub: string, profile?: PrivacyUserProfile): Promise<void> {
    if (!profile) return;
    const now = new Date();
    await tx.insert(users).values({ googleSub: userSub, email: profile.email, name: profile.name, picture: profile.picture ?? null, updatedAt: now })
      .onConflictDoUpdate({ target: users.googleSub, set: { updatedAt: now } });
  }

  private userHash(userSub: string): string {
    return hashIdentifier("user", userSub, this.env);
  }

  async listConsents(userSub: string): Promise<StoredConsentState[]> {
    return withUserContext(this.db, userSub, async (tx) => {
      const rows = await tx
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.userId, userSub));
      return rows.map(toStoredConsent);
    });
  }

  async grantConsent(
    userSub: string,
    input: {
      consentType: ConsentType;
      version?: string;
      source: string;
      userProfile?: PrivacyUserProfile;
    }
  ): Promise<StoredConsentState> {
    const version = input.version ?? CURRENT_CONSENT_VERSIONS[input.consentType];
    const now = new Date();
    const uHash = this.userHash(userSub);

    return withUserContext(this.db, userSub, async (tx) => {
      await this.ensureUser(tx, userSub, input.userProfile);

      const [row] = await tx
        .insert(consentRecords)
        .values({
          userId: userSub,
          consentType: input.consentType,
          version,
          status: "granted",
          source: input.source,
          grantedAt: now,
          withdrawnAt: null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [consentRecords.userId, consentRecords.consentType],
          set: {
            version,
            status: "granted",
            source: input.source,
            grantedAt: now,
            withdrawnAt: null,
            updatedAt: now,
          },
        })
        .returning();

      // Mirror cloud_sync consent onto P0.3 users.sync_opt_in
      if (input.consentType === "cloud_sync") {
        await tx
          .update(users)
          .set({
            syncOptIn: true,
            syncConsentVersion: version,
            syncConsentedAt: now,
            syncOptedOutAt: null,
            updatedAt: now,
          })
          .where(eq(users.googleSub, userSub));
      }

      await tx.insert(auditLogs).values({
        userHash: uHash,
        action: "consent_granted",
        metadata: createSafeAuditMetadata({
          consentType: input.consentType,
          version,
          source: input.source,
        }),
      });

      return toStoredConsent(row);
    });
  }

  async withdrawConsent(
    userSub: string,
    input: { consentType: ConsentType; source: string; userProfile?: PrivacyUserProfile }
  ): Promise<{
    record: StoredConsentState;
    offerHardDelete: boolean;
    requiresAccountDeletion: boolean;
  }> {
    const version = CURRENT_CONSENT_VERSIONS[input.consentType];
    const now = new Date();
    const uHash = this.userHash(userSub);

    const record = await withUserContext(this.db, userSub, async (tx) => {
      await this.ensureUser(tx, userSub, input.userProfile);
      const [row] = await tx
        .insert(consentRecords)
        .values({
          userId: userSub,
          consentType: input.consentType,
          version,
          status: "withdrawn",
          source: input.source,
          grantedAt: null,
          withdrawnAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [consentRecords.userId, consentRecords.consentType],
          set: {
            status: "withdrawn",
            source: input.source,
            withdrawnAt: now,
            updatedAt: now,
          },
        })
        .returning();

      if (input.consentType === "cloud_sync") {
        await tx
          .update(users)
          .set({
            syncOptIn: false,
            syncOptedOutAt: now,
            updatedAt: now,
          })
          .where(eq(users.googleSub, userSub));
      }

      await tx.insert(auditLogs).values({
        userHash: uHash,
        action: "consent_withdrawn",
        metadata: createSafeAuditMetadata({
          consentType: input.consentType,
          version: row.version,
          source: input.source,
        }),
      });

      return toStoredConsent(row);
    });

    return {
      record,
      offerHardDelete: input.consentType === "cloud_sync",
      requiresAccountDeletion: input.consentType === "account_terms",
    };
  }

  async updateProfileName(userSub: string, displayName: string, userProfile?: PrivacyUserProfile): Promise<{ name: string }> {
    const now = new Date();
    const uHash = this.userHash(userSub);
    const trimmed = displayName.trim();

    return withUserContext(this.db, userSub, async (tx) => {
      await this.ensureUser(tx, userSub, userProfile ? { ...userProfile, name: trimmed } : undefined);
      const updated = await tx
        .update(users)
        .set({ name: trimmed, updatedAt: now })
        .where(eq(users.googleSub, userSub))
        .returning({ name: users.name });

      await tx.insert(auditLogs).values({
        userHash: uHash,
        action: "profile_corrected",
        metadata: createSafeAuditMetadata({ field: "name" }),
      });

      return { name: updated[0]?.name ?? trimmed };
    });
  }

  async createPrivacyRequest(
    userSub: string,
    input: { requestType: PrivacyRequestType; summary: string; userProfile?: PrivacyUserProfile }
  ): Promise<{ referenceCode: string; status: "received"; createdAt: string }> {
    const referenceCode = generateReferenceCode();
    const uHash = this.userHash(userSub);

    return withUserContext(this.db, userSub, async (tx) => {
      await this.ensureUser(tx, userSub, input.userProfile);
      const [row] = await tx
        .insert(privacyRequests)
        .values({
          referenceCode,
          userId: userSub,
          requestType: input.requestType,
          summary: input.summary.trim(),
          status: "received",
        })
        .returning();

      await tx.insert(auditLogs).values({
        userHash: uHash,
        action: "privacy_request_created",
        metadata: createSafeAuditMetadata({
          requestType: input.requestType,
          referenceCode,
        }),
      });

      return {
        referenceCode: row.referenceCode,
        status: "received",
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  async listPrivacyRequests(userSub: string): Promise<
    Array<{
      referenceCode: string;
      requestType: PrivacyRequestType;
      status: string;
      createdAt: string;
    }>
  > {
    return withUserContext(this.db, userSub, async (tx) => {
      const rows: PrivacyRequestRow[] = await tx
        .select()
        .from(privacyRequests)
        .where(eq(privacyRequests.userId, userSub))
        .orderBy(desc(privacyRequests.createdAt));

      return rows.map((r) => ({
        referenceCode: r.referenceCode,
        requestType: r.requestType,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      }));
    });
  }

  async hardDeleteAccountOrSync(
    userSub: string,
    scope: "sync" | "account"
  ): Promise<{
    deletedCasesCount: number;
    deletedConsentsCount: number;
    deletedRequestsCount: number;
    accountDeleted: boolean;
  }> {
    const now = new Date();
    const uHash = this.userHash(userSub);

    return withUserContext(this.db, userSub, async (tx) => {
      const deletedCases = await tx
        .delete(cases)
        .where(eq(cases.userId, userSub))
        .returning({ id: cases.id });

      let deletedConsentsCount = 0;
      let deletedRequestsCount = 0;
      let accountDeleted = false;

      if (scope === "account") {
        const deletedConsents = await tx
          .delete(consentRecords)
          .where(eq(consentRecords.userId, userSub))
          .returning({ id: consentRecords.id });
        deletedConsentsCount = deletedConsents.length;

        const deletedRequests = await tx
          .delete(privacyRequests)
          .where(eq(privacyRequests.userId, userSub))
          .returning({ id: privacyRequests.id });
        deletedRequestsCount = deletedRequests.length;

        await tx.delete(users).where(eq(users.googleSub, userSub));
        accountDeleted = true;
      } else {
        // Sync-only deletion: flip sync_opt_in off and mark cloud_sync withdrawn
        await tx
          .update(users)
          .set({ syncOptIn: false, syncOptedOutAt: now, updatedAt: now })
          .where(eq(users.googleSub, userSub));

        await tx
          .update(consentRecords)
          .set({ status: "withdrawn", withdrawnAt: now, updatedAt: now })
          .where(
            and(
              eq(consentRecords.userId, userSub),
              eq(consentRecords.consentType, "cloud_sync")
            )
          );
      }

      // Anonymized audit tombstone (HMAC hash only, zero PII or case content)
      await tx.insert(auditLogs).values({
        userHash: uHash,
        action: scope === "account" ? "account_deleted" : "sync_data_deleted",
        metadata: createSafeAuditMetadata({
          scope,
          deletedCasesCount: deletedCases.length,
          deletedConsentsCount,
        }),
      });

      return {
        deletedCasesCount: deletedCases.length,
        deletedConsentsCount,
        deletedRequestsCount,
        accountDeleted,
      };
    });
  }

  async recordAuditEvent(
    userSub: string,
    action: PrivacyAuditAction,
    metadata: Record<string, unknown>
  ): Promise<void> {
    const uHash = this.userHash(userSub);
    await withUserContext(this.db, userSub, async (tx) => {
      await tx.insert(auditLogs).values({
        userHash: uHash,
        action,
        metadata: createSafeAuditMetadata(metadata),
      });
    });
  }
}

let testOverrideRepo: PrivacyRepository | null = null;

export function setPrivacyRepositoryForTests(repo: PrivacyRepository | null): void {
  testOverrideRepo = repo;
}

export function getPrivacyRepository(env: ServerEnv = getEnv()): PrivacyRepository | null {
  if (testOverrideRepo) return testOverrideRepo;
  const db = getPrivacyDb(env);
  if (!db) return null;
  return new NeonPrivacyRepository(db, env);
}
