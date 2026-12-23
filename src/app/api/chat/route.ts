import { NextRequest, NextResponse } from "next/server";
import { readSession } from "@/lib/auth";
import { SAM_CHAT_SYSTEM_PROMPT, buildChatUserMessage, sanitizeChatReply } from "@/lib/sam-chat";
import { generateSamText, hasSamModelKey } from "@/lib/sam-model";
import {
  checkLimits,
  getClientIp,
  getSessionId,
  limitMessage,
  MAX_CHAT_HISTORY_CHARS,
  MAX_CHAT_HISTORY_TURNS,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_CHAT_OUTPUT_TOKENS,
  MAX_READ_SUMMARY_CHARS,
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
  const user = readSession(req);
  if (!user) {
    return NextResponse.json(
      { error: "unauthorized", message: "Sign in with Google first. Sam only works for signed-in guests." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  const ip = getClientIp(req);
  const rl = checkLimits("chat", ip, getSessionId(req), user.sub);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "rate_limited", reason: rl.reason, message: limitMessage("chat", rl) },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds), "Cache-Control": "no-store" } }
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
  if (history && history.reduce((n, t) => n + t.content.length, 0) > MAX_CHAT_HISTORY_CHARS) {
    return NextResponse.json(
      { error: "history_too_long", message: "That history is too long for one reply. Start a new conversation and bring the one thread that matters." },
      { status: 413 }
    );
  }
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
  const readSummary = typeof body.readSummary === "string" ? body.readSummary.trim().slice(0, MAX_READ_SUMMARY_CHARS) : "";

  if (!hasSamModelKey()) {
    return NextResponse.json(
      {
        error: "missing_key",
        mode: "local",
        message: "Live desk is not connected yet. Sam answers locally, and the reply is labelled as local.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const userMessage = buildChatUserMessage({ message, pinnedTranscript, readSummary });
  const result = await generateSamText({
    system: SAM_CHAT_SYSTEM_PROMPT,
    history,
    user: userMessage,
    temperature: 0.55,
    maxTokens: MAX_CHAT_OUTPUT_TOKENS,
  });
  const reply = result ? sanitizeChatReply(result.text) : "";
  if (!reply) {
    return NextResponse.json(
      { error: "upstream_error", message: "Sam's reply did not come through cleanly. Try again." },
      { status: 502 }
    );
  }
  return NextResponse.json(
    { reply, mode: "live", provider: result?.provider },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-RateLimit-Remaining": String(rl.remaining),
      },
    }
  );
}
