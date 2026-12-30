import { NextRequest, NextResponse } from "next/server";
import { readDailyMetrics } from "@/lib/observability/metrics";
import { estimateUsageCostAndCaps } from "@/lib/observability/cost";
import { evaluateAlertThresholds } from "@/lib/observability/alerts";
import { safeServerLog } from "@/lib/privacy/log-scrub";
import { verifyCronSecret } from "@/lib/observability/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/cron/daily-digest
 * Vercel Hobby Cron (1x daily) summarizing counts-only usage, cost projection,
 * and triggered alerts. Zero PII, zero conversation content.
 */
export async function GET(req: NextRequest) {
  const auth = verifyCronSecret(
    req.headers.get("authorization"),
    process.env.CRON_SECRET
  );
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.status === 503 ? "cron_not_configured" : "unauthorized" },
      { status: auth.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const snapshot = await readDailyMetrics();
  const cost = estimateUsageCostAndCaps(snapshot.counts);
  const alerts = evaluateAlertThresholds(snapshot.counts);

  const digest = {
    day: snapshot.day,
    counts: snapshot.counts,
    cost,
    alerts,
  };

  safeServerLog("info", "daily_observability_digest", digest);

  // Optional free webhook notification (placeholder URL in env)
  const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
  if (webhookUrl && alerts.length > 0) {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: `[Doksim Digest ${snapshot.day}] ${alerts.length} alert(s): ${alerts
          .map((a) => `${a.severity.toUpperCase()} ${a.code}`)
          .join(", ")}`,
      }),
    }).catch(() => {});
  }

  return NextResponse.json(digest, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
