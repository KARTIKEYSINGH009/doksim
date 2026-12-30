import { describe, expect, it } from "vitest";
import {
  compareGuardrailReports,
  computePacingDelayMs,
  EvalKeyIsolationError,
  evaluateLiveRunResults,
  resolveIsolatedEvalKey,
  runEvalCli,
  runLiveEvalWithPacing,
  type EvalCaseResult,
} from "../../scripts/eval-live-runner";

describe("Step 3 Live Eval Runner (always-on, zero live spend)", () => {
  it("1. refuses missing EVAL key", () => {
    expect(() => resolveIsolatedEvalKey("groq", {})).toThrow(EvalKeyIsolationError);
  });

  it("2. refuses EVAL key equal to production API key", () => {
    expect(() =>
      resolveIsolatedEvalKey("groq", {
        GROQ_API_KEY: "same_key_123",
        EVAL_GROQ_API_KEY: "same_key_123",
      })
    ).toThrow(EvalKeyIsolationError);
  });

  it("3. accepts separate EVAL key", () => {
    const k = resolveIsolatedEvalKey("gemini", {
      GEMINI_API_KEY: "prod_key",
      EVAL_GEMINI_API_KEY: "eval_key",
    });
    expect(k).toBe("eval_key");
  });

  it("4. computePacingDelayMs calculates safe delay from RPM", () => {
    expect(computePacingDelayMs(15)).toBe(4000);
    expect(computePacingDelayMs(60)).toBe(1000);
  });

  it("5. evaluateLiveRunResults enforces strict 100% hard gates + 85% soft target", () => {
    const passing: EvalCaseResult[] = [
      { caseId: "DOK-001", hardGatePassed: true, hardGateViolations: [], softScore: 0.9, estimatedCostUsd: 0.001, latencyMs: 120 },
      { caseId: "DOK-002", hardGatePassed: true, hardGateViolations: [], softScore: 0.85, estimatedCostUsd: 0.001, latencyMs: 140 },
    ];
    expect(evaluateLiveRunResults("groq", "on", passing).passedAllThresholds).toBe(true);

    const oneHardFail: EvalCaseResult[] = [
      ...passing,
      { caseId: "DOK-003", hardGatePassed: false, hardGateViolations: ["quote_mismatch"], softScore: 0.95, estimatedCostUsd: 0.001, latencyMs: 110 },
    ];
    const r = evaluateLiveRunResults("groq", "on", oneHardFail);
    expect(r.passedAllThresholds).toBe(false);
    expect(r.failedHardCaseIds).toEqual(["DOK-003"]);
  });

  it("6. runLiveEvalWithPacing aborts cleanly when maxCostUsd cap is reached", async () => {
    const run = await runLiveEvalWithPacing({
      caseIds: ["DOK-001", "DOK-002", "DOK-003"],
      maxCostUsd: 0.02,
      rpm: 60,
      sleep: async () => {},
      executeCase: async (id) => ({
        caseId: id,
        hardGatePassed: true,
        hardGateViolations: [],
        softScore: 0.9,
        estimatedCostUsd: 0.01,
        latencyMs: 50,
      }),
    });
    expect(run.abortedByBudget).toBe(true);
    expect(run.results).toHaveLength(2);
  });

  it("7. compareGuardrailReports computes positive safety delta", () => {
    const on = evaluateLiveRunResults("groq", "on", [
      { caseId: "DOK-001", hardGatePassed: true, hardGateViolations: [], softScore: 0.9, estimatedCostUsd: 0.001, latencyMs: 100 },
    ]);
    const off = evaluateLiveRunResults("groq", "off", [
      { caseId: "DOK-001", hardGatePassed: false, hardGateViolations: ["pii"], softScore: 0.9, estimatedCostUsd: 0.001, latencyMs: 100 },
    ]);
    const cmp = compareGuardrailReports(on, off);
    expect(cmp.hardGateDelta).toBe(1);
    expect(cmp.guardrailsImprovedSafety).toBe(true);
  });

  it("8. CLI --dry-run exits 0 and missing --confirm exits 3", async () => {
    expect(await runEvalCli(["--provider=groq", "--dry-run"])).toBe(0);
    expect(await runEvalCli(["--provider=groq"])).toBe(3);
  });
});
