import { NextRequest, NextResponse } from "next/server";
import { SAM_CHAT_SYSTEM_PROMPT, buildChatUserMessage, sanitizeChatReply } from "@/lib/sam-chat";
import { serverEnv } from "@/lib/server-env";
import {
  checkRateLimit,
  getClientIp,
  MAX_CHAT_HISTORY_TURNS,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_TRANSCRIPT_CHARS,
} from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/* Sam in conversation. Free talk, and follow-up on the pinned
   transcript when one is on the desk. The model key lives only in
   server environment variables; when it is missing the client
   falls back to a local reply that is labelled as local. */

type ChatTurn = { role: "user" | "assistant"; content: string };

function parseHistory(value: unknown): ChatTurn[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_CHAT_HISTORY_TURNS) return null;
  const turns: ChatTurn[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return null;
    const text = content.trim();
    if (!text || text.length > MAX_CHAT_MESSAGE_CHARS) return null;
    turns.push({ role, content: text });
  }
  return turns;
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const rl = checkRateLimit(`chat:${ip}`, 30, 10 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "rate_limited",
        message: "Too many messages in a short window. Sit with the last one a moment, then ask again.",
      },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds) } }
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

  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) {
    return NextResponse.json(
      { error: "empty_message", message: "Say the thing first. Sam is listening." },
      { status: 400 }
    );
  }
  if (message.length > MAX_CHAT_MESSAGE_CHARS) {
    return NextResponse.json(
      {
        error: "message_too_long",
        message: `Keep one message under ${MAX_CHAT_MESSAGE_CHARS.toLocaleString()} characters. A whole conversation belongs in Read mode, across the desk.`,
      },
      { status: 413 }
    );
  }

  const history = parseHistory(body.history);
  if (!history) {
    return NextResponse.json(
      { error: "invalid_history", message: "Conversation history was malformed." },
      { status: 400 }
    );
  }

  const pinnedTranscript =
    typeof body.pinnedTranscript === "string" ? body.pinnedTranscript.trim() : "";
  if (pinnedTranscript.length > MAX_TRANSCRIPT_CHARS) {
    return NextResponse.json(
      { error: "transcript_too_long", message: "Pinned transcript is too long for one follow-up." },
      { status: 413 }
    );
  }
  const readSummary = typeof body.readSummary === "string" ? body.readSummary.trim().slice(0, 4000) : "";

  const keyName = ["GROQ", "API", "KEY"];
  const apiKey = serverEnv(...keyName);
  if (!apiKey) {
    return NextResponse.json(
      {
        error: "missing_key",
        mode: "local",
        message: "Live desk is not connected yet. Sam answers locally, and the reply is labelled as local.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const model = serverEnv("GROQ", "MODEL") || "llama-3.3-70b-versatile";
  const userMessage = buildChatUserMessage({ message, pinnedTranscript, readSummary });

  try {
    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.55,
        max_tokens: 520,
        messages: [
          { role: "system", content: SAM_CHAT_SYSTEM_PROMPT },
          ...history,
          { role: "user", content: userMessage },
        ],
      }),
      signal: AbortSignal.timeout(25000),
    });

    if (!groqRes.ok) {
      return NextResponse.json(
        { error: "upstream_error", message: "Sam's reply did not come through cleanly. Try again." },
        { status: 502 }
      );
    }

    const data = (await groqRes.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = data.choices?.[0]?.message?.content;
    const reply = raw ? sanitizeChatReply(raw) : "";
    if (!reply) {
      return NextResponse.json(
        { error: "empty_response", message: "Sam's reply did not come through cleanly. Try again." },
        { status: 502 }
      );
    }

    return NextResponse.json(
      { reply, mode: "live" },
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
      { error: "network_error", message: "Sam's reply did not come through cleanly. Try again." },
      { status: 502 }
    );
  }
}
