import { NextRequest, NextResponse } from "next/server";
import { guardAiRoute } from "@/lib/security/ai-guard";
import { FEATURE_REQUIRED_CONSENTS } from "@/lib/privacy/consent";
import { enforceConsentGate } from "@/lib/privacy/gate";
import { safeServerLog } from "@/lib/privacy/log-scrub";
import { refundQuota } from "@/lib/ratelimit/limiter";
import { liveSetup, LIVE_WS } from "@/lib/live-voice";
import { serverEnv } from "@/lib/server-env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/* Realtime Sam voice. The Gemini key lives only in server
   environment variables. This route mints a one-use ephemeral
   token with Sam's setup locked into it, following the Aletheia
   pattern; the raw key never reaches the browser, and the token
   cannot be reused for another session. No key, no fake voice:
   Sam says so plainly instead of browser text-to-speech. */

async function mintToken(key: string, model: string, voiceName: string): Promise<string> {
  const now = Date.now();
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": key,
    },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + 10 * 60_000).toISOString(),
      newSessionExpireTime: new Date(now + 90_000).toISOString(),
      bidiGenerateContentSetup: liveSetup(model, voiceName),
    }),
    signal: AbortSignal.timeout(12000),
  });
  const data = (await res.json().catch(() => null)) as
    | { name?: string; error?: { message?: string } }
    | null;
  if (!res.ok || !data?.name) {
    throw new Error(data?.error?.message || `Token mint failed (${res.status})`);
  }
  return data.name;
}

export async function POST(req: NextRequest) {
  const guard = await guardAiRoute(req, "voice_mint");
  if (!guard.ok) return guard.errorResponse;

  const consentGate = await enforceConsentGate(guard.session.sub, FEATURE_REQUIRED_CONSENTS.voice);
  if (!consentGate.ok) { await refundQuota(guard.receipt); return consentGate.errorResponse; }

  const apiKey = serverEnv("GEMINI", "API", "KEY") || serverEnv("GEMINI", "LIVE", "API", "KEY");
  if (!apiKey) {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      {
        ready: false,
        error: "missing_key",
        message:
          "Realtime voice is not wired yet, and Sam will not fake it. No Gemini key is configured on the server. Typing works, and Hear Sam plays his recorded opening.",
      },
      { status: 501, headers: { "Cache-Control": "no-store" } }
    );
  }

  const voiceName = serverEnv("GEMINI", "LIVE", "VOICE") || "Charon";
  const models = [serverEnv("GEMINI", "LIVE", "MODEL") || "gemini-4-live", "gemini-live-1"].filter(
    (m, i, a) => a.indexOf(m) === i
  );

  let lastError = "";
  for (const model of models) {
    try {
      const token = await mintToken(apiKey, model, voiceName);
      return NextResponse.json(
        { ready: true, token, model, voiceName, wsUrl: LIVE_WS },
        { status: 200, headers: { "Cache-Control": "no-store", ...guard.rateLimitHeaders } }
      );
    } catch {
      // Upstream detail stays server-side; it can carry account text.
      safeServerLog("error", "voice_token_failed", { model });
      lastError = "token";
    }
  }

  await refundQuota(guard.receipt);
  return NextResponse.json(
    {
      ready: false,
      error: "upstream_error",
      message: "Sam's voice did not come through. Try again in a moment.",
    },
    { status: 502, headers: { "Cache-Control": "no-store" } }
  );
}
