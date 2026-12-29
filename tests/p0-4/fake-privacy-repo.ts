import type { ConsentType, PrivacyRequestType } from "@/lib/db/privacy-schema";
import {
  CURRENT_CONSENT_VERSIONS,
  type StoredConsentState,
} from "@/lib/privacy/consent";
import type { PrivacyRepository } from "@/lib/privacy/consent-repository";
import type { PrivacyAuditAction } from "@/lib/privacy/log-scrub";

export class FakePrivacyRepository implements PrivacyRepository {
  public consents = new Map<string, Map<ConsentType, StoredConsentState>>();
  public names = new Map<string, string>();
  public casesCount = new Map<string, number>();
  public requests = new Map<
    string,
    Array<{
      referenceCode: string;
      requestType: PrivacyRequestType;
      summary: string;
      status: string;
      createdAt: string;
    }>
  >();
  public auditEvents: Array<{
    userSub: string;
    action: PrivacyAuditAction;
    metadata: Record<string, unknown>;
  }> = [];

  async listConsents(userSub: string): Promise<StoredConsentState[]> {
    const m = this.consents.get(userSub);
    return m ? Array.from(m.values()) : [];
  }

  async grantConsent(
    userSub: string,
    input: { consentType: ConsentType; version?: string; source: string }
  ): Promise<StoredConsentState> {
    const now = new Date().toISOString();
    const record: StoredConsentState = {
      consentType: input.consentType,
      version: input.version ?? CURRENT_CONSENT_VERSIONS[input.consentType],
      status: "granted",
      source: input.source,
      grantedAt: now,
      withdrawnAt: null,
      updatedAt: now,
    };
    const userMap = this.consents.get(userSub) ?? new Map();
    userMap.set(input.consentType, record);
    this.consents.set(userSub, userMap);
    this.auditEvents.push({
      userSub,
      action: "consent_granted",
      metadata: { consentType: input.consentType, version: record.version },
    });
    return record;
  }

  async withdrawConsent(
    userSub: string,
    input: { consentType: ConsentType; source: string }
  ) {
    const now = new Date().toISOString();
    const userMap = this.consents.get(userSub) ?? new Map();
    const prev = userMap.get(input.consentType);
    const record: StoredConsentState = {
      consentType: input.consentType,
      version: prev?.version ?? CURRENT_CONSENT_VERSIONS[input.consentType],
      status: "withdrawn",
      source: input.source,
      grantedAt: prev?.grantedAt ?? null,
      withdrawnAt: now,
      updatedAt: now,
    };
    userMap.set(input.consentType, record);
    this.consents.set(userSub, userMap);
    this.auditEvents.push({
      userSub,
      action: "consent_withdrawn",
      metadata: { consentType: input.consentType },
    });
    return {
      record,
      offerHardDelete: input.consentType === "cloud_sync",
      requiresAccountDeletion: input.consentType === "account_terms",
    };
  }

  async updateProfileName(userSub: string, displayName: string) {
    this.names.set(userSub, displayName.trim());
    return { name: displayName.trim() };
  }

  async createPrivacyRequest(
    userSub: string,
    input: { requestType: PrivacyRequestType; summary: string }
  ) {
    const createdAt = new Date().toISOString();
    const referenceCode = `DOK-PR-TEST-${(this.requests.get(userSub)?.length ?? 0) + 1}`;
    const list = this.requests.get(userSub) ?? [];
    list.push({
      referenceCode,
      requestType: input.requestType,
      summary: input.summary,
      status: "received",
      createdAt,
    });
    this.requests.set(userSub, list);
    return { referenceCode, status: "received" as const, createdAt };
  }

  async listPrivacyRequests(userSub: string) {
    return (this.requests.get(userSub) ?? []).map(({ summary: _s, ...rest }) => rest);
  }

  async hardDeleteAccountOrSync(userSub: string, scope: "sync" | "account") {
    const deletedCasesCount = this.casesCount.get(userSub) ?? 0;
    this.casesCount.set(userSub, 0);

    let deletedConsentsCount = 0;
    let deletedRequestsCount = 0;
    let accountDeleted = false;

    if (scope === "account") {
      deletedConsentsCount = this.consents.get(userSub)?.size ?? 0;
      this.consents.delete(userSub);
      deletedRequestsCount = this.requests.get(userSub)?.length ?? 0;
      this.requests.delete(userSub);
      this.names.delete(userSub);
      accountDeleted = true;
    } else {
      const userMap = this.consents.get(userSub);
      const syncConsent = userMap?.get("cloud_sync");
      if (syncConsent) {
        userMap?.set("cloud_sync", {
          ...syncConsent,
          status: "withdrawn",
          withdrawnAt: new Date().toISOString(),
        });
      }
    }

    this.auditEvents.push({
      userSub,
      action: scope === "account" ? "account_deleted" : "sync_data_deleted",
      metadata: { scope, deletedCasesCount, deletedConsentsCount },
    });

    return {
      deletedCasesCount,
      deletedConsentsCount,
      deletedRequestsCount,
      accountDeleted,
    };
  }

  async recordAuditEvent(
    userSub: string,
    action: PrivacyAuditAction,
    metadata: Record<string, unknown>
  ): Promise<void> {
    this.auditEvents.push({ userSub, action, metadata });
  }
}
