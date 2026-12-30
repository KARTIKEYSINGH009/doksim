import { NextRequest, NextResponse } from "next/server";
import { guardAiRoute } from "@/lib/security/ai-guard";
import { refundQuota } from "@/lib/ratelimit/limiter";
import { recordMetricEvent } from "@/lib/observability/metrics";
import {
  CALM_SAM_MESSAGES,
  VOICE_HEARTBEAT_INCREMENT_SEC,
  VOICE_MAX_SESSION_SECONDS,
} from "@/lib/ratelimit/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Called by the browser every 30 seconds while a Gemini Live voice session is active.
 * Meters voice_sec across global, per-user, and per-IP buckets and enforces the
 * hard 10-minute (600s) single-session cap + runtime voice kill switch.
 *
 * Request JSON: { "elapsedSeconds": number }
 * Response JSON (200): { "ok": true, "continue": true, "remainingDailySeconds": number, "remainingSessionSeconds": number }
 * Response JSON (429/503): standard rate-limit / kill-switch JSON; client cleanly closes Live session.
 */
export async function POST(req: NextRequest) {
  const guard = await guardAiRoute(req, "voice_sec", {
    cost: VOICE_HEARTBEAT_INCREMENT_SEC,
  });
  if (!guard.ok) {
    return guard.errorResponse;
  }

  let elapsedSeconds = 0;
  try {
    const body = (await req.json()) as { elapsedSeconds?: unknown };
    if (typeof body?.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)) {
      elapsedSeconds = Math.max(0, Math.floor(body.elapsedSeconds));
    }
  } catch {
    elapsedSeconds = 0;
  }

  const remainingSessionSeconds = Math.max(0, VOICE_MAX_SESSION_SECONDS - elapsedSeconds);
  if (remainingSessionSeconds <= 0) {
    // Cap already reached: do not charge this heartbeat.
    await refundQuota(guard.receipt);
    return NextResponse.json(
      {
        error: "voice_session_limit_reached",
        code: "VOICE_SESSION_CAP",
        feature: "voice_sec",
        message: CALM_SAM_MESSAGES.rateLimitDaily,
        continue: false,
      },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "60",
          ...guard.rateLimitHeaders,
        },
      }
    );
  }

  if (Math.floor(elapsedSeconds / 60) > Math.floor(Math.max(0, elapsedSeconds - 30) / 60)) {
    void recordMetricEvent("voice_minute", { userSub: guard.session.sub });
  }
  return NextResponse.json(
    {
      ok: true,
      continue: true,
      remainingDailySeconds: Number(guard.rateLimitHeaders["X-RateLimit-Remaining"] ?? 0),
      remainingSessionSeconds,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        ...guard.rateLimitHeaders,
      },
    }
  );
}
