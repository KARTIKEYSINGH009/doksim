import type { MetricEventName } from "@/lib/observability/metrics";
import { estimateUsageCostAndCaps } from "@/lib/observability/cost";

export type AlertSeverity = "warning" | "critical";

export interface TriggeredAlert {
  code:
    | "GUARD_503_FAIL_CLOSED"
    | "KILL_SWITCH_ACTIVE"
    | "GLOBAL_CAP_80_PCT"
    | "GLOBAL_CAP_100_PCT"
    | "FALLBACK_RATE_SPIKE"
    | "PII_REJECTION_SPIKE"
    | "AUTH_FAILURE_SPIKE"
    | "RATE_LIMIT_SPIKE";
  severity: AlertSeverity;
  message: string;
}

export const ALERT_THRESHOLDS = {
  globalCapWarningPct: 80,
  globalCapCriticalPct: 100,
  fallbackRateMinCalls: 10,
  fallbackRateWarning: 0.25,
  piiRejectionDailySpike: 15,
  authFailureDailySpike: 20,
  rateLimitDailySpike: 50,
} as const;

export function evaluateAlertThresholds(
  counts: Record<MetricEventName, number>,
  options?: { dailyGlobalChatCap?: number }
): TriggeredAlert[] {
  const alerts: TriggeredAlert[] = [];
  const summary = estimateUsageCostAndCaps(counts, options);

  if (counts.guard_503 > 0) {
    alerts.push({
      code: "GUARD_503_FAIL_CLOSED",
      severity: "critical",
      message: `P0.2 fail-closed 503 triggered ${counts.guard_503} time(s) — check Upstash Redis health.`,
    });
  }

  if (counts.kill_switch_hit > 0) {
    alerts.push({
      code: "KILL_SWITCH_ACTIVE",
      severity: "warning",
      message: `Kill switch blocked ${counts.kill_switch_hit} request(s) today.`,
    });
  }

  if (summary.globalChatCapPct >= ALERT_THRESHOLDS.globalCapCriticalPct) {
    alerts.push({
      code: "GLOBAL_CAP_100_PCT",
      severity: "critical",
      message: `Daily global chat cap reached (${summary.globalChatCapPct}%).`,
    });
  } else if (summary.globalChatCapPct >= ALERT_THRESHOLDS.globalCapWarningPct) {
    alerts.push({
      code: "GLOBAL_CAP_80_PCT",
      severity: "warning",
      message: `Daily global chat cap at ${summary.globalChatCapPct}%.`,
    });
  }

  if (
    summary.totalAiCalls >= ALERT_THRESHOLDS.fallbackRateMinCalls &&
    summary.fallbackRate >= ALERT_THRESHOLDS.fallbackRateWarning
  ) {
    alerts.push({
      code: "FALLBACK_RATE_SPIKE",
      severity: "warning",
      message: `Groq->Gemini fallback rate is ${(summary.fallbackRate * 100).toFixed(1)}% across ${summary.totalAiCalls} calls.`,
    });
  }

  if (counts.pii_rejected >= ALERT_THRESHOLDS.piiRejectionDailySpike) {
    alerts.push({
      code: "PII_REJECTION_SPIKE",
      severity: "warning",
      message: `422 PII_DETECTED spiked to ${counts.pii_rejected} today (check client redaction flow or abuse).`,
    });
  }

  if (counts.auth_failure >= ALERT_THRESHOLDS.authFailureDailySpike) {
    alerts.push({
      code: "AUTH_FAILURE_SPIKE",
      severity: "warning",
      message: `Auth failures spiked to ${counts.auth_failure} today.`,
    });
  }

  if (counts.rate_limited >= ALERT_THRESHOLDS.rateLimitDailySpike) {
    alerts.push({
      code: "RATE_LIMIT_SPIKE",
      severity: "warning",
      message: `429 rate-limit hits reached ${counts.rate_limited} today.`,
    });
  }

  return alerts;
}
