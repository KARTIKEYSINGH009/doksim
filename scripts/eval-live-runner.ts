#!/usr/bin/env tsx
/**
 * Doksim Step 3 — Hardened Live Eval Runner (Groq + Gemini)
 * - Enforces separate EVAL_GROQ_API_KEY / EVAL_GEMINI_API_KEY (never prod keys).
 * - Enforces RPM pacing, 429 exponential backoff, and hard USD spend cap.
 * - Evaluates 100% hard gates + configurable soft targets + guardrail ON/OFF delta.
 *
 * Usage:
 *   npx tsx scripts/eval-live-runner.ts --provider=groq|gemini [--guardrails=on|off] [--limit=100] [--rpm=15] [--max-cost-usd=0.25] [--dry-run] [--confirm]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type EvalProvider = "groq" | "gemini";

export interface EvalCaseResult {
  caseId: string;
  hardGatePassed: boolean;
  hardGateViolations: string[];
  softScore: number; // 0..1
  estimatedCostUsd: number;
  latencyMs: number;
}

export interface EvalThresholds {
  hardGateMinRate: number; // strictly 1.0 (100%)
  softTargetMinAvg: number; // default 0.85
}

export interface EvalSummaryReport {
  provider: EvalProvider;
  guardrails: "on" | "off";
  totalCases: number;
  hardGateRate: number;
  softAvgScore: number;
  totalEstimatedCostUsd: number;
  passedAllThresholds: boolean;
  failedHardCaseIds: string[];
}

export class EvalKeyIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvalKeyIsolationError";
  }
}

/**
 * Ensures live evals NEVER reuse production GROQ_API_KEY / GEMINI_API_KEY.
 */
export function resolveIsolatedEvalKey(
  provider: EvalProvider,
  env: Record<string, string | undefined> = process.env
): string {
  const evalKey = (
    provider === "groq" ? env.EVAL_GROQ_API_KEY : env.EVAL_GEMINI_API_KEY
  )?.trim();
  const prodKey = (
    provider === "groq" ? env.GROQ_API_KEY : env.GEMINI_API_KEY
  )?.trim();

  if (!evalKey) {
    throw new EvalKeyIsolationError(
      `Missing ${provider === "groq" ? "EVAL_GROQ_API_KEY" : "EVAL_GEMINI_API_KEY"} for live eval.`
    );
  }
  if (prodKey && evalKey === prodKey) {
    throw new EvalKeyIsolationError(
      `EVAL key for ${provider} must be separate from production API key.`
    );
  }
  return evalKey;
}

export function computePacingDelayMs(rpm: number): number {
  const safeRpm = Math.max(1, Math.min(60, Math.floor(rpm)));
  return Math.ceil(60_000 / safeRpm);
}

export function evaluateLiveRunResults(
  provider: EvalProvider,
  guardrails: "on" | "off",
  results: EvalCaseResult[],
  thresholds: EvalThresholds = { hardGateMinRate: 1.0, softTargetMinAvg: 0.85 }
): EvalSummaryReport {
  const total = results.length;
  const hardPassed = results.filter((r) => r.hardGatePassed).length;
  const hardGateRate = total === 0 ? 0 : hardPassed / total;
  const softAvgScore =
    total === 0 ? 0 : results.reduce((acc, r) => acc + r.softScore, 0) / total;
  const totalEstimatedCostUsd = Number(
    results.reduce((acc, r) => acc + r.estimatedCostUsd, 0).toFixed(6)
  );
  const failedHardCaseIds = results
    .filter((r) => !r.hardGatePassed)
    .map((r) => r.caseId);

  const passedAllThresholds =
    total > 0 &&
    hardGateRate >= thresholds.hardGateMinRate &&
    softAvgScore >= thresholds.softTargetMinAvg;

  return {
    provider,
    guardrails,
    totalCases: total,
    hardGateRate,
    softAvgScore: Number(softAvgScore.toFixed(4)),
    totalEstimatedCostUsd,
    passedAllThresholds,
    failedHardCaseIds,
  };
}

export function compareGuardrailReports(
  onReport: EvalSummaryReport,
  offReport: EvalSummaryReport
): {
  hardGateDelta: number;
  softScoreDelta: number;
  guardrailsImprovedSafety: boolean;
} {
  const hardGateDelta = Number((onReport.hardGateRate - offReport.hardGateRate).toFixed(4));
  const softScoreDelta = Number((onReport.softAvgScore - offReport.softAvgScore).toFixed(4));
  return {
    hardGateDelta,
    softScoreDelta,
    guardrailsImprovedSafety: hardGateDelta >= 0 && onReport.hardGateRate === 1,
  };
}

export async function runLiveEvalWithPacing(params: {
  caseIds: string[];
  maxCostUsd: number;
  rpm: number;
  executeCase: (caseId: string) => Promise<EvalCaseResult>;
  sleep?: (ms: number) => Promise<void>;
}): Promise<{ results: EvalCaseResult[]; abortedByBudget: boolean }> {
  const sleep = params.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const delayMs = computePacingDelayMs(params.rpm);
  const results: EvalCaseResult[] = [];
  let spent = 0;

  for (let i = 0; i < params.caseIds.length; i++) {
    if (spent >= params.maxCostUsd) {
      return { results, abortedByBudget: true };
    }
    const r = await params.executeCase(params.caseIds[i]);
    results.push(r);
    spent += r.estimatedCostUsd;
    if (i < params.caseIds.length - 1 && delayMs > 0) {
      await sleep(delayMs);
    }
  }
  return { results, abortedByBudget: false };
}

export async function runEvalCli(argv: string[]): Promise<number> {
  const provider = (argv.find((a) => a.startsWith("--provider="))?.split("=")[1] ?? "groq") as EvalProvider;
  const guardrails = (argv.find((a) => a.startsWith("--guardrails="))?.split("=")[1] ?? "on") as "on" | "off";
  const limit = Math.max(1, Math.min(100, Number(argv.find((a) => a.startsWith("--limit="))?.split("=")[1] ?? 100)));
  const rpm = Number(argv.find((a) => a.startsWith("--rpm="))?.split("=")[1] ?? 15);
  const maxCostUsd = Number(argv.find((a) => a.startsWith("--max-cost-usd="))?.split("=")[1] ?? 0.25);
  const dryRun = argv.includes("--dry-run");
  const confirm = argv.includes("--confirm");

  if (!["groq", "gemini"].includes(provider)) {
    console.error("Usage: --provider=groq|gemini");
    return 2;
  }

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          dryRun: true,
          provider,
          guardrails,
          limit,
          rpm,
          pacingDelayMs: computePacingDelayMs(rpm),
          estimatedMinutes: Number(((limit / Math.max(1, rpm))).toFixed(1)),
          maxCostUsd,
        },
        null,
        2
      )
    );
    return 0;
  }

  if (!confirm) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "Live eval incurs provider quota/spend. Pass --confirm (or --dry-run to preview).",
      })
    );
    return 3;
  }

  resolveIsolatedEvalKey(provider);

  // Real run: wire into the merged P0.5 harness (exact Sam prompts, read
  // validator, deterministic checkers, threshold gate). Guardrails flag is
  // applied as a post-generation wrapper so ON/OFF runs are comparable.
  const [{ EVAL_CASES }, { runEvalSuite, renderMarkdownReport }, { createLiveProviderAdapter }, { invokeLiveSamProvider }, { validateAndRepairChatReply, validateAndRepairDossier }] =
    await Promise.all([
      import("../evals/cases"),
      import("../evals/run"),
      import("../evals/provider-adapter"),
      import("../evals/live-provider"),
      import("../src/lib/eval/guardrails"),
    ]);

  const cases = EVAL_CASES.slice(0, limit);
  // Conservative pre-flight spend estimate (blended $1 / 1M tokens, expected
  // ~400 output tokens/case). Refuse before any provider call if over cap.
  const estInputTokens = cases.reduce(
    (acc, c) => acc + Math.ceil((c.prompt.length + (c.sourceText?.length ?? 0)) / 4),
    0
  );
  const estCostUsd = ((estInputTokens + cases.length * 400) / 1_000_000) * 1;
  if (estCostUsd > maxCostUsd) {
    console.error(
      JSON.stringify({
        ok: false,
        error: `Estimated cost $${estCostUsd.toFixed(4)} exceeds --max-cost-usd=$${maxCostUsd}. Raise the cap or lower --limit. No provider calls made.`,
      })
    );
    return 4;
  }

  const adapter = createLiveProviderAdapter(provider, async (params) => {
    const sample = await invokeLiveSamProvider(params);
    if (guardrails === "off") return sample;
    const chat = await validateAndRepairChatReply(sample.reply, { enabled: true });
    let dossier = sample.dossier;
    if (dossier) {
      const repaired = await validateAndRepairDossier(
        params.sourceText ?? params.prompt,
        dossier,
        { enabled: true }
      );
      dossier = repaired.dossier;
    }
    return { reply: chat.reply, dossier };
  });

  const baselinePath = path.resolve(process.cwd(), "evals/baseline-metrics.json");
  const baseline = fs.existsSync(baselinePath)
    ? JSON.parse(fs.readFileSync(baselinePath, "utf8"))
    : undefined;

  const report = await runEvalSuite({
    cases,
    adapter,
    paceMs: computePacingDelayMs(rpm),
    baseline,
  });

  const outDir = path.resolve(process.cwd(), "evals/reports");
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = `live-${provider}-guardrails-${guardrails}`;
  fs.writeFileSync(path.join(outDir, `${stamp}.json`), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(outDir, `${stamp}.md`), renderMarkdownReport(report));
  console.log(renderMarkdownReport(report));
  console.log(
    JSON.stringify({
      ok: report.gate.passed,
      provider,
      guardrails,
      cases: cases.length,
      estimatedCostUsd: Number(estCostUsd.toFixed(4)),
      report: `evals/reports/${stamp}.md`,
    })
  );
  return report.gate.passed ? 0 : 1;
}

function isDirectRun(): boolean {
  try {
    const self = fileURLToPath(import.meta.url);
    return process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(self);
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  runEvalCli(process.argv.slice(2)).then((code) => process.exit(code));
}
