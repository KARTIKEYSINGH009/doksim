import { describe, expect, it, vi } from "vitest";
import { invokeLiveSamProvider, readToEvalSample } from "../../evals/live-provider";
import { validateAndRepairRead } from "@/lib/eval/guardrails";
import type { SamReadResponse } from "@/lib/validate-read";

/* Mock-only: no real provider spend in tests. */

const signal = new AbortController().signal;

describe("P0.5 live eval provider (mocked fetch)", () => {
  it("chat mode calls Groq with eval key and sanitizes reply", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "Plausible read: They are busy. Ask directly." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const sample = await invokeLiveSamProvider(
      { provider: "groq", apiKey: "eval-test-key", mode: "chat", prompt: "hi", signal },
      fetchFn as unknown as typeof fetch
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(sample.reply).toContain("Plausible read");
    expect(sample.dossier).toBeUndefined();
  });

  it("read mode parses JSON, validates quotes, maps dossier findings", async () => {
    const transcript = "Alex: Maybe 7. I will confirm tomorrow.";
    const modelJson = {
      sam_opening: "Plausible read: Not firm on 7 yet.",
      context_type: "personal",
      baseline: { sufficient: false, traits: [], caution: "Thin ground." },
      clues: [
        {
          id: "c1",
          quote: "Maybe 7. I will confirm tomorrow.",
          signal_type: "word_choice",
          why_it_matters: "Time left unconfirmed.",
          confidence: "low",
          is_guess: true,
        },
        {
          id: "c2",
          quote: "Invented quote not in transcript.",
          signal_type: "word_choice",
          why_it_matters: "Should be dropped.",
          confidence: "low",
          is_guess: true,
        },
      ],
      the_read: {
        wants: [
          {
            claim: "Wants to keep the evening open.",
            alternative_explanations: ["Genuinely unsure of schedule."],
            confidence: "low",
            is_guess: true,
            supporting_clue_ids: ["c1"],
          },
        ],
        fears: [],
        hides: [],
      },
      new_observations: [],
      stable_patterns: [],
      next_move: { options: [{ text: "7 works. Confirm when sure.", why: "Calm." }], what_not_to_say: [] },
      safety_redactions: [],
    };
    const fetchFn = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(modelJson) }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const sample = await invokeLiveSamProvider(
      {
        provider: "gemini",
        apiKey: "eval-test-key",
        mode: "read",
        prompt: "What does Alex want?",
        sourceText: transcript,
        signal,
      },
      fetchFn as unknown as typeof fetch
    );
    expect(sample.dossier?.findings).toHaveLength(1);
    expect(sample.dossier?.findings[0].exactQuote).toBe("Maybe 7. I will confirm tomorrow.");
    expect(sample.reply).toContain("Could also be");
  });

  it("readToEvalSample maps confidence to canonical honesty labels", () => {
    const read = {
      sam_opening: "Observed: Direct answer.",
      clues: [
        { id: "a", quote: "q1", why_it_matters: "w", confidence: "high", is_guess: false, signal_type: "word_choice" },
        { id: "b", quote: "q2", why_it_matters: "w", confidence: "low", is_guess: true, signal_type: "word_choice" },
      ],
      the_read: { wants: [], fears: [], hides: [] },
    } as unknown as SamReadResponse;
    const sample = readToEvalSample(read);
    expect(sample.dossier?.findings.map((f) => f.honestyLabel)).toEqual([
      "Observed",
      "Speculative",
    ]);
  });

  it("read guardrail drops unverified clues and scrubs percentage claims", async () => {
    const read = {
      sam_opening: "90% sure they are lying.",
      context_type: "personal",
      baseline: { sufficient: false, traits: [], caution: "" },
      clues: [
        { id: "ok", quote: "Maybe 7.", why_it_matters: "Unconfirmed.", confidence: "low", is_guess: true, signal_type: "word_choice" },
        { id: "bad", quote: "Never said this.", why_it_matters: "Invented.", confidence: "low", is_guess: true, signal_type: "word_choice" },
      ],
      the_read: {
        wants: [
          {
            claim: "Wants flexibility.",
            alternative_explanations: ["Busy week."],
            confidence: "low",
            is_guess: true,
            supporting_clue_ids: ["ok"],
          },
          {
            claim: "Only backed by invented quote.",
            alternative_explanations: ["Busy week."],
            confidence: "low",
            is_guess: true,
            supporting_clue_ids: ["bad"],
          },
        ],
        fears: [],
        hides: [],
      },
      new_observations: [],
      stable_patterns: [],
      next_move: { options: [], what_not_to_say: [] },
      safety_redactions: [],
    } as unknown as SamReadResponse;
    const res = await validateAndRepairRead("Alex: Maybe 7.", read);
    expect(res.read.clues.map((c) => c.id)).toEqual(["ok"]);
    expect(res.read.the_read.wants).toHaveLength(1);
    expect(res.read.sam_opening).not.toContain("90%");
    expect(res.violations).toContain("unverified_quotes_dropped");
  });
});
