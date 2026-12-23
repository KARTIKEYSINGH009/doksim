import { NextRequest, NextResponse } from "next/server";
import { readSession } from "@/lib/auth";
import { SAM_V1_3_SYSTEM_PROMPT, buildUserReadMessage } from "@/lib/sam-prompt";
import { validateAndSanitizeRead } from "@/lib/validate-read";
import { generateSamText, hasSamModelKey } from "@/lib/sam-model";
import {
  checkLimits,
  getSessionId,
  limitMessage,
  MAX_HUNCH_CHARS,
  MAX_READ_OUTPUT_TOKENS,
  MAX_TRANSCRIPT_CHARS,
} from "@/lib/rate-limit";

export const runtime = "nodejs";

function getClientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "local";
}

export async function POST(req: NextRequest) {
  const user = readSession(req);
  if (!user) {
    return NextResponse.json(
      { error: "unauthorized", message: "Sign in with Google first. Sam only works for signed-in guests." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  const ip = getClientIp(req);
  const rl = checkLimits("read", ip, getSessionId(req), user.sub);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "rate_limited", reason: rl.reason, message: limitMessage("read", rl) },
      {
        status: 429,
        headers: { "Retry-After": String(rl.retryAfterSeconds), "Cache-Control": "no-store" },
      }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const transcript = typeof body.transcript === "string" ? body.transcript.trim() : "";
  const targetName = typeof body.targetName === "string" ? body.targetName.trim().slice(0, 80) : "";
  const contextType = typeof body.contextType === "string" ? body.contextType.trim().slice(0, 40) : "other";
  const userHunch = typeof body.userHunch === "string" ? body.userHunch.trim() : "";
  const register =
    body.register && typeof body.register === "object"
      ? (body.register as {
          primaryAxis: "WATCHFUL" | "BOLD";
          edgeAxis: "GENTLE" | "BLUNT";
          directAxis: "QUIET" | "DIRECT";
          trustAxis: "TRUSTING" | "TESTING";
        })
      : undefined;

  if (!transcript) {
    return NextResponse.json(
      { error: "empty_transcript", message: "Nothing on the desk yet. Paste a conversation first." },
      { status: 400 }
    );
  }

  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    return NextResponse.json(
      {
        error: "transcript_too_long",
        message: `Transcript exceeds the ${MAX_TRANSCRIPT_CHARS.toLocaleString()} character limit for v0.1. Trim it to the core exchange.`,
      },
      { status: 413 }
    );
  }

  if (userHunch.length > MAX_HUNCH_CHARS) {
    return NextResponse.json(
      {
        error: "hunch_too_long",
        message: `Keep your quarantined hunch under ${MAX_HUNCH_CHARS} characters.`,
      },
      { status: 413 }
    );
  }

  if (!hasSamModelKey()) {
    return NextResponse.json(
      {
        error: "missing_key",
        message:
          "Live reading is not connected on this preview yet. You can inspect the offline canon sample below instead.",
      },
      { status: 503 }
    );
  }

  const userMessage = buildUserReadMessage({
    transcript,
    targetName,
    contextType,
    userHunch,
    register,
  });

  const result = await generateSamText({
    system: SAM_V1_3_SYSTEM_PROMPT,
    user: userMessage,
    temperature: 0.2,
    maxTokens: MAX_READ_OUTPUT_TOKENS,
    json: true,
  });
  if (!result) {
    return NextResponse.json(
      {
        error: "upstream_error",
        message: "Sam's read did not come through cleanly. Try again.",
      },
      { status: 502 }
    );
  }
  try {
    const parsed = JSON.parse(result.text) as Record<string, unknown>;
    const sanitized = validateAndSanitizeRead(parsed, transcript);
    return NextResponse.json(
      { read: sanitized, mode: "live", provider: result.provider },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-RateLimit-Remaining": String(rl.remaining),
        },
      }
    );
  } catch {
    console.error(`[doksim] read parse failed provider=${result.provider} model=${result.model}`);
    return NextResponse.json(
      {
        error: "parse_or_network_error",
        message: "Sam's read did not come through cleanly. Try again.",
      },
      { status: 502 }
    );
  }
}
