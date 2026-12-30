import type { MetricEventName } from "@/lib/observability/metrics";
import { BETA_QUOTAS } from "@/lib/ratelimit/config";

/**
 * Placeholder estimated paid-equivalent USD rates per 1M tokens.
 * Clearly labeled as ESTIMATES — Doksim runs on $0 free tiers during closed beta,
 * so `actualBetaUsd` is $0 while `paidEquivalentUsd` projects post-beta unit economics.
 */
export const ESTIMATED_PAID_RATES_PER_1M_TOKENS = {
  groqInputUsd: 0.15,
  groqOutputUsd: 0.6,
  geminiInputUsd: 0.1,
  geminiOutputUsd: 0.4,
  voicePerMinuteUsd: 0.015,
} as const;

export interface CostAndCapSummary {
  actualBetaUsd: 0;
  paidEquivalentUsd: number;
  totalAiCalls: number;
  fallbackRate: number;
  globalChatCapPct: number;
  note: string;
}

export function estimateUsageCostAndCaps(
  counts: Record<MetricEventName, number>,
  options?: { dailyGlobalChatCap?: number }
): CostAndCapSummary {
  const groqIn = (counts.tokens_in_groq / 1_000_000) * ESTIMATED_PAID_RATES_PER_1M_TOKENS.groqInputUsd;
  const groqOut = (counts.tokens_out_groq / 1_000_000) * ESTIMATED_PAID_RATES_PER_1M_TOKENS.groqOutputUsd;
  const gemIn = (counts.tokens_in_gemini / 1_000_000) * ESTIMATED_PAID_RATES_PER_1M_TOKENS.geminiInputUsd;
  const gemOut = (counts.tokens_out_gemini / 1_000_000) * ESTIMATED_PAID_RATES_PER_1M_TOKENS.geminiOutputUsd;
  const voice = counts.voice_minute * ESTIMATED_PAID_RATES_PER_1M_TOKENS.voicePerMinuteUsd;

  const paidEquivalentUsd = Number((groqIn + groqOut + gemIn + gemOut + voice).toFixed(4));
  const totalAiCalls = counts.chat_turn + counts.read;
  const fallbackRate =
    totalAiCalls > 0 ? Number((counts.fallback_used / totalAiCalls).toFixed(4)) : 0;

  const cap = options?.dailyGlobalChatCap ?? BETA_QUOTAS.chat.globalPerDay;
  const globalChatCapPct =
    cap > 0 ? Number(((counts.chat_turn / cap) * 100).toFixed(1)) : 0;

  return {
    actualBetaUsd: 0,
    paidEquivalentUsd,
    totalAiCalls,
    fallbackRate,
    globalChatCapPct,
    note: "Free-tier beta ($0 actual spend); paidEquivalentUsd is a placeholder projection.",
  };
}
