import { NextRequest, NextResponse } from "next/server";
import { SAM_V1_3_SYSTEM_PROMPT, buildUserReadMessage } from "@/lib/sam-prompt";
import { validateAndSanitizeRead } from "@/lib/validate-read";
import { serverEnv } from "@/lib/server-env";
import {
  checkRateLimit,
  MAX_HUNCH_CHARS,
  MAX_TRANSCRIPT_CHARS,
} from "@/lib/rate-limit";

export const runtime = "nodejs";

function getClientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "local";
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(ip);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "rate_limited",
        message:
          "Too many reads in a short window. Let the flat white sit for a few minutes and try again.",
      },
      {
        status: 429,
        headers: { "Retry-After": String(rl.retryAfterSeconds) },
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
  const contextType = typeof body.contextType === "string" ? body.contextType.trim() : "other";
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

  const apiKey = serverEnv("GROQ", "API", "KEY");
  if (!apiKey) {
    return NextResponse.json(
      {
        error: "missing_key",
        message:
          "Live reading is not connected on this preview yet (GROQ_API_KEY is not configured in environment variables). You can inspect the offline canon sample below instead.",
      },
      { status: 503 }
    );
  }

  const model = serverEnv("GROQ", "MODEL") || "llama-3.3-70b-versatile";
  const userMessage = buildUserReadMessage({
    transcript,
    targetName,
    contextType,
    userHunch,
    register,
  });

  try {
    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 2200,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SAM_V1_3_SYSTEM_PROMPT },
          { role: "user", content: userMessage },
        ],
      }),
    });

    if (!groqRes.ok) {
      return NextResponse.json(
        {
          error: "upstream_error",
          message: "Sam's read did not come through cleanly. Try again.",
        },
        { status: 502 }
      );
    }

    const data = (await groqRes.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content;
    if (!rawContent) {
      return NextResponse.json(
        {
          error: "empty_response",
          message: "Sam's read did not come through cleanly. Try again.",
        },
        { status: 502 }
      );
    }

    const parsed = JSON.parse(rawContent) as Record<string, unknown>;
    const sanitized = validateAndSanitizeRead(parsed, transcript);

    return NextResponse.json(
      { read: sanitized, mode: "live" },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-RateLimit-Remaining": String(rl.remaining),
        },
      }
    );
  } catch {
    return NextResponse.json(
      {
        error: "parse_or_network_error",
        message: "Sam's read did not come through cleanly. Try again.",
      },
      { status: 502 }
    );
  }
}
