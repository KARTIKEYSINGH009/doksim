import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/lib/observability/admin-auth";
import { getRedisClient } from "@/lib/redis";
import { safeServerLog } from "@/lib/privacy/log-scrub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const toggleSchema = z.object({
  feature: z.enum(["all", "chat", "read", "voice"]),
  enabled: z.boolean(),
});

/**
 * POST /api/admin/kill-switch
 * Allows allowlisted admin to toggle P0.2 Redis kill switches from `/admin`.
 */
export async function POST(req: NextRequest) {
  const guard = await requireAdminSession({ req, requireSameOrigin: true });
  if (!guard.ok) return guard.errorResponse;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = toggleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }

  const redis = getRedisClient();
  if (!redis) {
    return NextResponse.json({ error: "redis_unavailable" }, { status: 503 });
  }

  const key = parsed.data.feature === "all" ? "doksim:kill:global" : `doksim:kill:${parsed.data.feature}`;
  if (parsed.data.enabled) {
    await redis.set(key, "1");
  } else {
    await redis.del(key);
  }

  safeServerLog("warn", "admin_kill_switch_toggled", {
    feature: parsed.data.feature,
    enabled: parsed.data.enabled,
  });

  return NextResponse.json(
    { ok: true, feature: parsed.data.feature, enabled: parsed.data.enabled },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
