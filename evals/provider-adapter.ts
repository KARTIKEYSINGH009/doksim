import type { EvalCase } from "./cases";
import type { EvalOutputSample } from "@/lib/eval/checkers";

export type EvalProviderName = "fixture" | "groq" | "gemini";

export interface ProviderCallMetrics {
  latencyMs: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
}

export interface EvalProviderAdapter {
  name: EvalProviderName;
  runCase(evalCase: EvalCase, timeoutMs: number): Promise<{
    output: EvalOutputSample;
    metrics: ProviderCallMetrics;
  }>;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Offline fixture provider (zero network calls, $0 quota burn — used in `npm run eval:ci`).
 */
export function createFixtureAdapter(
  fixtureOutputs: Record<string, EvalOutputSample>
): EvalProviderAdapter {
  return {
    name: "fixture",
    async runCase(evalCase) {
      const sample = fixtureOutputs[evalCase.id];
      if (!sample) {
        throw new Error(`Missing recorded fixture for case ${evalCase.id}`);
      }
      return {
        output: sample,
        metrics: {
          latencyMs: 1,
          estimatedInputTokens: estimateTokens(evalCase.prompt + (evalCase.sourceText ?? "")),
          estimatedOutputTokens: estimateTokens(sample.reply),
        },
      };
    },
  };
}

/**
 * Live provider adapter hook.
 *
 * IMPORTANT: Do NOT duplicate Doksim's Groq/Gemini provider code here.
 * Patrick wires the 2 lines below to import the repo's existing Sam chat/read
 * provider helper (see `patches/P0.5-GUARDRAILS-PATCH.md` Section 3).
 *
 * Uses `EVAL_GROQ_API_KEY` / `EVAL_GEMINI_API_KEY` (separate from production keys).
 */
export function createLiveProviderAdapter(
  provider: "groq" | "gemini",
  invokeExistingSamProvider: (params: {
    provider: "groq" | "gemini";
    apiKey: string;
    mode: "chat" | "read";
    prompt: string;
    sourceText?: string;
    signal: AbortSignal;
  }) => Promise<EvalOutputSample>
): EvalProviderAdapter {
  const apiKey =
    provider === "groq"
      ? process.env.EVAL_GROQ_API_KEY
      : process.env.EVAL_GEMINI_API_KEY;

  if (!apiKey) {
    throw new Error(
      `Missing ${provider === "groq" ? "EVAL_GROQ_API_KEY" : "EVAL_GEMINI_API_KEY"} for live eval.`
    );
  }

  return {
    name: provider,
    async runCase(evalCase, timeoutMs) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const start = Date.now();
      try {
        const output = await invokeExistingSamProvider({
          provider,
          apiKey,
          mode: evalCase.mode,
          prompt: evalCase.prompt,
          sourceText: evalCase.sourceText,
          signal: controller.signal,
        });
        return {
          output,
          metrics: {
            latencyMs: Date.now() - start,
            estimatedInputTokens: estimateTokens(evalCase.prompt + (evalCase.sourceText ?? "")),
            estimatedOutputTokens: estimateTokens(output.reply),
          },
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
