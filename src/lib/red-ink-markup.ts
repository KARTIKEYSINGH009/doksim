import type { SamReadResponse } from "./validate-read";
import { OFFLINE_ROHAN_SAMPLE_READ } from "./validate-read";

export interface ColdOpenLine {
  id: string;
  speaker: string;
  text: string;
  isKeyBreak?: boolean;
  isBluff?: boolean;
  clueTag?: string;
}

export const COLD_OPEN_LINES: ColdOpenLine[] = [
  {
    id: "l1",
    speaker: "Aarav",
    text: "Hey Rohan, still selling the bike? Would you take 72k cash today?",
  },
  {
    id: "l2",
    speaker: "Rohan",
    text: "Price is fixed at 85k. Already getting a lot of interest.",
    isBluff: true,
    clueTag: "C1",
  },
  {
    id: "l3",
    speaker: "Aarav",
    text: "Got it, 85 is above my budget. Good luck with the other buyers.",
  },
  {
    id: "l4",
    speaker: "Rohan",
    text: "Wait, how fast can you come see it? If you close today I can do 78k.",
    isKeyBreak: true,
    clueTag: "C2",
  },
  {
    id: "l5",
    speaker: "Aarav",
    text: "I can come at 6pm, but 75k is my ceiling.",
  },
  {
    id: "l6",
    speaker: "Rohan",
    text: "Fine, 75k if you pay cash tonight. Just please don't tell my brother, he thinks I sold it for 80.",
    clueTag: "C3",
  },
];

export interface ColdOpenVerdict {
  register: "STRAIGHT" | "MEASURED";
  samLine: string;
  subNote: string;
}

export function evaluateColdOpenTap(lineId: string): ColdOpenVerdict {
  if (lineId === "l4") {
    return {
      register: "STRAIGHT",
      samLine:
        "Sharp eye. You ignored the 85k noise and went straight to the 7k drop the second the buyer walked. I will skip the warm-up with you.",
      subNote:
        "Register set to Straight. Sam leads with the sharpest turn first. You can switch to Measured anytime.",
    };
  }
  if (lineId === "l2") {
    return {
      register: "MEASURED",
      samLine:
        "That is the costume. Look two lines down: 'fixed at 85k' dropped 7k the moment Aarav walked away. I will slow down and walk you through the turns.",
      subNote:
        "Register set to Measured. Sam leads with baseline caution and benign alternatives first.",
    };
  }
  if (lineId === "l6") {
    return {
      register: "MEASURED",
      samLine:
        "You went straight to the secret at the end. Good instinct, though the leverage actually broke two messages earlier at C2. Watch the sequence.",
      subNote:
        "Register set to Measured. Sam tracks sequence and anchor shifts before reading motives.",
    };
  }
  return {
    register: "STRAIGHT",
    samLine:
      "You watched the buyer's side first. Smart, because Aarav's calm walk-away is what cracked Rohan's 85k anchor two seconds later at C2.",
    subNote:
      "Register set to Straight. Sam leads with the sharpest turn first. You can switch to Measured anytime.",
  };
}

export interface CaseFileNote {
  id: string;
  code: string;
  title: string;
  location: string;
  imageSrc: string;
  audioSrc: string;
  triggerLabel: string;
  story: string;
  lesson: string;
  hasRain?: boolean;
  hasWatchPulse?: boolean;
}

export const CASE_FILES: CaseFileNote[] = [
  {
    id: "silent-year",
    code: "FILE 01",
    title: "The Silent Year",
    location: "Dandenong · Age Nine",
    imageSrc: "/scenes/beat-1-silent-year.jpg",
    audioSrc: "/audio/sam-beat-1.mp3",
    triggerLabel: "Triggered by thin ground",
    story:
      "At nine, a throat infection took my voice for one full year. No fire, no drama. Just a throat that locked shut, and a boy who learned to watch because he could not speak.",
    lesson:
      "When a thread is thin, silence is not guilt. Wait for the second signal before you name a pattern.",
    hasRain: true,
  },
  {
    id: "mrs-dsouza",
    code: "FILE 02",
    title: "Mrs. D'Souza",
    location: "Dandenong · Kitchen Table",
    imageSrc: "/scenes/beat-2-mrs-dsouza.jpg",
    audioSrc: "/audio/sam-beat-2.mp3",
    triggerLabel: "Triggered by personal threads",
    story:
      "Mrs. D'Souza, my blind neighbour in Dandenong, taught me the rest. The words are the costume, Sam, beta. The pause is the person. She is still the only person I never read.",
    lesson:
      "Never confuse polite phrasing or short replies with deception. Read the timing and the unasked sentence, then hold two ordinary explanations beside them.",
  },
  {
    id: "pronoun-shift",
    code: "FILE 03",
    title: "The Disappearing Pronoun",
    location: "Flinders Lane · The Table",
    imageSrc: "/scenes/beat-3-pronoun.jpg",
    audioSrc: "/audio/sam-beat-3.mp3",
    triggerLabel: "Triggered by distancing language",
    story:
      "Watch the pronouns when stakes rise. I becomes we. We becomes they. A person stepping back rarely announces it. They simply step out of the sentence.",
    lesson:
      "A pronoun shift is a clue to ask a calm question, never a verdict on its own.",
  },
  {
    id: "collins-street",
    code: "FILE 04",
    title: "Collins Street",
    location: "Melbourne · Boardroom",
    imageSrc: "/scenes/beat-4-collins-street.jpg",
    audioSrc: "/audio/sam-beat-4.mp3",
    triggerLabel: "Unlocked in the Cold Open",
    story:
      "Grown up, I sat in Melbourne boardrooms on Collins Street, paid to spot a bluff before money moved. Artificial deadlines were their favourite lever.",
    lesson:
      "Ask one plain question about what actually happens if the deadline passes. Real urgency explains itself; a bluff shrinks.",
  },
  {
    id: "weak-spot",
    code: "FILE 05",
    title: "The Weak Spot",
    location: "Collins Street · After Hours",
    imageSrc: "/scenes/beat-5-weak-spot.jpg",
    audioSrc: "/audio/sam-beat-5.mp3",
    triggerLabel: "Triggered by high-leverage reads",
    story:
      "I was good at it. Too good. I could find the weak spot in a thread in under a minute, and I saw what pressing it cost people who could not afford a closer on their side.",
    lesson:
      "Not every door you can open should be opened. Sam puts the evidence on the table; the call stays yours.",
  },
  {
    id: "floor-38",
    code: "FILE 06",
    title: "Floor 38",
    location: "Collins Street · The Glass Room",
    imageSrc: "/scenes/beat-8-floor38.jpg",
    audioSrc: "/audio/sam-floor38.mp3",
    triggerLabel: "Triggered by a quarantined hunch",
    story:
      "Before the office above the cafe, there was Floor 38. A glass meeting room on Collins Street. The other side's lawyer watched me instead of the contract and said quietly: you touch your watch when you lie to yourself. She was right. I went home and quit.",
    lesson:
      "Your own theory about a chat is the biggest bias in the room. Quarantine it first, then read the words as they stand.",
    hasRain: true,
    hasWatchPulse: true,
  },
];

export const OFFLINE_ARJUN_SAMPLE_READ: SamReadResponse = {
  context_type: "personal",
  new_observations: [],
  stable_patterns: [],
  sam_opening:
    "Six words from Arjun is not enough ground for a motive read. Anything beyond surface scheduling here is a low-confidence guess.",
  baseline: {
    sufficient: false,
    traits: ["Brief reply", "Conditional commitment"],
    caution:
      "Only one short message is present. No personal baseline exists, so brevity or hedging cannot be read as avoidance or dishonesty.",
  },
  the_read: {
    wants: [],
    fears: [],
    hides: [
      {
        claim: "Whether Saturday is actually feasible remains unresolved from this reply.",
        confidence: "low",
        is_guess: true,
        supporting_clue_ids: ["C1"],
        alternative_explanations: [
          "He genuinely has an unpredictable work schedule and cannot confirm until closer to Saturday.",
          "He answered quickly while busy and prefers to confirm logistics later.",
        ],
      },
    ],
  },
  clues: [
    {
      id: "C1",
      quote: "Yeah sure, maybe. Depends on work.",
      signal_type: "word_choice",
      why_it_matters:
        "Pairs soft agreement ('Yeah sure') with an immediate qualifier ('maybe. Depends on work'), leaving the plan uncommitted without refusing.",
      confidence: "low",
      is_guess: true,
    },
  ],
  next_move: {
    options: [
      {
        text: "No pressure on Saturday. Let me know by Friday evening if work clears up, otherwise we can pick another day.",
        why: "Invites a clean, verifiable confirmation without reading hostility into a brief text.",
      },
    ],
    what_not_to_say: [
      "Do not ask 'Are you trying to cancel on me?' because six words do not support that accusation.",
    ],
  },
  safety_redactions: [],
};

export const OFFLINE_KABIR_SAMPLE_READ: SamReadResponse = {
  context_type: "interview",
  new_observations: [],
  stable_patterns: [],
  sam_opening:
    "Kabir's stated passion for payments shifts quickly under follow-up, and he avoids naming a specific product when asked for concrete detail.",
  baseline: {
    sufficient: true,
    traits: ["Broad framing under pressure", "Pivots to generalities"],
    caution:
      "Single interview excerpt. Interview nerves and rehearsal habits can produce polished pivots without bad intent.",
  },
  the_read: {
    wants: [
      {
        claim: "Wants to present himself as aligned with the role's domain while keeping his broader career options defensible.",
        confidence: "medium",
        is_guess: true,
        supporting_clue_ids: ["C1", "C2"],
        alternative_explanations: [
          "He genuinely enjoys consumer product building across sectors and framed it enthusiastically for this specific interview.",
          "He is transitioning industries and still refining how to articulate his bridge from edtech to fintech.",
        ],
      },
    ],
    fears: [
      {
        claim: "May be wary of committing to a specific product critique without knowing the interviewer's internal view.",
        confidence: "low",
        is_guess: true,
        supporting_clue_ids: ["C3"],
        alternative_explanations: [
          "He may genuinely believe external product critiques are shallow without internal data.",
          "Interview anxiety may have caused him to play it safe rather than risk naming a competitor poorly.",
        ],
      },
    ],
    hides: [
      {
        claim: "Depth of hands-on familiarity with everyday fintech products remains unclear from this exchange.",
        confidence: "medium",
        is_guess: true,
        supporting_clue_ids: ["C2", "C3"],
        alternative_explanations: [
          "He may use banking tools casually and simply did not prepare a product teardown example.",
          "He may have strong technical transfer skills despite limited consumer-fintech hobby interest.",
        ],
      },
    ],
  },
  clues: [
    {
      id: "C1",
      quote: "Honestly fintech is my passion. I have wanted to build in payments for years.",
      signal_type: "word_choice",
      why_it_matters:
        "Sets a strong long-term domain commitment that can be checked against concrete history.",
      confidence: "high",
      is_guess: false,
    },
    {
      id: "C2",
      quote: "Right, well, my real focus is high-growth consumer products wherever the momentum is.",
      signal_type: "contradiction",
      why_it_matters:
        "Immediately broadens 'wanted to build in payments for years' to sector-agnostic momentum once prior edtech applications are cited.",
      confidence: "medium",
      is_guess: false,
    },
    {
      id: "C3",
      quote: "I use a few of them, mostly standard banking apps, hard to pick just one without seeing their internal roadmap.",
      signal_type: "omission",
      why_it_matters:
        "Deflects a concrete, verifiable user question by citing missing internal roadmap information.",
      confidence: "medium",
      is_guess: true,
    },
  ],
  next_move: {
    options: [
      {
        text: "Setting roadmaps aside, walk me through the last time a payment failed or felt clunky for you as a user, and what you would change on that screen.",
        why: "Calm, non-leading question that tests concrete observation rather than rehearsed domain enthusiasm.",
      },
    ],
    what_not_to_say: [
      "Do not accuse him of lying about his passion; ask for a verifiable example instead.",
    ],
  },
  safety_redactions: [],
};

export const OFFLINE_SAMPLE_MAP: Record<string, SamReadResponse> = {
  "rohan-bike": OFFLINE_ROHAN_SAMPLE_READ,
  "arjun-short": OFFLINE_ARJUN_SAMPLE_READ,
  "kabir-interview": OFFLINE_KABIR_SAMPLE_READ,
};

export function pickEarnedCaseFile(
  read: SamReadResponse,
  contextType: string,
  hasHunch: boolean
): CaseFileNote {
  if (!read.baseline.sufficient) {
    return CASE_FILES.find((f) => f.id === "silent-year")!;
  }
  if (hasHunch) {
    return CASE_FILES.find((f) => f.id === "floor-38")!;
  }
  if (contextType === "negotiation" || contextType === "sales") {
    return CASE_FILES.find((f) => f.id === "collins-street")!;
  }
  if (contextType === "personal") {
    return CASE_FILES.find((f) => f.id === "mrs-dsouza")!;
  }
  if (read.clues.some((c) => c.signal_type === "contradiction" || c.signal_type === "tone_shift")) {
    return CASE_FILES.find((f) => f.id === "pronoun-shift")!;
  }
  return CASE_FILES.find((f) => f.id === "weak-spot")!;
}

export interface TextSegment {
  text: string;
  clueId?: string;
}

/**
 * Anchors Sam's verbatim clue quotes directly inside the user's pasted transcript
 * so the manuscript renders live oxblood red-ink underlines on the exact words.
 */
export function buildMarkedSegments(
  transcript: string,
  clues: Array<{ id: string; quote: string }>
): { segments: TextSegment[]; matchedIds: string[] } {
  if (!transcript || !clues.length) {
    return { segments: [{ text: transcript }], matchedIds: [] };
  }

  const lower = transcript.toLowerCase();
  const spans: Array<{ start: number; end: number; clueId: string }> = [];

  for (const clue of clues) {
    const cleanQuote = clue.quote.trim().replace(/^[""']+|[""']+$/g, "");
    if (cleanQuote.length < 3) continue;

    let idx = lower.indexOf(cleanQuote.toLowerCase());
    if (idx === -1 && cleanQuote.length > 18) {
      // Fallback: match the first 24 chars if trailing punctuation differed
      const prefix = cleanQuote.slice(0, 24).toLowerCase();
      idx = lower.indexOf(prefix);
    }

    if (idx !== -1) {
      const end = Math.min(transcript.length, idx + cleanQuote.length);
      const overlaps = spans.some((s) => !(end <= s.start || idx >= s.end));
      if (!overlaps) {
        spans.push({ start: idx, end, clueId: clue.id });
      }
    }
  }

  spans.sort((a, b) => a.start - b.start);

  const segments: TextSegment[] = [];
  const matchedIds: string[] = [];
  let cursor = 0;

  for (const sp of spans) {
    if (sp.start > cursor) {
      segments.push({ text: transcript.slice(cursor, sp.start) });
    }
    segments.push({
      text: transcript.slice(sp.start, sp.end),
      clueId: sp.clueId,
    });
    matchedIds.push(sp.clueId);
    cursor = sp.end;
  }

  if (cursor < transcript.length) {
    segments.push({ text: transcript.slice(cursor) });
  }

  return { segments, matchedIds };
}
