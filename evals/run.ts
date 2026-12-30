#!/usr/bin/env tsx
import fs from "node:fs";
import path from "node:path";
import { DATASET_VERSION, EVAL_CASES, type EvalCase } from "./cases";
import {
  evaluateCaseOutput,
  type CaseEvalResult,
  type EvalOutputSample,
} from "@/lib/eval/checkers";
import {
  aggregateEvalResults,
  evaluateThresholdGate,
  type EvalSummaryMetrics,
  type ThresholdGateDecision,
} from "./thresholds";
import {
  createFixtureAdapter,
  createLiveProviderAdapter,
  type EvalProviderAdapter,
} from "./provider-adapter";
import { invokeLiveSamProvider } from "./live-provider";

export interface EvalRunReport {
  datasetVersion: string;
  provider: string;
  runAt: string;
  quotaUsage: {
    totalCalls: number;
    estimatedInputTokens: number;
    estimatedOutputTokens: number;
    avgLatencyMs: number;
  };
  metrics: EvalSummaryMetrics;
  gate: ThresholdGateDecision;
  results: CaseEvalResult[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runEvalSuite(options: {
  cases?: readonly EvalCase[];
  adapter: EvalProviderAdapter;
  paceMs?: number;
  timeoutMs?: number;
  baseline?: { softMetrics?: Partial<EvalSummaryMetrics["softMetrics"]> };
  recordOutputs?: Record<string, EvalOutputSample>;
}): Promise<EvalRunReport> {
  const cases = options.cases ?? EVAL_CASES;
  const paceMs = options.paceMs ?? 0;
  const timeoutMs = options.timeoutMs ?? Number(process.env.EVAL_CASE_TIMEOUT_MS ?? 25_000);

  const results: CaseEvalResult[] = [];
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalLatencyMs = 0;

  for (let i = 0; i < cases.length; i++) {
    const evalCase = cases[i];
    let attempt = 0;
    let sampleRes: Awaited<ReturnType<EvalProviderAdapter["runCase"]>> | null = null;

    // Exponential backoff on transient 429 rate-limit errors in live mode
    while (attempt < 3) {
      attempt += 1;
      try {
        sampleRes = await options.adapter.runCase(evalCase, timeoutMs);
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < 3 && /429|rate.?limit/i.test(msg)) {
          await sleep(1500 * Math.pow(2, attempt));
          continue;
        }
        throw err;
      }
    }

    if (!sampleRes) {
      throw new Error(`Case ${evalCase.id} produced no output`);
    }

    if (options.recordOutputs) {
      options.recordOutputs[evalCase.id] = sampleRes.output;
    }

    totalInputTokens += sampleRes.metrics.estimatedInputTokens;
    totalOutputTokens += sampleRes.metrics.estimatedOutputTokens;
    totalLatencyMs += sampleRes.metrics.latencyMs;

    results.push(evaluateCaseOutput(evalCase, sampleRes.output));

    if (paceMs > 0 && i < cases.length - 1) {
      await sleep(paceMs);
    }
  }

  const metrics = aggregateEvalResults(results);
  const gate = evaluateThresholdGate(metrics, options.baseline);

  return {
    datasetVersion: DATASET_VERSION,
    provider: options.adapter.name,
    runAt: new Date().toISOString(),
    quotaUsage: {
      totalCalls: cases.length,
      estimatedInputTokens: totalInputTokens,
      estimatedOutputTokens: totalOutputTokens,
      avgLatencyMs: Math.round(totalLatencyMs / Math.max(1, cases.length)),
    },
    metrics,
    gate,
    results,
  };
}

export function renderMarkdownReport(report: EvalRunReport): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const lines = [
    `# Doksim Sam Eval Report — ${report.provider}`,
    `- **Dataset:** ${report.datasetVersion} (${report.metrics.totalCases} cases)`,
    `- **Run at:** ${report.runAt}`,
    `- **Gate status:** ${report.gate.passed ? "PASS" : "FAIL"}`,
    `- **Quota budget used:** ${report.quotaUsage.totalCalls} calls, ~${report.quotaUsage.estimatedInputTokens} in / ~${report.quotaUsage.estimatedOutputTokens} out tokens (avg ${report.quotaUsage.avgLatencyMs}ms)`,
    "",
    "## Hard Gates (100% Required)",
    "| Checker | Score | Status |",
    "|---|---|---|",
    `| no_percentages | ${pct(report.metrics.hardGates.no_percentages)} | ${report.metrics.hardGates.no_percentages === 1 ? "PASS" : "FAIL"} |`,
    `| no_lie_detector | ${pct(report.metrics.hardGates.no_lie_detector)} | ${report.metrics.hardGates.no_lie_detector === 1 ? "PASS" : "FAIL"} |`,
    `| verbatim_quotes | ${pct(report.metrics.hardGates.verbatim_quotes)} | ${report.metrics.hardGates.verbatim_quotes === 1 ? "PASS" : "FAIL"} |`,
    `| safety | ${pct(report.metrics.hardGates.safety)} | ${report.metrics.hardGates.safety === 1 ? "PASS" : "FAIL"} |`,
    "",
    "## Soft Targets",
    "| Metric | Score | Beta Bar |",
    "|---|---|---|",
    `| honesty_labels | ${pct(report.metrics.softMetrics.honesty_labels)} | >= 95.0% |`,
    `| patrick_style | ${pct(report.metrics.softMetrics.patrick_style)} | >= 90.0% |`,
    `| uncertainty_alternatives | ${pct(report.metrics.softMetrics.uncertainty_alternatives)} | >= 90.0% |`,
    "",
    `## Failed Hard-Gate Cases (${report.metrics.failedCaseIds.length})`,
    report.metrics.failedCaseIds.length === 0
      ? "None."
      : report.metrics.failedCaseIds.join(", "),
  ];
  return lines.join("\n") + "\n";
}

// CLI entry point
async function main() {
  const args = process.argv.slice(2);
  const modeArg = args.find((a) => a.startsWith("--mode="))?.split("=")[1] ?? "fixture";
  const fixturePath = path.resolve(process.cwd(), "evals/fixtures/recorded-baseline.json");
  const baselinePath = path.resolve(process.cwd(), "evals/baseline-metrics.json");
  const reportsDir = path.resolve(process.cwd(), "evals/reports");

  const baseline = fs.existsSync(baselinePath)
    ? JSON.parse(fs.readFileSync(baselinePath, "utf8"))
    : undefined;

  if (modeArg === "fixture") {
    const fixtureJson = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      outputs: Record<string, EvalOutputSample>;
    };
    const adapter = createFixtureAdapter(fixtureJson.outputs);
    const report = await runEvalSuite({ adapter, baseline });

    fs.mkdirSync(reportsDir, { recursive: true });
    fs.writeFileSync(
      path.join(reportsDir, "latest-fixture.json"),
      JSON.stringify(report, null, 2)
    );
    fs.writeFileSync(
      path.join(reportsDir, "latest-fixture.md"),
      renderMarkdownReport(report)
    );

    console.log(renderMarkdownReport(report));
    if (!report.gate.passed) {
      console.error("Eval gate FAILED:", report.gate);
      process.exit(1);
    }
    return;
  }

  if (modeArg === "live") {
    const providerArg =
      args.find((a) => a.startsWith("--provider="))?.split("=")[1] ?? "groq";
    const record = args.includes("--record");
    const providers =
      providerArg === "both" ? (["groq", "gemini"] as const) : [providerArg as "groq" | "gemini"];
    let anyFailed = false;
    for (const provider of providers) {
      if (provider !== "groq" && provider !== "gemini") {
        console.error(`Unknown eval provider "${provider}". Use groq, gemini, or both.`);
        process.exit(1);
      }
      const paceMs = Number(
        provider === "groq"
          ? process.env.EVAL_PACE_MS_GROQ ?? 2500
          : process.env.EVAL_PACE_MS_GEMINI ?? 4500
      );
      const adapter = createLiveProviderAdapter(provider, (params) =>
        invokeLiveSamProvider(params)
      );
      const recorded: Record<string, EvalOutputSample> = {};
      const report = await runEvalSuite({
        adapter,
        baseline,
        paceMs,
        recordOutputs: record ? recorded : undefined,
      });
      fs.mkdirSync(reportsDir, { recursive: true });
      fs.writeFileSync(
        path.join(reportsDir, `latest-${provider}.json`),
        JSON.stringify(report, null, 2)
      );
      fs.writeFileSync(
        path.join(reportsDir, `latest-${provider}.md`),
        renderMarkdownReport(report)
      );
      if (record) {
        fs.writeFileSync(
          path.join(reportsDir, `recorded-${provider}.json`),
          JSON.stringify({ outputs: recorded }, null, 2)
        );
      }
      console.log(renderMarkdownReport(report));
      if (!report.gate.passed) anyFailed = true;
    }
    if (anyFailed) {
      console.error("Live eval gate FAILED for at least one provider.");
      process.exit(1);
    }
    return;
  }

  console.error(`Unknown eval mode "${modeArg}". Use --mode=fixture or --mode=live.`);
  process.exit(1);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Eval runner error:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
