import { describe, expect, it } from "vitest";
import {
  CURRENT_CONSENT_VERSIONS,
  FEATURE_REQUIRED_CONSENTS,
} from "@/lib/privacy/consent";
import { enforceConsentGate } from "@/lib/privacy/gate";
import {
  canSubmitPendingConsents,
  createInitialConsentClientState,
  handleConsentRequiredResponse,
  toggleConsentDraftCheckbox,
} from "@/lib/privacy/consent-client";
import { scanIncomingTextForPii } from "@/lib/privacy/pii-check";
import { FakePrivacyRepository } from "./fake-privacy-repo";

describe("P0.4 Granular Consent & Data Rights", () => {
  it("blocks chat/read with 403 CONSENT_REQUIRED when ai_processing is missing", async () => {
    const repo = new FakePrivacyRepository();
    await repo.grantConsent("u1", { consentType: "account_terms", source: "signin" });

    const gate = await enforceConsentGate("u1", FEATURE_REQUIRED_CONSENTS.chat, { repo, flags: { consentGateEnabled: true, redactionGateEnabled: true } });
    expect(gate.ok).toBe(false);
    expect(gate.errorResponse?.status).toBe(403);
    const body = await gate.errorResponse?.json();
    expect(body.error).toBe("CONSENT_REQUIRED");
    expect(body.required.map((r: { type: string }) => r.type)).toEqual(["ai_processing"]);
  });

  it("enforces non-bundled consents: granting ai_processing does NOT grant voice_live or cloud_sync", async () => {
    const repo = new FakePrivacyRepository();
    await repo.grantConsent("u1", { consentType: "account_terms", source: "signin" });
    await repo.grantConsent("u1", { consentType: "ai_processing", source: "ai_gate" });

    const chatGate = await enforceConsentGate("u1", FEATURE_REQUIRED_CONSENTS.chat, { repo, flags: { consentGateEnabled: true, redactionGateEnabled: true } });
    expect(chatGate.ok).toBe(true);

    const voiceGate = await enforceConsentGate("u1", FEATURE_REQUIRED_CONSENTS.voice, { repo, flags: { consentGateEnabled: true, redactionGateEnabled: true } });
    expect(voiceGate.ok).toBe(false);
    const voiceBody = await voiceGate.errorResponse?.json();
    expect(voiceBody.required.map((r: { type: string }) => r.type)).toEqual(["voice_live"]);

    const syncGate = await enforceConsentGate("u1", FEATURE_REQUIRED_CONSENTS.sync, { repo, flags: { consentGateEnabled: true, redactionGateEnabled: true } });
    expect(syncGate.ok).toBe(false);
    const syncBody = await syncGate.errorResponse?.json();
    expect(syncBody.required.map((r: { type: string }) => r.type)).toEqual(["cloud_sync"]);
  });

  it("withdrawing ai_processing immediately blocks chat, read, and voice", async () => {
    const repo = new FakePrivacyRepository();
    await repo.grantConsent("u1", { consentType: "account_terms", source: "signin" });
    await repo.grantConsent("u1", { consentType: "ai_processing", source: "ai_gate" });
    await repo.grantConsent("u1", { consentType: "voice_live", source: "voice_gate" });

    await repo.withdrawConsent("u1", { consentType: "ai_processing", source: "settings" });

    for (const feature of ["chat", "read", "voice"] as const) {
      const gate = await enforceConsentGate("u1", FEATURE_REQUIRED_CONSENTS[feature], { repo, flags: { consentGateEnabled: true, redactionGateEnabled: true } });
      expect(gate.ok).toBe(false);
      const body = await gate.errorResponse?.json();
      expect(body.required[0].status).toBe("withdrawn");
    }
  });

  it("withdrawing cloud_sync offers hard delete; withdrawing account_terms requires account deletion", async () => {
    const repo = new FakePrivacyRepository();
    await repo.grantConsent("u1", { consentType: "cloud_sync", source: "settings" });
    await repo.grantConsent("u1", { consentType: "account_terms", source: "signin" });

    const syncWithdraw = await repo.withdrawConsent("u1", {
      consentType: "cloud_sync",
      source: "settings",
    });
    expect(syncWithdraw.offerHardDelete).toBe(true);
    expect(syncWithdraw.requiresAccountDeletion).toBe(false);

    const accountWithdraw = await repo.withdrawConsent("u1", {
      consentType: "account_terms",
      source: "settings",
    });
    expect(accountWithdraw.requiresAccountDeletion).toBe(true);
  });

  it("triggers re-consent (status: outdated) when consent version bumps", async () => {
    const repo = new FakePrivacyRepository();
    await repo.grantConsent("u1", {
      consentType: "account_terms",
      version: "2026-11-v0",
      source: "signin",
    });
    await repo.grantConsent("u1", {
      consentType: "ai_processing",
      version: CURRENT_CONSENT_VERSIONS.ai_processing,
      source: "ai_gate",
    });

    const gate = await enforceConsentGate("u1", FEATURE_REQUIRED_CONSENTS.chat, { repo, flags: { consentGateEnabled: true, redactionGateEnabled: true } });
    expect(gate.ok).toBe(false);
    const body = await gate.errorResponse?.json();
    expect(body.required).toHaveLength(1);
    expect(body.required[0].type).toBe("account_terms");
    expect(body.required[0].status).toBe("outdated");
    expect(body.required[0].requiredVersion).toBe(CURRENT_CONSENT_VERSIONS.account_terms);
  });

  it("headless consent client never pre-ticks boxes and requires explicit opt-in", () => {
    let state = createInitialConsentClientState();
    state = handleConsentRequiredResponse(state, [
      {
        type: "ai_processing",
        requiredVersion: CURRENT_CONSENT_VERSIONS.ai_processing,
        currentVersion: null,
        status: "missing",
        title: "AI Processing",
        summary: "Summary",
      },
    ]);
    expect(state.draftSelections.ai_processing).toBe(false);
    expect(canSubmitPendingConsents(state)).toBe(false);

    state = toggleConsentDraftCheckbox(state, "ai_processing", true);
    expect(canSubmitPendingConsents(state)).toBe(true);
  });

  it("data export includes consent records and privacy request metadata", async () => {
    const repo = new FakePrivacyRepository();
    await repo.grantConsent("u1", { consentType: "account_terms", source: "signin" });
    await repo.grantConsent("u1", { consentType: "cloud_sync", source: "settings" });
    await repo.createPrivacyRequest("u1", {
      requestType: "access",
      summary: "Confirming my data export copy.",
    });

    const consents = await repo.listConsents("u1");
    const requests = await repo.listPrivacyRequests("u1");
    expect(consents).toHaveLength(2);
    expect(requests).toHaveLength(1);
    expect(requests[0].referenceCode).toMatch(/^DOK-PR-/);
  });

  it("hard delete (scope=account) removes cases, consents, and privacy requests", async () => {
    const repo = new FakePrivacyRepository();
    repo.casesCount.set("u1", 3);
    await repo.grantConsent("u1", { consentType: "account_terms", source: "signin" });
    await repo.grantConsent("u1", { consentType: "cloud_sync", source: "settings" });
    await repo.createPrivacyRequest("u1", {
      requestType: "erasure",
      summary: "Please confirm deletion.",
    });

    const res = await repo.hardDeleteAccountOrSync("u1", "account");
    expect(res.accountDeleted).toBe(true);
    expect(res.deletedCasesCount).toBe(3);
    expect(res.deletedConsentsCount).toBe(2);
    expect(res.deletedRequestsCount).toBe(1);
    expect(await repo.listConsents("u1")).toHaveLength(0);
    expect(await repo.listPrivacyRequests("u1")).toHaveLength(0);
  });

  it("profile correction updates user display name and grievance summary rejects raw PII", async () => {
    const repo = new FakePrivacyRepository();
    const updated = await repo.updateProfileName("u1", "  Kartikey S.  ");
    expect(updated.name).toBe("Kartikey S.");

    const piiAttempt = scanIncomingTextForPii("My phone is +91 98765 43210, delete it");
    expect(piiAttempt.hasPii).toBe(true);
    expect(piiAttempt.categories).toContain("PHONE");
  });

  it("respects CONSENT_GATE_ENABLED=false rollback kill switch", async () => {
    const repo = new FakePrivacyRepository();
    const gate = await enforceConsentGate("u1", FEATURE_REQUIRED_CONSENTS.chat, {
      repo,
      flags: { consentGateEnabled: false, redactionGateEnabled: true },
    });
    expect(gate.ok).toBe(true);
  });
});
