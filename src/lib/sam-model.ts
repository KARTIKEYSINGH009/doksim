import { serverEnv } from "@/lib/server-env";
import type { QuotaReceipt } from "@/lib/ratelimit/limiter";

/* Sam model providers, server only. Groq first, Gemini fallback.
   Groq retired llama-3.3-70b-versatile for free/developer tiers on
   2026-08-16; replacement is openai/gpt-oss-120b. Keys never leave
   the server and upstream bodies are never logged. */

export type SamTurn = { role: "user" | "assistant"; content: string };

export type FallbackGateResult =
  | { allowed: true; receipt: QuotaReceipt }
  | {
      allowed: false;
      httpStatus: number;
      code: string;
      message: string;
      retryAfterSeconds: number;
    };

type GenerateParams = {
  system: string;
  history?: SamTurn[];
  user: string;
  temperature: number;
  maxTokens: number;
  json?: boolean;
  /* P0.2: called only when Groq fails, before any Gemini spend.
     Returning allowed:false blocks the fallback (separate bucket). */
  beforeFallback?: () => Promise<FallbackGateResult>;
};

export type SamGenerateOutcome =
  | { kind: "ok"; result: SamModelResult; fallbackReceipt?: QuotaReceipt }
  | {
      kind: "fallback_blocked";
      httpStatus: number;
      code: string;
      message: string;
      retryAfterSeconds: number;
    }
  | { kind: "failed"; fallbackReceipt?: QuotaReceipt };

export type SamModelResult = {
  text: string;
  provider: "groq" | "gemini";
  model: string;
  usage?: { promptTokens?: number; completionTokens?: number };
};

function logUpstream(provider: string, model: string, status: number | string) {
  console.error(`[doksim] ${provider} upstream failed model=${model} status=${status}`);
}

async function tryGroq(params: GenerateParams): Promise<SamModelResult | null> {
  const apiKey = serverEnv("GROQ", "API", "KEY");
  if (!apiKey) return null;
  const model = serverEnv("GROQ", "MODEL") || "openai/gpt-oss-120b";
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: params.temperature,
        max_tokens: params.maxTokens,
        reasoning_effort: "low",
        ...(params.json ? { response_format: { type: "json_object" } } : {}),
        messages: [
          { role: "system", content: params.system },
          ...(params.history ?? []),
          { role: "user", content: params.user },
        ],
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      logUpstream("groq", model, res.status);
      return null;
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) {
      logUpstream("groq", model, "empty");
      return null;
    }
    return {
      text,
      provider: "groq",
      model,
      usage: {
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
      },
    };
  } catch (err) {
    logUpstream("groq", model, err instanceof Error ? err.name : "network");
    return null;
  }
}

async function tryGemini(params: GenerateParams): Promise<SamModelResult | null> {
  const apiKey = serverEnv("GEMINI", "API", "KEY") || serverEnv("GEMINI", "LIVE", "API", "KEY");
  if (!apiKey) return null;
  const models = [
    serverEnv("GEMINI", "TEXT", "MODEL") || "gemini-3.8-flash",
    "gemini-3.5-flash-lite",
  ].filter((m, i, a) => a.indexOf(m) === i);
  const contents = [
    ...(params.history ?? []).map((t) => ({
      role: t.role === "assistant" ? "model" : "user",
      parts: [{ text: t.content }],
    })),
    { role: "user", parts: [{ text: params.user }] },
  ];
  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: params.system }] },
            contents,
            generationConfig: {
              temperature: params.temperature,
              maxOutputTokens: params.maxTokens,
              ...(params.json ? { responseMimeType: "application/json" } : {}),
            },
          }),
          signal: AbortSignal.timeout(30000),
        }
      );
      if (!res.ok) {
        logUpstream("gemini", model, res.status);
        continue;
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const text = data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? "")
        .join("")
        .trim();
      if (!text) {
        logUpstream("gemini", model, "empty");
        continue;
      }
      return {
          text,
          provider: "gemini",
          model,
          usage: {
            promptTokens: data.usageMetadata?.promptTokenCount,
            completionTokens: data.usageMetadata?.candidatesTokenCount,
          },
        };
    } catch (err) {
      logUpstream("gemini", model, err instanceof Error ? err.name : "network");
    }
  }
  return null;
}

export function hasSamModelKey(): boolean {
  return Boolean(
    serverEnv("GROQ", "API", "KEY") ||
      serverEnv("GEMINI", "API", "KEY") ||
      serverEnv("GEMINI", "LIVE", "API", "KEY")
  );
}

export async function generateSamText(params: GenerateParams): Promise<SamGenerateOutcome> {
  const groq = await tryGroq(params);
  if (groq) return { kind: "ok", result: groq };

  let fallbackReceipt: QuotaReceipt | undefined;
  if (params.beforeFallback) {
    const gate = await params.beforeFallback();
    if (!gate.allowed) {
      return {
        kind: "fallback_blocked",
        httpStatus: gate.httpStatus,
        code: gate.code,
        message: gate.message,
        retryAfterSeconds: gate.retryAfterSeconds,
      };
    }
    fallbackReceipt = gate.receipt;
  }

  const gemini = await tryGemini(params);
  if (gemini) return { kind: "ok", result: gemini, fallbackReceipt };
  return { kind: "failed", fallbackReceipt };
}
