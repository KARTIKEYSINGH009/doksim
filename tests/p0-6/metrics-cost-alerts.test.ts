import { describe, expect, it } from "vitest";
import {
  ALL_METRIC_EVENTS,
  METRIC_TTL_SECONDS,
  metricKey,
  readDailyMetrics,
  recordMetricEvent,
  type MetricEventName,
} from "@/lib/observability/metrics";
import { estimateUsageCostAndCaps } from "@/lib/observability/cost";
import { evaluateAlertThresholds } from "@/lib/observability/alerts";
import { verifyCronSecret } from "@/lib/observability/cron-auth";
import type { RedisLike } from "@/lib/redis";

function makeFakeRedis() {
  const store = new Map<string, number | string>();
  const ttls = new Map<string, number>();
  const redis: RedisLike = {
    async get<T>(k: string) {
      return (store.get(k) as T) ?? null;
    },
    async set(k: string, v: string | number, opts?: { ex?: number }) {
      store.set(k, v);
      if (opts?.ex) ttls.set(k, opts.ex);
      return "OK";
    },
    async del(k: string) {
      return store.delete(k) ? 1 : 0;
    },
    async incr(k: string) {
      const next = Number(store.get(k) ?? 0) + 1;
      store.set(k, next);
      return next;
    },
    async incrby(k: string, amount: number) {
      const next = Number(store.get(k) ?? 0) + amount;
      store.set(k, next);
      return next;
    },
    async expire(k: string, seconds: number) {
      ttls.set(k, seconds);
      return 1;
    },
    async eval() {
      throw new Error("eval not used in metrics tests");
    },
  };
  return { redis, store, ttls };
}

function emptyCounts(): Record<MetricEventName, number> {
  return Object.fromEntries(ALL_METRIC_EVENTS.map((e) => [e, 0])) as Record<
    MetricEventName,
    number
  >;
}

describe("P0.6 Metrics, Cost Estimator & Alerts", () => {
  it("records daily Redis counters with 14-day TTL and reads them back", async () => {
    const { redis, ttls } = makeFakeRedis();
    await recordMetricEvent("chat_turn", { day: "2026-12-30", redis });
    await recordMetricEvent("chat_turn", { day: "2026-12-30", redis });
    await recordMetricEvent("pii_rejected", { day: "2026-12-30", redis });

    const snap = await readDailyMetrics({ day: "2026-12-30", redis });
    expect(snap.counts.chat_turn).toBe(2);
    expect(snap.counts.pii_rejected).toBe(1);
    expect(ttls.get(metricKey("2026-12-30", "chat_turn"))).toBe(METRIC_TTL_SECONDS);
  });

  it("computes free-tier $0 actual cost, paid-equivalent estimate, fallback rate, and cap %", () => {
    const counts = emptyCounts();
    counts.chat_turn = 100;
    counts.read = 20;
    counts.fallback_used = 12;
    counts.tokens_in_groq = 500_000;
    counts.tokens_out_groq = 100_000;
    counts.voice_minute = 10;

    const summary = estimateUsageCostAndCaps(counts, { dailyGlobalChatCap: 200 });
    expect(summary.actualBetaUsd).toBe(0);
    expect(summary.paidEquivalentUsd).toBeGreaterThan(0);
    expect(summary.fallbackRate).toBe(0.1);
    expect(summary.globalChatCapPct).toBe(50);
  });

  it("fires critical/warning alerts on 503 fail-closed, kill switch, 80%/100% cap, fallback & PII spikes", () => {
    const counts = emptyCounts();
    counts.guard_503 = 2;
    counts.kill_switch_hit = 3;
    counts.chat_turn = 100;
    counts.fallback_used = 40;
    counts.pii_rejected = 18;
    counts.auth_failure = 25;

    const alerts = evaluateAlertThresholds(counts, { dailyGlobalChatCap: 100 });
    const codes = alerts.map((a) => a.code);
    expect(codes).toContain("GUARD_503_FAIL_CLOSED");
    expect(codes).toContain("KILL_SWITCH_ACTIVE");
    expect(codes).toContain("GLOBAL_CAP_100_PCT");
    expect(codes).toContain("FALLBACK_RATE_SPIKE");
    expect(codes).toContain("PII_REJECTION_SPIKE");
    expect(codes).toContain("AUTH_FAILURE_SPIKE");
  });

  it("stays quiet under normal beta traffic", () => {
    const counts = emptyCounts();
    counts.chat_turn = 25;
    counts.read = 5;
    counts.fallback_used = 1;
    counts.pii_rejected = 2;
    const alerts = evaluateAlertThresholds(counts, { dailyGlobalChatCap: 500 });
    expect(alerts).toHaveLength(0);
  });

  it("enforces CRON_SECRET Bearer authentication on daily digest", () => {
    expect(verifyCronSecret(null, "")).toEqual({ ok: false, status: 503 });
    expect(verifyCronSecret(null, "secret123")).toEqual({ ok: false, status: 401 });
    expect(verifyCronSecret("Bearer wrong", "secret123")).toEqual({ ok: false, status: 401 });
    expect(verifyCronSecret("Bearer secret123", "secret123")).toEqual({ ok: true, status: 200 });
  });

  it("triggers 80% warning before 100% critical cap alert", () => {
    const counts = emptyCounts();
    counts.chat_turn = 85;
    const alerts = evaluateAlertThresholds(counts, { dailyGlobalChatCap: 100 });
    expect(alerts.map((a) => a.code)).toEqual(["GLOBAL_CAP_80_PCT"]);
  });
});
