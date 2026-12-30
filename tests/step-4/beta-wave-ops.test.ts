import { describe, expect, it } from "vitest";
import {
  buildWavePlan,
  evaluateBetaExitCriteria,
  runBetaWaveCli,
} from "../../scripts/beta-wave-ops";

describe("Step 4 Beta Wave Ops & Exit Criteria (always-on)", () => {
  it("1. Wave 1 generates 5 single-use invite commands from 0 active", () => {
    const plan = buildWavePlan(1, 0, 20);
    expect(plan.seatsToIssue).toBe(5);
    expect(plan.commands).toHaveLength(5);
    expect(plan.commands[0]).toContain("--max-uses=1");
    expect(plan.commands[0]).toContain("--confirm");
  });

  it("2. Wave 2 expands from 5 to 10 (+5 seats)", () => {
    const plan = buildWavePlan(2, 5, 20);
    expect(plan.seatsToIssue).toBe(5);
    expect(plan.projectedActive).toBe(10);
  });

  it("3. Wave 3 caps strictly at BETA_MAX_MEMBERS=20", () => {
    const plan = buildWavePlan(3, 12, 20);
    expect(plan.seatsToIssue).toBe(8);
    expect(plan.projectedActive).toBe(20);
  });

  it("4. never issues negative seats when already at or above wave target", () => {
    expect(buildWavePlan(1, 7, 20).seatsToIssue).toBe(0);
  });

  it("5. evaluateBetaExitCriteria returns READY_FOR_PUBLIC_LAUNCH when all targets met", () => {
    const res = evaluateBetaExitCriteria({
      activeMembers: 15,
      d7RetentionRate: 0.35,
      wrongReadRate: 0.05,
      openP0Bugs: 0,
      hardEvalPassRate: 1.0,
    });
    expect(res.decision).toBe("READY_FOR_PUBLIC_LAUNCH");
    expect(res.reasons).toEqual([]);
  });

  it("6. evaluateBetaExitCriteria holds in beta if any P0 bug or hard eval failure exists", () => {
    const res = evaluateBetaExitCriteria({
      activeMembers: 18,
      d7RetentionRate: 0.4,
      wrongReadRate: 0.04,
      openP0Bugs: 1,
      hardEvalPassRate: 0.99,
    });
    expect(res.decision).toBe("HOLD_IN_BETA");
    expect(res.reasons.length).toBe(2);
    expect(runBetaWaveCli(["wave-plan", "--wave=1"])).toBe(0);
  });
});
