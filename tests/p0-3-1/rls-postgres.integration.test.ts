import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { sql } from "drizzle-orm";
import ws from "ws";
import * as baseSchema from "@/lib/db/schema";
import * as privacySchema from "@/lib/db/privacy-schema";
import * as betaSchema from "@/lib/db/beta-schema";
const schema = { ...baseSchema, ...privacySchema, ...betaSchema };
import { withUserContext, type DoksimDb } from "@/lib/db";
import { NeonSyncRepository } from "@/lib/db/repository";
import { upsertCasePayloadSchema } from "@/lib/sync/validation";
import type { ServerEnv } from "@/lib/env";

const TEST_DB_URL = process.env.TEST_DATABASE_URL?.trim();
const describeIfRealDb = TEST_DB_URL ? describe : describe.skip;

describeIfRealDb("P0.3.1 Real-Postgres RLS Enforcement Integration Suite", () => {
  let pool: Pool;
  let db: DoksimDb;
  let repo: NeonSyncRepository;

  const RUN_ID = `rls-test-${Date.now()}`;
  const USER_A = {
    sub: `${RUN_ID}-user-a`,
    email: `${RUN_ID}-a@example.com`,
    name: "RLS User A",
  };
  const USER_B = {
    sub: `${RUN_ID}-user-b`,
    email: `${RUN_ID}-b@example.com`,
    name: "RLS User B",
  };

  const fakeEnv = {
    SESSION_SIGNING_SECRET: "integration_test_secret_at_least_32_characters_01",
  } as unknown as ServerEnv;

  beforeAll(() => {
    neonConfig.webSocketConstructor = ws;
    pool = new Pool({
      connectionString: TEST_DB_URL!,
      max: 2,
      idleTimeoutMillis: 5_000,
    });
    db = drizzle(pool, { schema });
    repo = new NeonSyncRepository(db, fakeEnv);
  });

  afterAll(async () => {
    // Best-effort cleanup of test rows using each user's own RLS context
    try {
      await repo.hardDeleteUserData(USER_A.sub);
      await repo.hardDeleteUserData(USER_B.sub);
      await withUserContext(db, USER_A.sub, (tx) =>
        tx.execute(sql`DELETE FROM users WHERE google_sub = ${USER_A.sub}`)
      );
      await withUserContext(db, USER_B.sub, (tx) =>
        tx.execute(sql`DELETE FROM users WHERE google_sub = ${USER_B.sub}`)
      );
    } finally {
      await pool.end();
    }
  });

  it("1. connects as non-owner doksim_app with rolbypassrls = false", async () => {
    const res = await db.execute(sql`
      SELECT
        current_user AS cur_user,
        (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass_rls,
        (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE relname = 'cases' LIMIT 1) AS cases_owner
    `);
    const row = res.rows[0] as {
      cur_user: string;
      bypass_rls: boolean;
      cases_owner: string;
    };
    expect(row.cur_user).toBe("doksim_app");
    expect(row.bypass_rls).toBe(false);
    expect(row.cases_owner).not.toBe("doksim_app");
  });

  it("2. allows legitimate user with context to CRUD own cases via non-bypass role", async () => {
    await repo.upsertUserOnLogin(USER_A);
    await repo.setSyncOptIn(USER_A.sub, "p0.3.1-test");

    const { caseRow, created } = await repo.upsertCase(
      USER_A.sub,
      upsertCasePayloadSchema.parse({
        clientCaseId: `${RUN_ID}-case-1`,
        title: "User A Private Case",
        redactedText: "[PERSON_A]: Confidential conversation text.",
        redactionConfirmed: true,
        dossier: {
          summary: "Short summary",
          findings: [
            {
              id: "f1",
              claim: "Claim",
              honestyLabel: "Observed",
              exactQuote: "Confidential conversation text.",
            },
          ],
        },
        deskDrawer: {},
      })
    );

    expect(created).toBe(true);
    const fetched = await repo.getCaseById(USER_A.sub, caseRow.id);
    expect(fetched?.title).toBe("User A Private Case");

    const updated = await repo.updateCaseWithVersion(USER_A.sub, caseRow.id, {
      expectedVersion: 1,
      title: "User A Updated Case",
      redactionConfirmed: true,
    });
    expect(updated?.version).toBe(2);
  });

  it("3. denies cross-user read/update/delete even when app WHERE clause is completely omitted", async () => {
    await repo.upsertUserOnLogin(USER_B);
    await repo.setSyncOptIn(USER_B.sub, "p0.3.1-test");

    const { selectedCount, updatedCount, deletedCount } = await withUserContext(
      db,
      USER_B.sub,
      async (tx) => {
        // Raw queries with ZERO WHERE user_id filter — relying purely on Postgres RLS
        const sel = await tx.execute(sql`SELECT id FROM cases`);
        const upd = await tx.execute(
          sql`UPDATE cases SET title = 'pwned-by-b' RETURNING id`
        );
        const del = await tx.execute(sql`DELETE FROM cases RETURNING id`);
        return {
          selectedCount: sel.rows.length,
          updatedCount: upd.rows.length,
          deletedCount: del.rows.length,
        };
      }
    );

    expect(selectedCount).toBe(0);
    expect(updatedCount).toBe(0);
    expect(deletedCount).toBe(0);

    // Confirm User A's case is still intact and unmodified
    const aList = await repo.listCases(USER_A.sub);
    expect(aList.items).toHaveLength(1);
    expect(aList.items[0]?.title).toBe("User A Updated Case");
  });

  it("4. fails closed (0 rows / denied) when app.user_id context is NOT set", async () => {
    const selCases = await db.execute(sql`SELECT id FROM cases`);
    const selUsers = await db.execute(sql`SELECT google_sub FROM users`);
    expect(selCases.rows).toHaveLength(0);
    expect(selUsers.rows).toHaveLength(0);
  });

  it("5. rejects INSERT where user_id != app.user_id via RLS WITH CHECK", async () => {
    await expect(
      withUserContext(db, USER_A.sub, async (tx) => {
        await tx.execute(sql`
          INSERT INTO cases (user_id, client_case_id, content_hash, title, redacted_text, dossier)
          VALUES (${USER_B.sub}, 'forged-id', 'forged-hash', 'Forged', 'Forged text', '{}'::jsonb)
        `);
      })
    ).rejects.toThrow(/row-level security/i);
  });

  it("6. prevents context leak between sequential users and bare queries on the same Pool", async () => {
    const aCount = await withUserContext(db, USER_A.sub, async (tx) => {
      const r = await tx.execute(sql`SELECT id FROM cases`);
      return r.rows.length;
    });
    expect(aCount).toBe(1);

    // Immediately reuse the same pool for User B
    const bCount = await withUserContext(db, USER_B.sub, async (tx) => {
      const r = await tx.execute(sql`SELECT id FROM cases`);
      return r.rows.length;
    });
    expect(bCount).toBe(0);

    // Immediately reuse the same pool with NO context
    const bare = await db.execute(sql`SELECT id FROM cases`);
    expect(bare.rows).toHaveLength(0);
  });
});
