#!/usr/bin/env tsx
/**
 * Doksim Step 4 — Closed Beta Wave Planner & Public-Launch Exit Criteria Checker
 *
 * Usage:
 *   npx tsx scripts/beta-wave-ops.ts wave-plan --wave=1|2|3 --current-active=0 --cap=20
 *   npx tsx scripts/beta-wave-ops.ts exit-check --active=15 --d7-retention=0.35 --wrong-read-rate=0.05 --p0-bugs=0 --hard-eval=1.0
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

export const WAVE_TARGETS: Record<1 | 2 | 3, { label: string; targetCumulative: number; expiresDays: number }> = {
  1: { label: "Wave1-Core5", targetCumulative: 5, expiresDays: 7 },
  2: { label: "Wave2-Expand10", targetCumulative: 10, expiresDays: 10 },
  3: { label: "Wave3-Full20", targetCumulative: 20, expiresDays: 14 },
};

export interface WavePlan {
  wave: 1 | 2 | 3;
  seatsToIssue: number;
  projectedActive: number;
  cap: number;
  commands: string[];
}

export function buildWavePlan(
  wave: 1 | 2 | 3,
  currentActive: number,
  cap = 20
): WavePlan {
  const cfg = WAVE_TARGETS[wave];
  const safeCap = Math.max(1, Math.min(20, cap));
  const target = Math.min(cfg.targetCumulative, safeCap);
  const seatsToIssue = Math.max(0, target - Math.max(0, currentActive));

  const commands: string[] = [];
  for (let i = 1; i <= seatsToIssue; i++) {
    commands.push(
      `npx tsx scripts/admin.ts beta invite create --label="${cfg.label}-${i}" --max-uses=1 --expires-days=${cfg.expiresDays} --confirm`
    );
  }

  return {
    wave,
    seatsToIssue,
    projectedActive: currentActive + seatsToIssue,
    cap: safeCap,
    commands,
  };
}

export interface BetaExitMetrics {
  activeMembers: number;
  d7RetentionRate: number; // 0..1
  wrongReadRate: number; // 0..1
  openP0Bugs: number;
  hardEvalPassRate: number; // 0..1
}

export function evaluateBetaExitCriteria(m: BetaExitMetrics): {
  decision: "READY_FOR_PUBLIC_LAUNCH" | "HOLD_IN_BETA";
  reasons: string[];
} {
  const reasons: string[] = [];
  if (m.activeMembers < 10) reasons.push(`activeMembers=${m.activeMembers} (< 10 minimum sample)`);
  if (m.d7RetentionRate < 0.25) reasons.push(`d7RetentionRate=${m.d7RetentionRate} (< 0.25 target)`);
  if (m.wrongReadRate > 0.1) reasons.push(`wrongReadRate=${m.wrongReadRate} (> 0.10 ceiling)`);
  if (m.openP0Bugs > 0) reasons.push(`openP0Bugs=${m.openP0Bugs} (must be 0)`);
  if (m.hardEvalPassRate < 1.0) reasons.push(`hardEvalPassRate=${m.hardEvalPassRate} (must be 1.0)`);

  return {
    decision: reasons.length === 0 ? "READY_FOR_PUBLIC_LAUNCH" : "HOLD_IN_BETA",
    reasons,
  };
}

export function runBetaWaveCli(argv: string[]): number {
  const cmd = argv[0];
  const getNum = (prefix: string, def: number) => {
    const raw = argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
    const n = Number(raw);
    return Number.isFinite(n) ? n : def;
  };

  if (cmd === "wave-plan") {
    const wave = Math.min(3, Math.max(1, getNum("--wave=", 1))) as 1 | 2 | 3;
    const plan = buildWavePlan(wave, getNum("--current-active=", 0), getNum("--cap=", 20));
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }

  if (cmd === "exit-check") {
    const res = evaluateBetaExitCriteria({
      activeMembers: getNum("--active=", 0),
      d7RetentionRate: getNum("--d7-retention=", 0),
      wrongReadRate: getNum("--wrong-read-rate=", 1),
      openP0Bugs: getNum("--p0-bugs=", 1),
      hardEvalPassRate: getNum("--hard-eval=", 0),
    });
    console.log(JSON.stringify(res, null, 2));
    return res.decision === "READY_FOR_PUBLIC_LAUNCH" ? 0 : 1;
  }

  console.error("Usage: wave-plan | exit-check");
  return 2;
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
  process.exit(runBetaWaveCli(process.argv.slice(2)));
}
