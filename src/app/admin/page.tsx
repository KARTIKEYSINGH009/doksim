import type { Metadata } from "next";
import { requireAdminSession } from "@/lib/observability/admin-auth";
import { readDailyMetrics, readRangeMetrics } from "@/lib/observability/metrics";
import { estimateUsageCostAndCaps } from "@/lib/observability/cost";
import { evaluateAlertThresholds } from "@/lib/observability/alerts";
import { getPrivacyGateFlags } from "@/lib/privacy/gate";
import { isEvalGuardrailsEnabled } from "@/lib/eval/guardrails";
import KillSwitchControls from "./KillSwitchControls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Doksim Ops — Admin",
  robots: { index: false, follow: false },
};

/**
 * Minimal, separate server-rendered Admin Dashboard (/admin).
 * - Gated by `ADMIN_EMAILS` allowlist + authenticated session.
 * - Counts, usage, cost projection, abuse counters, and feature flags ONLY.
 * - NEVER displays user cases, conversation text, or impersonation tools.
 * - Full operational actions (revoke, user list, privacy_requests) live in `scripts/admin.ts` CLI.
 */
export default async function AdminDashboardPage() {
  const guard = await requireAdminSession();
  if (!guard.ok) {
    return (
      <main className="mx-auto max-w-xl px-6 py-16 text-sm" style={{ color: "var(--ink-primary)" }}>
        <h1 className="text-lg font-semibold">Access Restricted</h1>
        <p className="mt-2 opacity-75">
          This operations page is restricted to allowlisted Doksim administrators.
        </p>
      </main>
    );
  }

  const [today, week] = await Promise.all([readDailyMetrics(), readRangeMetrics(7)]);
  const todayCost = estimateUsageCostAndCaps(today.counts);
  const weekCost = estimateUsageCostAndCaps(week.totals);
  const alerts = evaluateAlertThresholds(today.counts);
  const privacyFlags = getPrivacyGateFlags();
  const guardrailsOn = isEvalGuardrailsEnabled();

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-6 py-10 text-sm" style={{ color: "var(--ink-primary)" }}>
      <header className="border-b pb-4">
        <h1 className="text-xl font-semibold">Doksim Beta Ops (Counts Only)</h1>
        <p className="mt-1 text-xs opacity-75">
          Zero conversation content, zero case access, zero impersonation. Use{" "}
          <code>npx tsx scripts/admin.ts</code> locally for revoke/user/request queues.
        </p>
      </header>

      {/* Active Alerts */}
      <section className="p-5" style={{ borderRadius: 26, border: "1px solid var(--border-hairline)", background: "var(--bg-surface)", boxShadow: "var(--shadow-soft)" }}>
        <h2 className="text-xs font-semibold uppercase tracking-wide opacity-75">
          Active Threshold Alerts ({alerts.length})
        </h2>
        {alerts.length === 0 ? (
          <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">
            All beta operational thresholds normal today ({today.day}).
          </p>
        ) : (
          <ul className="mt-2 space-y-1 text-xs">
            {alerts.map((a) => (
              <li key={a.code} className="font-medium text-amber-700 dark:text-amber-300">
                [{a.severity.toUpperCase()}] {a.code}: {a.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Usage & Cost Table */}
      <section className="p-5" style={{ borderRadius: 26, border: "1px solid var(--border-hairline)", background: "var(--bg-surface)", boxShadow: "var(--shadow-soft)" }}>
        <h2 className="text-xs font-semibold uppercase tracking-wide opacity-75">
          Usage &amp; Estimated Cost (Free Tier $0 Actual)
        </h2>
        <table className="mt-3 w-full text-left text-xs">
          <thead>
            <tr className="border-b opacity-75">
              <th className="py-1.5">Metric</th>
              <th className="py-1.5">Today ({today.day})</th>
              <th className="py-1.5">Last 7 Days</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            <tr>
              <td className="py-1.5">Chat turns</td>
              <td>{today.counts.chat_turn}</td>
              <td>{week.totals.chat_turn}</td>
            </tr>
            <tr>
              <td className="py-1.5">Conversation reads</td>
              <td>{today.counts.read}</td>
              <td>{week.totals.read}</td>
            </tr>
            <tr>
              <td className="py-1.5">Voice minutes</td>
              <td>{today.counts.voice_minute}</td>
              <td>{week.totals.voice_minute}</td>
            </tr>
            <tr>
              <td className="py-1.5">Groq → Gemini fallback rate</td>
              <td>{(todayCost.fallbackRate * 100).toFixed(1)}%</td>
              <td>{(weekCost.fallbackRate * 100).toFixed(1)}%</td>
            </tr>
            <tr>
              <td className="py-1.5">Paid-equivalent estimate (USD)</td>
              <td>${todayCost.paidEquivalentUsd.toFixed(4)}</td>
              <td>${weekCost.paidEquivalentUsd.toFixed(4)}</td>
            </tr>
          </tbody>
        </table>
      </section>

      {/* Abuse & Guardrail Counters */}
      <section className="p-5" style={{ borderRadius: 26, border: "1px solid var(--border-hairline)", background: "var(--bg-surface)", boxShadow: "var(--shadow-soft)" }}>
        <h2 className="text-xs font-semibold uppercase tracking-wide opacity-75">
          Abuse, Privacy &amp; Guardrail Counters (Today / 7d)
        </h2>
        <div className="mt-2 grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
          <div>429 Rate limited: <strong>{today.counts.rate_limited} / {week.totals.rate_limited}</strong></div>
          <div>422 PII rejected: <strong>{today.counts.pii_rejected} / {week.totals.pii_rejected}</strong></div>
          <div>403 Consent req: <strong>{today.counts.consent_required} / {week.totals.consent_required}</strong></div>
          <div>Guardrail repair: <strong>{today.counts.guardrail_repair} / {week.totals.guardrail_repair}</strong></div>
          <div>Kill switch hits: <strong>{today.counts.kill_switch_hit} / {week.totals.kill_switch_hit}</strong></div>
          <div>503 Guard fail-closed: <strong>{today.counts.guard_503} / {week.totals.guard_503}</strong></div>
        </div>
      </section>

      <section
        className="p-5"
        style={{
          borderRadius: 26,
          border: "1px solid var(--border-hairline)",
          background: "var(--bg-surface)",
          boxShadow: "var(--shadow-soft)",
        }}
      >
        <h2 className="text-xs font-semibold uppercase tracking-wide opacity-75">
          Kill Switches
        </h2>
        <p className="mt-1 text-xs opacity-75">
          Pausing stops new AI spend for that feature. Saved cases stay untouched.
        </p>
        <div className="mt-3">
          <KillSwitchControls />
        </div>
      </section>

      {/* Feature Flags (Read-Only) */}
      <section className="p-5 text-xs" style={{ borderRadius: 26, border: "1px solid var(--border-hairline)", background: "var(--bg-surface)", boxShadow: "var(--shadow-soft)" }}>
        <h2 className="font-semibold uppercase tracking-wide opacity-75">
          Runtime Feature Flags (Read-Only)
        </h2>
        <ul className="mt-2 space-y-1">
          <li>SYNC_ENABLED: <strong>{String(process.env.SYNC_ENABLED === "true")}</strong></li>
          <li>CONSENT_GATE_ENABLED: <strong>{String(privacyFlags.consentGateEnabled)}</strong></li>
          <li>REDACTION_GATE_ENABLED: <strong>{String(privacyFlags.redactionGateEnabled)}</strong></li>
          <li>EVAL_GUARDRAILS_ENABLED: <strong>{String(guardrailsOn)}</strong></li>
          <li>SENTRY_CONFIGURED: <strong>{String(Boolean(process.env.SENTRY_DSN))}</strong></li>
        </ul>
      </section>
    </main>
  );
}
