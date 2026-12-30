import { NextRequest, NextResponse } from "next/server";
import { runHealthCheck } from "@/lib/observability/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health
 * - Shallow (default): fast 200 OK, or 500 misconfigured (no details).
 * - Deep (`?deep=1`): bounded Redis/DB ping; 503 if degraded.
 */
export async function GET(req: NextRequest) {
  const deep = req.nextUrl.searchParams.get("deep") === "1";
  const result = await runHealthCheck(deep);
  return NextResponse.json(result.body, {
    status: result.statusCode,
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
}
