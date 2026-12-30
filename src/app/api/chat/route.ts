import { NextRequest, NextResponse } from "next/server";
import { guardAiRoute } from "@/lib/security/ai-guard";
import { FEATURE_REQUIRED_CONSENTS } from "@/lib/privacy/consent";
import { enforceConsentGate, enforceRedactionGate } from "@/lib/privacy/gate";
import { consumeFallbackQuota, refundQuota } from "@/lib/ratelimit/limiter";
import { SAM_CHAT_SYSTEM_PROMPT, buildChatUserMessage, sanitizeChatReply } from "@/lib/sam-chat";
import { generateSamText, hasSamModelKey } from "@/lib/sam-model";
import { validateAndRepairChatReply } from "@/lib/eval/guardrails";
import { recordMetricEvent } from "@/lib/observability/metrics";
import {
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
   server environment variables; failures return an honest error
   and the client never substitutes a local reply. */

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
  const guard = await guardAiRoute(req, "chat");
  if (!guard.ok) return guard.errorResponse;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      { error: "invalid_json", message: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      { error: "empty_message", message: "Say the thing first. Sam is listening." },
      { status: 400 }
    );
  }
  if (message.length > MAX_CHAT_MESSAGE_CHARS) {
    await refundQuota(guard.receipt);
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
    await refundQuota(guard.receipt);
    return NextResponse.json(
      { error: "history_too_long", message: "That history is too long for one reply. Start a new conversation and bring the one thread that matters." },
      { status: 413 }
    );
  }
  if (!history) {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      { error: "invalid_history", message: "Conversation history was malformed." },
      { status: 400 }
    );
  }

  const pinnedTranscript =
    typeof body.pinnedTranscript === "string" ? body.pinnedTranscript.trim() : "";
  if (pinnedTranscript.length > MAX_TRANSCRIPT_CHARS) {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      { error: "transcript_too_long", message: "Pinned transcript is too long for one follow-up." },
      { status: 413 }
    );
  }
  const readSummary = typeof body.readSummary === "string" ? body.readSummary.trim().slice(0, MAX_READ_SUMMARY_CHARS) : "";

  const consentGate = await enforceConsentGate(guard.session.sub, FEATURE_REQUIRED_CONSENTS.chat);
  if (!consentGate.ok) { await refundQuota(guard.receipt); return consentGate.errorResponse; }
  const redactionGate = await enforceRedactionGate({
    text: [message, ...history.map((t) => t.content), pinnedTranscript, readSummary].join("\n"),
    redaction_confirmed: body.redaction_confirmed,
    redaction_version: body.redaction_version,
    redaction_overrides: body.redaction_overrides,
  }, { userSub: guard.session.sub, routeName: "/api/chat" });
  if (!redactionGate.ok) { await refundQuota(guard.receipt); return redactionGate.errorResponse; }

  if (!hasSamModelKey()) {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      {
        error: "missing_key",
        mode: "local",
        message: "Live Sam chat is not connected on the server yet. No local reply has been substituted.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const userMessage = buildChatUserMessage({ message, pinnedTranscript, readSummary });
  const outcome = await generateSamText({
    system: SAM_CHAT_SYSTEM_PROMPT,
    history,
    user: userMessage,
    temperature: 0.55,
    maxTokens: MAX_CHAT_OUTPUT_TOKENS,
    beforeFallback: async () => {
      const fb = await consumeFallbackQuota({
        userSub: guard.session.sub,
        clientIp: guard.clientIp,
      });
      return fb.allowed
        ? { allowed: true as const, receipt: fb.receipt }
        : {
            allowed: false as const,
            httpStatus: fb.httpStatus,
            code: fb.code,
            message: fb.message,
            retryAfterSeconds: fb.retryAfterSeconds,
          };
    },
  });
  if (outcome.kind === "fallback_blocked") {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      {
        error: outcome.httpStatus === 503 ? "feature_paused" : "rate_limit_exceeded",
        code: outcome.code,
        feature: "fallback",
        message: outcome.message,
        retryAfterSeconds: outcome.retryAfterSeconds,
      },
      {
        status: outcome.httpStatus,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(outcome.retryAfterSeconds),
        },
      }
    );
  }
  const result = outcome.kind === "ok" ? outcome.result : null;
  const sanitized = result ? sanitizeChatReply(result.text) : "";
  // P0.5 guardrail: deterministic repair only. No regeneration call,
  // so a violating reply never spends extra provider quota.
  const guardrail = sanitized
    ? await validateAndRepairChatReply(sanitized, { route: "/api/chat" })
    : null;
  const reply = guardrail?.reply ?? "";
  if (!reply) {
    await refundQuota(guard.receipt);
    if (outcome.fallbackReceipt) await refundQuota(outcome.fallbackReceipt);
    return NextResponse.json(
      { error: "upstream_error", message: "Sam's reply did not come through cleanly. Try again." },
      { status: 502 }
    );
  }
  void recordMetricEvent("chat_turn", { userSub: guard.session.sub });
    if (result?.usage?.promptTokens)
      void recordMetricEvent(`tokens_in_${result.provider}` as const, { amount: result.usage.promptTokens });
    if (result?.usage?.completionTokens)
      void recordMetricEvent(`tokens_out_${result.provider}` as const, { amount: result.usage.completionTokens });
  if (outcome.fallbackReceipt) void recordMetricEvent("fallback_used");
  if (guardrail?.repaired) void recordMetricEvent("guardrail_repair");
  return NextResponse.json(
    { reply, mode: "live", provider: result?.provider },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        ...guard.rateLimitHeaders,
      },
    }
  );
}
