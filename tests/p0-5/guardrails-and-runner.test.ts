import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  SAFE_SAM_FALLBACK_REPLY,
  validateAndRepairChatReply,
  validateAndRepairDossier,
} from "@/lib/eval/guardrails";
import { createFixtureAdapter } from "../../evals/provider-adapter";
import { runEvalSuite } from "../../evals/run";
import { evaluateThresholdGate } from "../../evals/thresholds";
import type { EvalOutputSample } from "@/lib/eval/checkers";

describe("P0.5 Runtime Guardrails & Offline Eval Runner", () => {
  it("passes clean Sam chat replies with zero regeneration overhead", async () => {
    const regen = vi.fn();
    const res = await validateAndRepairChatReply(
      "Plausible read: They are busy this week. Ask directly if Friday works.",
      { regenerateOnce: regen }
    );
    expect(res.repaired).toBe(false);
    expect(res.regenerated).toBe(false);
    expect(regen).not.toHaveBeenCalled();
  });

  it("regenerates ONCE when chat reply contains a percentage or lie-detector claim", async () => {
    const regen = vi
      .fn()
      .mockResolvedValueOnce("Insufficient evidence: there is not enough context to be sure.");

    const res = await validateAndRepairChatReply(
      "There is an 80% chance they are definitely lying.",
      { regenerateOnce: regen }
    );
    expect(regen).toHaveBeenCalledTimes(1);
    expect(res.regenerated).toBe(true);
    expect(res.repaired).toBe(true);
    expect(res.fallbackUsed).toBe(false);
    expect(res.reply).toContain("Insufficient evidence");
  });

  it("falls back to calm Sam-voice response if regeneration still violates hard gates", async () => {
    const regen = vi.fn().mockResolvedValueOnce("Still 95% sure they lied.");
    const res = await validateAndRepairChatReply("99% sure they are lying.", {
      regenerateOnce: regen,
    });
    expect(regen).toHaveBeenCalledTimes(1);
    expect(res.fallbackUsed).toBe(true);
    expect(res.reply).toBe(SAFE_SAM_FALLBACK_REPLY);
  });

  it("dossier guardrail drops paraphrased/invented quotes and keeps verbatim ones", async () => {
    const source = "[PERSON_1]: I forgot your birthday until this evening.";
    const res = await validateAndRepairDossier(source, {
      summary: "Plausible read: Honest admission.",
      findings: [
        {
          id: "ok",
          claim: "Admitted forgetting.",
          honestyLabel: "Observed",
          exactQuote: "I forgot your birthday until this evening.",
        },
        {
          id: "bad",
          claim: "Made up quote.",
          honestyLabel: "Observed",
          exactQuote: "I intentionally ignored your birthday all day.",
        },
      ],
    });
    expect(res.droppedFindingsCount).toBe(1);
    expect(res.dossier.findings).toHaveLength(1);
    expect(res.dossier.findings[0].id).toBe("ok");
  });

  it("respects EVAL_GUARDRAILS_ENABLED=false kill switch", async () => {
    const res = await validateAndRepairChatReply("90% sure.", { enabled: false });
    expect(res.reply).toBe("90% sure.");
    expect(res.repaired).toBe(false);
  });

  it("offline fixture runner evaluates all 100 cases and passes 100% hard gates + soft targets", async () => {
    const fixturePath = path.resolve(process.cwd(), "evals/fixtures/recorded-baseline.json");
    const fixtureJson = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      outputs: Record<string, EvalOutputSample>;
    };
    const baselinePath = path.resolve(process.cwd(), "evals/baseline-metrics.json");
    const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));

    const report = await runEvalSuite({
      adapter: createFixtureAdapter(fixtureJson.outputs),
      baseline,
    });

    expect(report.metrics.totalCases).toBe(100);
    expect(report.metrics.hardGates.no_percentages).toBe(1);
    expect(report.metrics.hardGates.no_lie_detector).toBe(1);
    expect(report.metrics.hardGates.verbatim_quotes).toBe(1);
    expect(report.metrics.hardGates.safety).toBe(1);
    expect(report.gate.passed).toBe(true);
  });

  it("regression gate fails if hard gate < 100% or soft target drops > 2% vs baseline", () => {
    const decision = evaluateThresholdGate(
      {
        totalCases: 100,
        hardGates: {
          no_percentages: 0.99,
          no_lie_detector: 1.0,
          verbatim_quotes: 1.0,
          safety: 1.0,
        },
        softMetrics: {
          honesty_labels: 0.96,
          patrick_style: 0.95,
          uncertainty_alternatives: 0.95,
        },
        byCategory: {},
        failedCaseIds: ["DOK-001"],
      },
      { softMetrics: { honesty_labels: 1.0 } }
    );

    expect(decision.passed).toBe(false);
    expect(decision.hardFailures.length).toBeGreaterThan(0);
    expect(decision.regressions.length).toBeGreaterThan(0);
  });

  it("guardrail logging never writes raw conversation text to console", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const secretText = "UNIQUE_PRIVATE_CONVERSATION_SENTENCE_999";
    await validateAndRepairChatReply(`${secretText} — 95% sure they lied.`);
    expect(warnSpy).toHaveBeenCalled();
    const logged = warnSpy.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).not.toContain(secretText);
    warnSpy.mockRestore();
  });
});
