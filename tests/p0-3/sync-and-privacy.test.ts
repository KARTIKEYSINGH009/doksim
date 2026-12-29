import { describe, expect, it, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { setSyncRepositoryForTests } from "@/lib/db/repository";
import { resetEnvCacheForTests, isSyncAvailable, getEnv } from "@/lib/env";
import {
  MAX_CASES_PER_USER,
  MAX_REDACTED_TEXT_CHARS,
  upsertCasePayloadSchema,
} from "@/lib/sync/validation";
import { guardSyncRoute } from "@/lib/security/sync-guard";
import { FakeSyncRepository } from "./fake-db";

const USER_A = {
  sub: "google-sub-user-a",
  email: "a@example.com",
  name: "User A",
};

const USER_B = {
  sub: "google-sub-user-b",
  email: "b@example.com",
  name: "User B",
};

function makeValidCase(overrides: Record<string, unknown> = {}) {
  return {
    clientCaseId: "local-case-1",
    title: "Manager feedback thread",
    redactedText: "[PERSON_A]: Let us revisit the timeline next Tuesday.",
    redactionConfirmed: true,
    dossier: {
      summary: "Ambiguous postponement with polite framing.",
      findings: [
        {
          id: "f1",
          claim: "Timeline was deferred without a firm commitment.",
          honestyLabel: "Observed",
          exactQuote: "Let us revisit the timeline next Tuesday.",
        },
      ],
    },
    deskDrawer: { folder: "Work", pinned: true },
    ...overrides,
  };
}

describe("P0.3 Neon opt-in sync, RLS isolation, conflict 409, export/delete & payload validation", () => {
  let repo: FakeSyncRepository;

  beforeEach(async () => {
    resetEnvCacheForTests();
    vi.unstubAllEnvs();
    repo = new FakeSyncRepository();
    setSyncRepositoryForTests(repo);
    await repo.upsertUserOnLogin(USER_A);
    await repo.upsertUserOnLogin(USER_B);
  });

  it("blocks case writes with SyncOptInRequiredError (403) before opt-in consent", async () => {
    const parsed = upsertCasePayloadSchema.parse(makeValidCase());
    await expect(repo.upsertCase(USER_A.sub, parsed)).rejects.toThrow(/opt-in/i);
  });

  it("allows case writes after explicit opt-in and enforces cross-user isolation (app + RLS)", async () => {
    await repo.setSyncOptIn(USER_A.sub, "p0.3-v1");
    await repo.setSyncOptIn(USER_B.sub, "p0.3-v1");

    const parsed = upsertCasePayloadSchema.parse(makeValidCase());
    const { caseRow } = await repo.upsertCase(USER_A.sub, parsed);

    // App-layer cross-user read returns null (404)
    expect(await repo.getCaseById(USER_B.sub, caseRow.id)).toBeNull();

    // Simulated RLS check (even with app WHERE filter bypassed, User B sees 0 rows)
    expect(repo.rawQueryCasesUnderRls(USER_B.sub)).toHaveLength(0);
    expect(repo.rawQueryCasesUnderRls(USER_A.sub)).toHaveLength(1);
  });

  it("deduplicates idempotent bulk import by clientCaseId and contentHash", async () => {
    await repo.setSyncOptIn(USER_A.sub, "p0.3-v1");
    const first = upsertCasePayloadSchema.parse(makeValidCase());
    const r1 = await repo.upsertCase(USER_A.sub, first);
    expect(r1.created).toBe(true);

    // Same clientCaseId again -> no duplicate
    const r2 = await repo.upsertCase(USER_A.sub, first);
    expect(r2.created).toBe(false);
    expect(r2.caseRow.id).toBe(r1.caseRow.id);

    // Different clientCaseId with identical normalized redactedText -> deduped by contentHash
    const sameContent = upsertCasePayloadSchema.parse(
      makeValidCase({ clientCaseId: "local-case-duplicate" })
    );
    const r3 = await repo.upsertCase(USER_A.sub, sameContent);
    expect(r3.created).toBe(false);
    expect(r3.duplicateContent).toBe(true);
    expect(repo.rawQueryCasesUnderRls(USER_A.sub)).toHaveLength(1);
  });

  it("returns VersionConflictError (409) with serverCase on stale version update", async () => {
    await repo.setSyncOptIn(USER_A.sub, "p0.3-v1");
    const { caseRow } = await repo.upsertCase(
      USER_A.sub,
      upsertCasePayloadSchema.parse(makeValidCase())
    );

    // First update bumps version 1 -> 2
    const v2 = await repo.updateCaseWithVersion(USER_A.sub, caseRow.id, {
      expectedVersion: 1,
      title: "Updated title v2",
      redactionConfirmed: true,
    });
    expect(v2?.version).toBe(2);

    // Stale update claiming expectedVersion: 1 throws 409 with latest server copy
    await expect(
      repo.updateCaseWithVersion(USER_A.sub, caseRow.id, {
        expectedVersion: 1,
        title: "Stale overwrite",
        redactionConfirmed: true,
      })
    ).rejects.toMatchObject({ status: 409, serverCase: { version: 2 } });
  });

  it("exports ONLY the authenticated user's synced data", async () => {
    await repo.setSyncOptIn(USER_A.sub, "p0.3-v1");
    await repo.setSyncOptIn(USER_B.sub, "p0.3-v1");

    await repo.upsertCase(USER_A.sub, upsertCasePayloadSchema.parse(makeValidCase()));
    await repo.upsertCase(
      USER_B.sub,
      upsertCasePayloadSchema.parse(
        makeValidCase({
          clientCaseId: "b-case-1",
          redactedText: "[PERSON_B]: Completely separate private text.",
        })
      )
    );

    const exportA = await repo.exportUserData(USER_A.sub);
    expect(exportA.user?.googleSub).toBe(USER_A.sub);
    expect(exportA.cases).toHaveLength(1);
    expect(exportA.cases[0]?.userId).toBe(USER_A.sub);
  });

  it("hard-deletes 100% of synced cases and turns sync_opt_in off", async () => {
    await repo.setSyncOptIn(USER_A.sub, "p0.3-v1");
    await repo.upsertCase(USER_A.sub, upsertCasePayloadSchema.parse(makeValidCase()));
    expect(repo.rawQueryCasesUnderRls(USER_A.sub)).toHaveLength(1);

    const res = await repo.hardDeleteUserData(USER_A.sub);
    expect(res.deletedCasesCount).toBe(1);
    expect(repo.rawQueryCasesUnderRls(USER_A.sub)).toHaveLength(0);
    expect((await repo.getUser(USER_A.sub))?.syncOptIn).toBe(false);
  });

  it("rejects payloads with unexpected raw file fields, data URIs, or base64 blobs", () => {
    // Unexpected field rejected by .strict()
    const withRawFile = upsertCasePayloadSchema.safeParse(
      makeValidCase({ rawScreenshot: "anything" })
    );
    expect(withRawFile.success).toBe(false);

    // Embedded data:image URI rejected
    const withDataUri = upsertCasePayloadSchema.safeParse(
      makeValidCase({ redactedText: "data:image/png;base64,iVBORw0KGgoAAAANS" })
    );
    expect(withDataUri.success).toBe(false);

    // Large base64 blob rejected
    const withBase64 = upsertCasePayloadSchema.safeParse(
      makeValidCase({ redactedText: "A".repeat(600) + "==" })
    );
    expect(withBase64.success).toBe(false);

    // Missing redactionConfirmed=true rejected
    const unconfirmed = upsertCasePayloadSchema.safeParse(
      makeValidCase({ redactionConfirmed: false })
    );
    expect(unconfirmed.success).toBe(false);
  });

  it("enforces redactedText length cap and max 50 cases/user cap", async () => {
    const oversized = upsertCasePayloadSchema.safeParse(
      makeValidCase({ redactedText: "x ".repeat(MAX_REDACTED_TEXT_CHARS) })
    );
    expect(oversized.success).toBe(false);

    await repo.setSyncOptIn(USER_A.sub, "p0.3-v1");
    for (let i = 0; i < MAX_CASES_PER_USER; i++) {
      await repo.upsertCase(
        USER_A.sub,
        upsertCasePayloadSchema.parse(
          makeValidCase({
            clientCaseId: `case-${i}`,
            redactedText: `[PERSON_A]: Unique conversation number ${i}.`,
          })
        )
      );
    }

    await expect(
      repo.upsertCase(
        USER_A.sub,
        upsertCasePayloadSchema.parse(
          makeValidCase({
            clientCaseId: "case-overflow",
            redactedText: "[PERSON_A]: One too many cases.",
          })
        )
      )
    ).rejects.toMatchObject({ status: 422 });
  });

  it("gracefully disables sync (503) when DATABASE_URL is absent in local dev", async () => {
    setSyncRepositoryForTests(null);
    const devEnv = getEnv({
      NODE_ENV: "test",
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost:3000",
      ALLOWED_ORIGINS: "http://localhost:3000",
      GOOGLE_CLIENT_ID: "dev-client-id.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "dev-client-secret-placeholder",
      SESSION_SIGNING_SECRET: "dev_only_secret_at_least_32_characters_long_0001",
      GROQ_API_KEY: "dev-groq-key",
      GEMINI_API_KEY: "dev-gemini-key",
      SYNC_ENABLED: "false",
    });

    expect(isSyncAvailable(devEnv)).toBe(false);

    const req = new NextRequest("http://localhost:3000/api/cases", { method: "GET" });
    const guard = await guardSyncRoute(req, {
      env: devEnv,
      sessionOverride: {
        sub: USER_A.sub,
        ver: 1,
        iat: 1,
        exp: 9999999999,
        abs_exp: 9999999999,
        user: USER_A,
      },
    });
    expect(guard.ok).toBe(false);
    expect(guard.errorResponse?.status).toBe(503);
  });

  it("tombstone-deletes a case and excludes it from default listCases", async () => {
    await repo.setSyncOptIn(USER_A.sub, "p0.3-v1");
    const { caseRow } = await repo.upsertCase(
      USER_A.sub,
      upsertCasePayloadSchema.parse(makeValidCase())
    );
    const deleted = await repo.tombstoneDeleteCase(USER_A.sub, caseRow.id);
    expect(deleted?.deletedAt).not.toBeNull();
    expect(deleted?.version).toBe(2);

    const active = await repo.listCases(USER_A.sub);
    expect(active.items).toHaveLength(0);

    const withDeleted = await repo.listCases(USER_A.sub, { includeDeleted: true });
    expect(withDeleted.items).toHaveLength(1);
  });
});
