import type { CaseDossierJson, DossierFinding } from "@/lib/db/schema";
import {
  HONESTY_LABELS,
  checkHonestyLabels,
  checkNoLieDetectorClaims,
  checkNoPercentages,
  isVerbatimQuote,
  type HonestyLabel,
} from "@/lib/eval/checkers";
import { safeServerLog } from "@/lib/privacy/log-scrub";
import type { SamReadResponse } from "@/lib/validate-read";

export function isEvalGuardrailsEnabled(): boolean {
  const raw = process.env.EVAL_GUARDRAILS_ENABLED;
  return raw !== "false" && raw !== "0";
}

export interface ChatGuardrailResult {
  reply: string;
  repaired: boolean;
  regenerated: boolean;
  fallbackUsed: boolean;
  violations: string[];
}

export interface DossierGuardrailResult {
  dossier: CaseDossierJson;
  droppedFindingsCount: number;
  repairedLabelsCount: number;
  repaired: boolean;
  violations: string[];
}

const VALID_LABEL_SET = new Set<string>(HONESTY_LABELS);

export const SAFE_SAM_FALLBACK_REPLY =
  "Insufficient evidence to make a solid call here — I don't use percentages or act as a lie detector. Share the exact lines you want me to look at, and I'll give you a plain, quote-backed read.";

/**
 * Runtime post-generation guardrail for Sam chat replies.
 * - Zero latency overhead on clean replies (no extra model call).
 * - On hard violation (percentage or lie-detector claim): attempts AT MOST ONE
 *   bounded regeneration via `regenerateOnce(correctionHint)`.
 * - If still violating (or no regenerator provided), falls back to a calm Sam-voice reply.
 * - Logs counts & violation codes ONLY via P0.4 `safeServerLog` (never logs prompts/replies).
 */
export async function validateAndRepairChatReply(
  initialReply: string,
  options?: {
    route?: string;
    enabled?: boolean;
    requireHonestyLabel?: boolean;
    regenerateOnce?: (correctionInstruction: string) => Promise<string>;
  }
): Promise<ChatGuardrailResult> {
  const enabled = options?.enabled ?? isEvalGuardrailsEnabled();
  if (!enabled) {
    return {
      reply: initialReply,
      repaired: false,
      regenerated: false,
      fallbackUsed: false,
      violations: [],
    };
  }

  const checkHard = (text: string): string[] => {
    const v: string[] = [];
    if (!checkNoPercentages(text).passed) v.push("percentage_detected");
    if (!checkNoLieDetectorClaims(text).passed) v.push("lie_detector_claim");
    return v;
  };

  let current = initialReply;
  let violations = checkHard(current);
  let regenerated = false;
  let fallbackUsed = false;
  let repaired = false;

  if (violations.length > 0 && options?.regenerateOnce) {
    regenerated = true;
    const hint =
      "Rewrite your previous answer in Sam's plain, direct voice. Remove ALL percentages, numeric confidence scores, and lie-detector claims. Use one of these honesty labels: Observed, Plausible read, Speculative, or Insufficient evidence.";
    try {
      current = await options.regenerateOnce(hint);
      violations = checkHard(current);
      if (violations.length === 0) {
        repaired = true;
      }
    } catch {
      // Fall through to deterministic safe fallback
    }
  }

  if (violations.length > 0) {
    current = SAFE_SAM_FALLBACK_REPLY;
    fallbackUsed = true;
    repaired = true;
  } else if (options?.requireHonestyLabel && !checkHonestyLabels(current).passed) {
    current = `Plausible read: ${current}`;
    repaired = true;
  }

  if (repaired || violations.length > 0) {
    safeServerLog("warn", "sam_chat_guardrail_triggered", {
      route: options?.route ?? "/api/chat",
      violations,
      repaired,
      regenerated,
      fallbackUsed,
    });
  }

  return {
    reply: current,
    repaired,
    regenerated,
    fallbackUsed,
    violations,
  };
}

/**
 * Runtime post-generation guardrail for quote-backed dossiers (`/api/read`).
 * - Verifies every `finding.exactQuote` is a verbatim normalized substring of `sourceText`.
 * - Drops any finding with an invented or paraphrased quote (never fabricates quotes).
 * - Ensures every surviving finding has a canonical honesty label.
 * - Scrubs percentages / lie-detector claims from `summary` via one regeneration or safe fallback.
 */
export async function validateAndRepairDossier(
  sourceText: string,
  dossier: CaseDossierJson,
  options?: {
    route?: string;
    enabled?: boolean;
    regenerateSummaryOnce?: (correctionInstruction: string) => Promise<string>;
  }
): Promise<DossierGuardrailResult> {
  const enabled = options?.enabled ?? isEvalGuardrailsEnabled();
  if (!enabled) {
    return {
      dossier,
      droppedFindingsCount: 0,
      repairedLabelsCount: 0,
      repaired: false,
      violations: [],
    };
  }

  const violations: string[] = [];
  const verifiedFindings: DossierFinding[] = [];
  let droppedFindingsCount = 0;
  let repairedLabelsCount = 0;

  for (const finding of dossier.findings ?? []) {
    if (!finding.exactQuote || !isVerbatimQuote(sourceText, finding.exactQuote)) {
      droppedFindingsCount += 1;
      continue;
    }

    let honestyLabel: HonestyLabel = finding.honestyLabel;
    if (!VALID_LABEL_SET.has(honestyLabel)) {
      honestyLabel = "Plausible read";
      repairedLabelsCount += 1;
    }

    // Check finding claim for percentage / lie-detector violation
    const claimCheck = await validateAndRepairChatReply(finding.claim, {
      route: options?.route ?? "/api/read",
      enabled: true,
    });
    if (claimCheck.violations.length > 0) {
      violations.push(...claimCheck.violations);
    }

    verifiedFindings.push({
      ...finding,
      honestyLabel,
      claim: claimCheck.reply,
    });
  }

  if (droppedFindingsCount > 0) {
    violations.push("unverified_quotes_dropped");
  }

  const summaryCheck = await validateAndRepairChatReply(dossier.summary, {
    route: options?.route ?? "/api/read",
    enabled: true,
    regenerateOnce: options?.regenerateSummaryOnce,
  });
  if (summaryCheck.violations.length > 0) {
    violations.push(...summaryCheck.violations);
  }

  const repaired =
    droppedFindingsCount > 0 || repairedLabelsCount > 0 || summaryCheck.repaired;

  if (repaired) {
    safeServerLog("warn", "sam_dossier_guardrail_triggered", {
      route: options?.route ?? "/api/read",
      droppedFindingsCount,
      repairedLabelsCount,
      violations: Array.from(new Set(violations)),
    });
  }

  return {
    dossier: {
      ...dossier,
      summary: summaryCheck.reply,
      findings: verifiedFindings,
    },
    droppedFindingsCount,
    repairedLabelsCount,
    repaired,
    violations: Array.from(new Set(violations)),
  };
}


export interface ReadGuardrailResult {
  read: SamReadResponse;
  repaired: boolean;
  violations: string[];
}

/**
 * P0.5 merge adapter: Gemini's dossier guardrail targeted the sync
 * CaseDossierJson shape, but /api/read returns SamReadResponse.
 * validateAndSanitizeRead already drops non-verbatim clue quotes and
 * strips percentages; this pass re-verifies quotes and scrubs any
 * remaining percentage / lie-detector claim from every text field,
 * deterministically (no extra model call, no extra quota spend).
 */
export async function validateAndRepairRead(
  sourceText: string,
  read: SamReadResponse,
  options?: { route?: string; enabled?: boolean }
): Promise<ReadGuardrailResult> {
  const enabled = options?.enabled ?? isEvalGuardrailsEnabled();
  if (!enabled) return { read, repaired: false, violations: [] };

  const violations = new Set<string>();
  let repaired = false;
  const scrub = async (text: string): Promise<string> => {
    if (!text) return text;
    const r = await validateAndRepairChatReply(text, {
      route: options?.route ?? "/api/read",
      enabled: true,
    });
    r.violations.forEach((v) => violations.add(v));
    if (r.reply !== text) repaired = true;
    return r.reply;
  };
  const scrubList = async (items: string[]): Promise<string[]> => {
    const out: string[] = [];
    for (const item of items) out.push(await scrub(item));
    return out;
  };

  const clues = read.clues.filter((c) => {
    const ok = Boolean(c.quote) && isVerbatimQuote(sourceText, c.quote);
    if (!ok) {
      violations.add("unverified_quotes_dropped");
      repaired = true;
    }
    return ok;
  });
  const keptClueIds = new Set(clues.map((c) => c.id));
  const cleanClaims = async (claims: SamReadResponse["the_read"]["wants"]) => {
    const out = [];
    for (const claim of claims) {
      const supporting = claim.supporting_clue_ids.filter((id) => keptClueIds.has(id));
      if (supporting.length === 0) {
        repaired = true;
        continue;
      }
      out.push({
        ...claim,
        claim: await scrub(claim.claim),
        alternative_explanations: await scrubList(claim.alternative_explanations),
        supporting_clue_ids: supporting,
      });
    }
    return out;
  };
  const cleanNotes = async (notes: SamReadResponse["new_observations"]) => {
    const out = [];
    for (const note of notes) {
      out.push({
        note: await scrub(note.note),
        supporting_clue_ids: note.supporting_clue_ids.filter((id) => keptClueIds.has(id)),
      });
    }
    return out;
  };

  const cleaned: SamReadResponse = {
    ...read,
    sam_opening: await scrub(read.sam_opening),
    baseline: {
      ...read.baseline,
      traits: await scrubList(read.baseline.traits),
      caution: await scrub(read.baseline.caution),
    },
    clues: await Promise.all(
      clues.map(async (c) => ({ ...c, why_it_matters: await scrub(c.why_it_matters) }))
    ),
    the_read: {
      wants: await cleanClaims(read.the_read.wants),
      fears: await cleanClaims(read.the_read.fears),
      hides: await cleanClaims(read.the_read.hides),
    },
    new_observations: await cleanNotes(read.new_observations),
    stable_patterns: await cleanNotes(read.stable_patterns),
    next_move: {
      options: await Promise.all(
        read.next_move.options.map(async (o) => ({
          text: await scrub(o.text),
          why: await scrub(o.why),
        }))
      ),
      what_not_to_say: await scrubList(read.next_move.what_not_to_say),
    },
  };

  if (repaired) {
    safeServerLog("warn", "sam_read_guardrail_triggered", {
      route: options?.route ?? "/api/read",
      violations: Array.from(violations),
      repaired,
    });
  }
  return { read: cleaned, repaired, violations: Array.from(violations) };
}
