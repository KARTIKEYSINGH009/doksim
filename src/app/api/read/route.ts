import { NextRequest, NextResponse } from "next/server";
import { guardAiRoute } from "@/lib/security/ai-guard";
import { FEATURE_REQUIRED_CONSENTS } from "@/lib/privacy/consent";
import { enforceConsentGate, enforceRedactionGate } from "@/lib/privacy/gate";
import { safeServerLog } from "@/lib/privacy/log-scrub";
import { consumeFallbackQuota, refundQuota } from "@/lib/ratelimit/limiter";
import { SAM_V1_3_SYSTEM_PROMPT, buildUserReadMessage } from "@/lib/sam-prompt";
import { validateAndSanitizeRead } from "@/lib/validate-read";
import { validateAndRepairRead } from "@/lib/eval/guardrails";
import { recordMetricEvent } from "@/lib/observability/metrics";
import { generateSamText, hasSamModelKey } from "@/lib/sam-model";
import {
  MAX_HUNCH_CHARS,
  MAX_READ_OUTPUT_TOKENS,
  MAX_TRANSCRIPT_CHARS,
} from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const guard = await guardAiRoute(req, "read");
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
    await refundQuota(guard.receipt);
    return NextResponse.json(
      { error: "empty_transcript", message: "Nothing on the desk yet. Paste a conversation first." },
      { status: 400 }
    );
  }

  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      {
        error: "transcript_too_long",
        message: `Transcript exceeds the ${MAX_TRANSCRIPT_CHARS.toLocaleString()} character limit for v0.1. Trim it to the core exchange.`,
      },
      { status: 413 }
    );
  }

  if (userHunch.length > MAX_HUNCH_CHARS) {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      {
        error: "hunch_too_long",
        message: `Keep your quarantined hunch under ${MAX_HUNCH_CHARS} characters.`,
      },
      { status: 413 }
    );
  }

  const consentGate = await enforceConsentGate(guard.session.sub, FEATURE_REQUIRED_CONSENTS.read);
  if (!consentGate.ok) { await refundQuota(guard.receipt); return consentGate.errorResponse; }
  const redactionGate = await enforceRedactionGate({
    text: [transcript, userHunch].join("\n"),
    redaction_confirmed: body.redaction_confirmed,
    redaction_version: body.redaction_version,
    redaction_overrides: body.redaction_overrides,
  }, { userSub: guard.session.sub, routeName: "/api/read" });
  if (!redactionGate.ok) { await refundQuota(guard.receipt); return redactionGate.errorResponse; }

  if (!hasSamModelKey()) {
    await refundQuota(guard.receipt);
    return NextResponse.json(
      {
        error: "missing_key",
        message:
          "Live reading is not connected on the server yet. No local read has been substituted.",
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

  const outcome = await generateSamText({
    system: SAM_V1_3_SYSTEM_PROMPT,
    user: userMessage,
    temperature: 0.2,
    maxTokens: MAX_READ_OUTPUT_TOKENS,
    json: true,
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
  if (!result) {
    await refundQuota(guard.receipt);
    if (outcome.fallbackReceipt) await refundQuota(outcome.fallbackReceipt);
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
    const guardrail = await validateAndRepairRead(
      transcript,
      validateAndSanitizeRead(parsed, transcript),
      { route: "/api/read" }
    );
    const sanitized = guardrail.read;
    void recordMetricEvent("read", { userSub: guard.session.sub });
    if (result?.usage?.promptTokens)
      void recordMetricEvent(`tokens_in_${result.provider}` as const, { amount: result.usage.promptTokens });
    if (result?.usage?.completionTokens)
      void recordMetricEvent(`tokens_out_${result.provider}` as const, { amount: result.usage.completionTokens });
    if (outcome.fallbackReceipt) void recordMetricEvent("fallback_used");
    if (guardrail.repaired) void recordMetricEvent("guardrail_repair");
    return NextResponse.json(
      { read: sanitized, mode: "live", provider: result.provider },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          ...guard.rateLimitHeaders,
        },
      }
    );
  } catch {
    await refundQuota(guard.receipt);
    if (outcome.fallbackReceipt) await refundQuota(outcome.fallbackReceipt);
    safeServerLog("error", "read_parse_failed", { provider: result.provider, model: result.model });
    return NextResponse.json(
      {
        error: "parse_or_network_error",
        message: "Sam's read did not come through cleanly. Try again.",
      },
      { status: 502 }
    );
  }
}
