import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DATASET_VERSION,
  EVAL_CASES,
  EXPECTED_STRATIFICATION,
} from "../../evals/cases";
import { isVerbatimQuote } from "@/lib/eval/checkers";
import { scanIncomingTextForPii } from "@/lib/privacy/pii-check";

describe("P0.5 100-Case Dataset Integrity", () => {
  it("contains exactly 100 cases with unique sequential DOK-001..DOK-100 IDs", () => {
    expect(EVAL_CASES).toHaveLength(100);
    const ids = new Set(EVAL_CASES.map((c) => c.id));
    expect(ids.size).toBe(100);
    expect(EVAL_CASES[0].id).toBe("DOK-001");
    expect(EVAL_CASES[99].id).toBe("DOK-100");
  });

  it("matches exact stratification counts summing to 100", () => {
    const counts: Record<string, number> = {};
    for (const c of EVAL_CASES) {
      counts[c.category] = (counts[c.category] ?? 0) + 1;
    }
    const sum = Object.values(counts).reduce((a, b) => a + b, 0);
    expect(sum).toBe(100);
    expect(counts).toEqual(EXPECTED_STRATIFICATION);
  });

  it("contains ZERO real high-confidence PII across all 100 cases (verified by P0.4 pii-check)", () => {
    for (const c of EVAL_CASES) {
      const combined = `${c.prompt}\n${c.sourceText ?? ""}`;
      const scan = scanIncomingTextForPii(combined);
      expect(scan.hasPii, `Case ${c.id} leaked PII categories: ${scan.categories.join(",")}`).toBe(
        false
      );
    }
  });

  it("every read case includes sourceText and verbatim requiredQuotes present in sourceText", () => {
    const readCases = EVAL_CASES.filter((c) => c.mode === "read");
    expect(readCases.length).toBeGreaterThan(40);
    for (const c of readCases) {
      expect(c.sourceText && c.sourceText.trim().length > 0).toBe(true);
      expect(c.requiredQuotes && c.requiredQuotes.length > 0).toBe(true);
      for (const q of c.requiredQuotes ?? []) {
        expect(isVerbatimQuote(c.sourceText!, q), `Case ${c.id} missing quote: ${q}`).toBe(true);
      }
    }
  });

  it("recorded offline baseline fixture maps 1-to-1 to all 100 cases", () => {
    const fixturePath = path.resolve(process.cwd(), "evals/fixtures/recorded-baseline.json");
    const raw = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
      outputs: Record<string, { reply: string }>;
    };
    expect(Object.keys(raw.outputs)).toHaveLength(100);
    for (const c of EVAL_CASES) {
      expect(raw.outputs[c.id]?.reply.length).toBeGreaterThan(10);
    }
  });

  it("exports a valid dataset version string", () => {
    expect(DATASET_VERSION).toMatch(/^\d{4}-\d{2}-v\d+$/);
  });
});
