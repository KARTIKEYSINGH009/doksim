#!/usr/bin/env tsx
/**
 * Doksim P0.4 Retention Purge Script (Free-Tier Friendly)
 *
 * Why a CLI / GitHub Actions script instead of Vercel Cron:
 * 1. Keeps `DATABASE_URL_ADMIN` completely off Vercel runtime (zero privileged HTTP cron route).
 * 2. Vercel Hobby Cron allows max 2 daily jobs with ±59m jitter; GitHub Actions free tier
 *    gives 2,000 mins/mo and runs cleanly on a weekly schedule or manual trigger.
 *
 * Usage (Staging first!):
 *   DATABASE_URL_ADMIN="postgres://..." npx tsx scripts/retention-purge.ts --dry-run
 *   DATABASE_URL_ADMIN="postgres://..." npx tsx scripts/retention-purge.ts
 */

import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const adminUrl = process.env.DATABASE_URL_ADMIN;
  if (!adminUrl) {
    console.error("ERROR: DATABASE_URL_ADMIN is required to run retention purge.");
    process.exit(1);
  }

  const tombstoneDays = Math.max(1, Number(process.env.RETENTION_TOMBSTONE_DAYS ?? 30));
  const auditDays = Math.max(30, Number(process.env.RETENTION_AUDIT_LOG_DAYS ?? 180));

  const pool = new Pool({ connectionString: adminUrl, max: 1 });
  try {
    if (dryRun) {
      const tombRes = await pool.query(
        `SELECT count(*)::int AS cnt FROM cases WHERE deleted_at IS NOT NULL AND deleted_at < now() - ($1::int || ' days')::interval`,
        [tombstoneDays]
      );
      const auditRes = await pool.query(
        `SELECT count(*)::int AS cnt FROM audit_logs WHERE created_at < now() - ($1::int || ' days')::interval`,
        [auditDays]
      );
      console.log(
        JSON.stringify({
          mode: "dry-run",
          tombstoneDays,
          auditDays,
          wouldDeleteTombstones: tombRes.rows[0]?.cnt ?? 0,
          wouldDeleteAuditLogs: auditRes.rows[0]?.cnt ?? 0,
        })
      );
      return;
    }

    const delTomb = await pool.query(
      `DELETE FROM cases WHERE deleted_at IS NOT NULL AND deleted_at < now() - ($1::int || ' days')::interval`,
      [tombstoneDays]
    );
    const delAudit = await pool.query(
      `DELETE FROM audit_logs WHERE created_at < now() - ($1::int || ' days')::interval`,
      [auditDays]
    );

    console.log(
      JSON.stringify({
        mode: "executed",
        tombstoneDays,
        auditDays,
        deletedTombstones: delTomb.rowCount ?? 0,
        deletedAuditLogs: delAudit.rowCount ?? 0,
      })
    );
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Retention purge failed:", err instanceof Error ? err.message : "unknown");
  process.exit(1);
});
