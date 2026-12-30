import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import { sql } from "drizzle-orm";
import ws from "ws";
import { getEnv, isSyncAvailable, type ServerEnv } from "@/lib/env";
import * as baseSchema from "@/lib/db/schema";
import * as privacySchema from "@/lib/db/privacy-schema";
import * as betaSchema from "@/lib/db/beta-schema";
const schema = { ...baseSchema, ...privacySchema, ...betaSchema };
export { schema as doksimSchema };

/**
 * Option A (P0.3.1 Fix):
 * Uses `@neondatabase/serverless` WebSocket `Pool` + `drizzle-orm/neon-serverless`
 * so EVERY repository operation runs inside an interactive transaction:
 *   BEGIN;
 *   SELECT set_config('app.user_id', $1, true);
 *   <queries + audit insert>;
 *   COMMIT;
 *
 * Why this fixes P0.3:
 * - HTTP driver (`neon-http`) ran each query in a separate stateless HTTP call, so
 *   transaction-local `set_config` never carried over to subsequent queries.
 * - WebSocket `Pool` holds a single pooled connection for the duration of `BEGIN..COMMIT`
 *   (100% compatible with Neon's `-pooler` PgBouncer transaction pooling).
 * - `max: 3` and `idleTimeoutMillis: 10_000` keep Vercel serverless connection counts low
 *   and allow Neon Free Tier to autosuspend cleanly (preserving 100 CU-hrs/mo).
 * - Requires Node.js runtime (`export const runtime = "nodejs"` on sync/auth routes).
 */
neonConfig.webSocketConstructor = ws;

export type DoksimDb = NeonDatabase<typeof schema>;
export type DoksimTx = Parameters<Parameters<DoksimDb["transaction"]>[0]>[0];

let cachedPool: Pool | null = null;
let cachedDb: DoksimDb | null = null;

export function getDbPool(env: ServerEnv = getEnv()): Pool | null {
  if (!isSyncAvailable(env) || !env.DATABASE_URL) {
    return null;
  }

  if (cachedPool) {
    return cachedPool;
  }

  cachedPool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 8_000,
  });
  cachedPool.on("error", (error) => {
    console.error("[Doksim DB] Idle pool client error", error.message);
  });

  return cachedPool;
}

export function getPrivacyDb(env: ServerEnv = getEnv()): DoksimDb | null {
  if (!env.DATABASE_URL) return null;
  if (!cachedPool) {
    cachedPool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 3,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
    });
    cachedPool.on("error", (error) => {
      console.error("[Doksim DB] Idle pool client error", error.message);
    });
  }
  if (!cachedDb) cachedDb = drizzle(cachedPool, { schema });
  return cachedDb;
}

/** Beta/privacy account DB: independent of SYNC_ENABLED, same pooled doksim_app connection. */
export function getBetaDb(env: ServerEnv = getEnv()): DoksimDb | null {
  return getPrivacyDb(env);
}

export function getDb(env: ServerEnv = getEnv()): DoksimDb | null {
  const pool = getDbPool(env);
  if (!pool) return null;

  if (!cachedDb) {
    cachedDb = drizzle(pool, { schema });
  }
  return cachedDb;
}

/**
 * Executes `fn` inside a single PostgreSQL transaction with transaction-local
 * `app.user_id` set via `set_config('app.user_id', userSub, true)`.
 *
 * Guarantees:
 * 1. Fails closed if `userSub` is empty/whitespace.
 * 2. `app.user_id` is set as the FIRST statement in the transaction.
 * 3. PostgreSQL automatically clears transaction-local `app.user_id` on COMMIT/ROLLBACK,
 *    preventing any cross-user context leak across pooled connections.
 */
export async function withUserContext<T>(
  db: DoksimDb,
  userSub: string,
  fn: (tx: DoksimTx) => Promise<T>
): Promise<T> {
  const cleanSub = userSub.trim();
  if (!cleanSub) {
    throw new Error("[Doksim RLS] userSub is required for withUserContext");
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.user_id', ${cleanSub}, true)`);
    return fn(tx);
  });
}

/**
 * Cleanly drains and resets the Pool (used by Vitest integration tests so Node exits cleanly).
 */
export async function closeDbPoolForTests(): Promise<void> {
  if (cachedPool) {
    await cachedPool.end();
    cachedPool = null;
  }
  cachedDb = null;
}
