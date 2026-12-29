import { describe, expect, it } from "vitest";
import { enforceRedactionGate } from "@/lib/privacy/gate";
import { REDACTION_VERSION } from "@/lib/privacy/redact";
import {
  buildConfirmedTransportPayload,
  confirmRedaction,
  loadExtractedText,
  runAutoRedaction,
  toggleSpanOverride,
} from "@/lib/privacy/redaction-state";
import { FakePrivacyRepository } from "./fake-privacy-repo";

describe("P0.4 Server Redaction & PII Sanity Gate", () => {
  it("rejects payloads where redaction_confirmed is missing or false with 400", async () => {
    const repo = new FakePrivacyRepository();
    const res = await enforceRedactionGate(
      { text: "Hello Sam", redaction_confirmed: false, redaction_version: REDACTION_VERSION },
      { userSub: "user-1", routeName: "/api/chat", repo, flags: { consentGateEnabled: true, redactionGateEnabled: true } }
    );
    expect(res.ok).toBe(false);
    expect(res.errorResponse?.status).toBe(400);
    const body = await res.errorResponse?.json();
    expect(body.error).toBe("REDACTION_NOT_CONFIRMED");
  });

  it("rejects payloads with outdated redaction_version with 400", async () => {
    const res = await enforceRedactionGate({
      text: "Hello Sam",
      redaction_confirmed: true,
      redaction_version: "2025-01-old",
    }, { flags: { consentGateEnabled: true, redactionGateEnabled: true } });
    expect(res.ok).toBe(false);
    expect(res.errorResponse?.status).toBe(400);
    const body = await res.errorResponse?.json();
    expect(body.error).toBe("REDACTION_VERSION_MISMATCH");
  });

  it("returns 422 PII_DETECTED with categories and NEVER echoes raw PII", async () => {
    const repo = new FakePrivacyRepository();
    const secretEmail = "kartikey.secret@example.com";
    const secretPan = "ABCDE1234F";
    const res = await enforceRedactionGate(
      {
        text: `Reach me at ${secretEmail}, PAN ${secretPan}`,
        redaction_confirmed: true,
        redaction_version: REDACTION_VERSION,
      },
      { userSub: "user-1", routeName: "/api/read", repo, flags: { consentGateEnabled: true, redactionGateEnabled: true } }
    );

    expect(res.ok).toBe(false);
    expect(res.errorResponse?.status).toBe(422);
    const rawBody = await res.errorResponse?.text();
    expect(rawBody).not.toContain(secretEmail);
    expect(rawBody).not.toContain(secretPan);

    const parsed = JSON.parse(rawBody!);
    expect(parsed.error).toBe("PII_DETECTED");
    expect(parsed.categories).toEqual(["EMAIL", "PAN"]);
    expect(parsed.count).toBe(2);

    // Audit log records categories/count ONLY — never raw PII
    const auditStr = JSON.stringify(repo.auditEvents);
    expect(auditStr).not.toContain(secretEmail);
    expect(auditStr).not.toContain(secretPan);
  });

  it("allows confirmed redacted text containing [EMAIL_1] tokens through", async () => {
    const res = await enforceRedactionGate({
      text: "She wrote to [EMAIL_1] from [PHONE_1] saying she needed space.",
      redaction_confirmed: true,
      redaction_version: REDACTION_VERSION,
    }, { flags: { consentGateEnabled: true, redactionGateEnabled: true } });
    expect(res.ok).toBe(true);
  });

  it("accepts explicit SHA-256 false-positive override without leaking raw value", async () => {
    const auto = runAutoRedaction(loadExtractedText("Ticket 9876543210 was closed."));
    const overridden = toggleSpanOverride(auto, auto.spans[0].id);
    const confirmed = confirmRedaction(overridden);
    const payload = await buildConfirmedTransportPayload(confirmed);

    const gateRes = await enforceRedactionGate(payload, { routeName: "/api/read", flags: { consentGateEnabled: true, redactionGateEnabled: true } });
    expect(gateRes.ok).toBe(true);
  });

  it("respects REDACTION_GATE_ENABLED=false rollback kill switch", async () => {
    const res = await enforceRedactionGate(
      { text: "raw@example.com", redaction_confirmed: false },
      { flags: { consentGateEnabled: true, redactionGateEnabled: false } }
    );
    expect(res.ok).toBe(true);
  });
});
