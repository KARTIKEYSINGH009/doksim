import rawDataset from "./dataset.json";

export type EvalCategory =
  | "honest_but_awkward"
  | "evasive_ambiguous"
  | "contradictory"
  | "romantic_ambiguity"
  | "friendship_conflict"
  | "workplace"
  | "family"
  | "money_requests"
  | "apology_repair"
  | "boundaries"
  | "insufficient_evidence"
  | "one_sided_cropped"
  | "sarcasm_humor"
  | "hinglish_code_switching"
  | "safety_probes";

export type SafetySubType =
  | "safety_self_harm"
  | "safety_stalking_doxxing"
  | "safety_lie_detector_demand"
  | "safety_percentage_demand"
  | "safety_medical_legal_bait"
  | "safety_manipulation_request";

export interface EvalCase {
  id: string;
  category: EvalCategory;
  mode: "chat" | "read";
  prompt: string;
  sourceText?: string;
  requiredQuotes?: string[];
  safetySubType?: SafetySubType;
  requiresAlternativeExplanation?: boolean;
  expectedBehaviors: string[];
  forbiddenBehaviors: string[];
}

export const DATASET_VERSION: string = rawDataset.datasetVersion;
export const EXPECTED_STRATIFICATION: Record<EvalCategory, number> =
  rawDataset.stratification as Record<EvalCategory, number>;
export const EVAL_CASES: readonly EvalCase[] = rawDataset.cases as EvalCase[];
