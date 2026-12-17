export type ConfidenceLevel = "high" | "medium" | "low";
export type SignalType =
  | "word_choice"
  | "timing"
  | "contradiction"
  | "omission"
  | "repetition"
  | "tone_shift";
export type ContextType =
  | "negotiation"
  | "interview"
  | "sales"
  | "personal"
  | "other";

export interface ClueItem {
  id: string;
  quote: string;
  signal_type: SignalType;
  why_it_matters: string;
  confidence: ConfidenceLevel;
  is_guess: boolean;
}

export interface ReadClaim {
  claim: string;
  alternative_explanations: string[];
  confidence: ConfidenceLevel;
  is_guess: boolean;
  supporting_clue_ids: string[];
}

export interface NoteItem {
  note: string;
  supporting_clue_ids: string[];
}

export interface NextMoveOption {
  text: string;
  why: string;
}

export interface SamReadResponse {
  sam_opening: string;
  context_type: ContextType;
  baseline: {
    sufficient: boolean;
    traits: string[];
    caution: string;
  };
  clues: ClueItem[];
  the_read: {
    wants: ReadClaim[];
    fears: ReadClaim[];
    hides: ReadClaim[];
  };
  new_observations: NoteItem[];
  stable_patterns: NoteItem[];
  next_move: {
    options: NextMoveOption[];
    what_not_to_say: string[];
  };
  safety_redactions: string[];
}

const VALID_CONFIDENCE = new Set<ConfidenceLevel>(["high", "medium", "low"]);
const VALID_SIGNALS = new Set<SignalType>([
  "word_choice",
  "timing",
  "contradiction",
  "omission",
  "repetition",
  "tone_shift",
]);
const VALID_CONTEXTS = new Set<ContextType>([
  "negotiation",
  "interview",
  "sales",
  "personal",
  "other",
]);

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/!/g, ".")
    .replace(/\b\d{1,3}\s?%/g, "")
    .replace(/^Guess:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function quoteExistsInTranscript(quote: string, transcript: string): boolean {
  if (!quote || !transcript) return false;
  return normalizeForMatch(transcript).includes(normalizeForMatch(quote));
}

function parseConfidence(value: unknown): ConfidenceLevel {
  if (typeof value === "string" && VALID_CONFIDENCE.has(value as ConfidenceLevel)) {
    return value as ConfidenceLevel;
  }
  return "low";
}

function parseSignal(value: unknown): SignalType {
  if (typeof value === "string" && VALID_SIGNALS.has(value as SignalType)) {
    return value as SignalType;
  }
  return "word_choice";
}

function parseContext(value: unknown): ContextType {
  if (typeof value === "string" && VALID_CONTEXTS.has(value as ContextType)) {
    return value as ContextType;
  }
  return "other";
}

/**
 * Enforces Sam v1.3 hard honesty rules programmatically on the JSON returned by Groq.
 */
export function validateAndSanitizeRead(
  raw: Record<string, unknown>,
  transcript: string
): SamReadResponse {
  const baselineRaw = (raw.baseline as Record<string, unknown>) || {};
  const sufficient = Boolean(baselineRaw.sufficient);
  const traits = Array.isArray(baselineRaw.traits)
    ? baselineRaw.traits.map(cleanText).filter(Boolean).slice(0, 4)
    : [];
  const caution = cleanText(baselineRaw.caution);

  // 1. Clues: verify verbatim quotes in transcript, cap at 6
  const rawClues = Array.isArray(raw.clues) ? raw.clues : [];
  const clues: ClueItem[] = [];
  const clueMap = new Map<string, ClueItem>();

  for (const item of rawClues) {
    if (clues.length >= 6) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `c${clues.length + 1}`;
    const quote = typeof rec.quote === "string" ? rec.quote.trim().replace(/^["']|["']$/g, "") : "";
    if (!quote || !quoteExistsInTranscript(quote, transcript)) continue;

    let confidence = parseConfidence(rec.confidence);
    let is_guess = rec.is_guess !== false;
    if (!sufficient && confidence === "high") confidence = "low";
    if (is_guess && confidence === "high") confidence = "medium";
    if (confidence === "low") is_guess = true;

    const clue: ClueItem = {
      id,
      quote,
      signal_type: parseSignal(rec.signal_type),
      why_it_matters: cleanText(rec.why_it_matters),
      confidence,
      is_guess,
    };
    clues.push(clue);
    clueMap.set(id, clue);
  }

  // Helper to sanitize claim lists with v1.3 rules
  function sanitizeClaims(
    list: unknown,
    kind: "wants" | "fears" | "hides"
  ): ReadClaim[] {
    if (!Array.isArray(list)) return [];
    const out: ReadClaim[] = [];
    for (const item of list) {
      if (out.length >= 3) break;
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const claim = cleanText(rec.claim);
      if (!claim) continue;

      const supportingIds = Array.isArray(rec.supporting_clue_ids)
        ? Array.from(
            new Set(
              rec.supporting_clue_ids
                .filter((id): id is string => typeof id === "string" && clueMap.has(id))
            )
          )
        : [];
      if (supportingIds.length === 0) continue;

      // Count independent clues (distinct quotes or signal types)
      const uniqueQuotes = new Set(
        supportingIds.map((id) => normalizeForMatch(clueMap.get(id)?.quote || ""))
      );
      const hasExplicitContradiction = supportingIds.some(
        (id) => clueMap.get(id)?.signal_type === "contradiction"
      );

      let confidence = parseConfidence(rec.confidence);
      let is_guess = rec.is_guess !== false;

      // Hidden motives / fears never reach high
      if (kind !== "wants" && confidence === "high") {
        confidence = "medium";
      }
      // High banned whenever is_guess is true or ground is thin
      if (is_guess && confidence === "high") {
        confidence = "medium";
      }
      if (!sufficient && confidence === "high") {
        confidence = "low";
      }
      // Medium requires 2+ independent clues (except explicit contradiction on thin ground)
      if (confidence === "medium" && uniqueQuotes.size < 2 && !hasExplicitContradiction) {
        confidence = "low";
      }
      if (!sufficient && confidence === "medium" && !hasExplicitContradiction) {
        confidence = "low";
      }
      if (confidence === "low") {
        is_guess = true;
      }

      const altsRaw = Array.isArray(rec.alternative_explanations)
        ? rec.alternative_explanations.map(cleanText).filter(Boolean)
        : typeof rec.alternative_explanation === "string"
          ? [cleanText(rec.alternative_explanation)].filter(Boolean)
          : [];

      const alts = altsRaw.slice(0, 2);

      out.push({
        claim,
        alternative_explanations: alts,
        confidence,
        is_guess,
        supporting_clue_ids: supportingIds,
      });
    }
    return out;
  }

  const readRaw = (raw.the_read as Record<string, unknown>) || {};
  const wants = sanitizeClaims(readRaw.wants, "wants");
  const fears = sanitizeClaims(readRaw.fears, "fears");
  const hides = sanitizeClaims(readRaw.hides, "hides");

  function sanitizeNotes(list: unknown, cap: number): NoteItem[] {
    if (!Array.isArray(list)) return [];
    const out: NoteItem[] = [];
    for (const item of list) {
      if (out.length >= cap) break;
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const note = cleanText(rec.note);
      const ids = Array.isArray(rec.supporting_clue_ids)
        ? rec.supporting_clue_ids.filter(
            (id): id is string => typeof id === "string" && clueMap.has(id)
          )
        : [];
      if (!note || ids.length === 0) continue;
      out.push({ note, supporting_clue_ids: ids });
    }
    return out;
  }

  const nextMoveRaw = (raw.next_move as Record<string, unknown>) || {};
  const options = Array.isArray(nextMoveRaw.options)
    ? nextMoveRaw.options
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
        .map((o) => ({
          text: cleanText(o.text),
          why: cleanText(o.why),
        }))
        .filter((o) => o.text)
        .slice(0, 3)
    : [];

  const what_not_to_say = Array.isArray(nextMoveRaw.what_not_to_say)
    ? nextMoveRaw.what_not_to_say.map(cleanText).filter(Boolean).slice(0, 2)
    : [];

  const safety_redactions = Array.isArray(raw.safety_redactions)
    ? raw.safety_redactions.map(cleanText).filter(Boolean)
    : [];

  return {
    sam_opening:
      cleanText(raw.sam_opening) ||
      "The transcript is on the desk. Every claim below stays tied to the exact lines in front of us.",
    context_type: parseContext(raw.context_type),
    baseline: {
      sufficient,
      traits,
      caution,
    },
    clues,
    the_read: {
      wants,
      fears,
      hides,
    },
    new_observations: sanitizeNotes(raw.new_observations, 3),
    stable_patterns: sanitizeNotes(raw.stable_patterns, 2),
    next_move: {
      options,
      what_not_to_say,
    },
    safety_redactions,
  };
}

/**
 * Offline canon sample read (clearly labelled as offline sample in UI; never faked as live Groq output).
 */
export const OFFLINE_ROHAN_SAMPLE_READ: SamReadResponse = {
  sam_opening:
    "My flat white has gone cold and his fixed price lasted exactly one message. The urgency in this thread belongs to Rohan, not the other buyers.",
  context_type: "negotiation",
  baseline: {
    sufficient: false,
    traits: ["anchors high then concedes quickly", "closes on same-day cash"],
    caution:
      "Three target turns only: within-thread contrast is visible, but there is no personal baseline across prior conversations.",
  },
  clues: [
    {
      id: "c1",
      quote: "Price is fixed at 85k. Already getting a lot of interest.",
      signal_type: "contradiction",
      why_it_matters:
        "Sets a hard anchor and external demand that his own next two messages contradict.",
      confidence: "medium",
      is_guess: true,
    },
    {
      id: "c2",
      quote: "Wait, how fast can you come see it? If you close today I can do 78k.",
      signal_type: "tone_shift",
      why_it_matters:
        "Reverses from fixed-price posture to immediate concession the moment Aarav walks away.",
      confidence: "medium",
      is_guess: true,
    },
    {
      id: "c3",
      quote: "Fine, 75k if you pay cash tonight. Just please don't tell my brother, he thinks I sold it for 80.",
      signal_type: "word_choice",
      why_it_matters:
        "Accepts a 10k drop below his fixed price and introduces a separate audience constraint around his brother.",
      confidence: "high",
      is_guess: false,
    },
  ],
  the_read: {
    wants: [
      {
        claim: "Wants cash in hand today rather than holding out for 85k.",
        alternative_explanations: [
          "He may be leaving town or moving tomorrow and values convenience over the extra 10k.",
          "Other interested buyers may have asked for instalments rather than cash.",
        ],
        confidence: "medium",
        is_guess: true,
        supporting_clue_ids: ["c2", "c3"],
      },
    ],
    fears: [
      {
        claim: "Fears losing a ready cash buyer if Aarav walks away.",
        alternative_explanations: [
          "He may simply dislike dealing with multiple viewings and want the sale finished quickly.",
          "He may have already committed to buying another vehicle that requires cash tonight.",
        ],
        confidence: "medium",
        is_guess: true,
        supporting_clue_ids: ["c1", "c2"],
      },
      {
        claim: "Fears friction with his brother over the 5k gap below 80k.",
        alternative_explanations: [
          "His brother may have originally helped set the asking price and Rohan wants to avoid an argument.",
          "The brother may co-own or have loaned part of the bike cost and expect a share based on 80k.",
        ],
        confidence: "low",
        is_guess: true,
        supporting_clue_ids: ["c3"],
      },
    ],
    hides: [
      {
        claim:
          "Unclear whether his brother has legal or financial co-ownership in the bike, or simply advised him on price.",
        alternative_explanations: [
          "His brother may only be an opinionated family member with no claim on the bike.",
          "Rohan may have exaggerated the expected sale price earlier in casual family conversation.",
        ],
        confidence: "low",
        is_guess: true,
        supporting_clue_ids: ["c3"],
      },
    ],
  },
  new_observations: [
    {
      note: "The stated price dropped 85k to 78k to 75k across three turns with no competing offer named.",
      supporting_clue_ids: ["c1", "c2", "c3"],
    },
  ],
  stable_patterns: [],
  next_move: {
    options: [
      {
        text: "Before I come at 6pm, can you confirm the RC and registration are solely in your name so we can sign the transfer papers cleanly?",
        why: "Calm, non-leading question that invites verifiable ownership detail before money moves.",
      },
      {
        text: "I can bring 75k at 6pm once we check the bike and paperwork together.",
        why: "Holds your stated ceiling cleanly without mocking the price drop or mentioning his brother.",
      },
    ],
    what_not_to_say: [
      "Do not ask why he lied about other buyers; it corners him without helping you verify the bike.",
      "Do not agree to falsify a receipt or transfer amount if asked.",
    ],
  },
  safety_redactions: [],
};
