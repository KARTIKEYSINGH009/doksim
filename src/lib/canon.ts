export type AxisScores = [number, number, number, number];
// [watchful(-)/bold(+), quiet(-)/direct(+), trusting(-)/testing(+), gentle(-)/blunt(+)]

export type CadenceType = "rushed" | "measured" | "deliberate";

export interface StoryBeat {
  id: number;
  label: string;
  story: string;
  question: string;
  options: [string, string];
  reactions: [string, string];
  axesDelta: [AxisScores, AxisScores];
  isGlassRoom?: boolean;
}

export interface UserProfileState {
  phase: "opening" | "beat" | "reaction" | "readback" | "desk";
  beat: number; // 0..8
  lastChoice: 0 | 1 | null;
  axes: AxisScores;
  choices: Array<0 | 1>;
  latenciesMs: number[];
  mark: string;
  fileNumber: number;
  done: boolean;
  visits: number;
}

export interface SamBehaviorProfile {
  fileTag: string;
  primaryAxis: "WATCHFUL" | "BOLD";
  edgeAxis: "GENTLE" | "BLUNT";
  directAxis: "QUIET" | "DIRECT";
  trustAxis: "TRUSTING" | "TESTING";
  cadence: CadenceType;
  cadenceNote: string;
  revealMsPerChar: number;
  lens: string;
  registerSummary: string;
}

export const OPENING_LINE =
  "Sit down. Leave the door ajar if you prefer. I am Sam. Before I read anyone for you, you should know how I got here, and I should know how you listen. Eight doors. Two ways through each.";

export const BEATS: StoryBeat[] = [
  {
    id: 1,
    label: "THE SILENT YEAR",
    story:
      "At nine, a throat infection took my voice for one full year. No fire, no drama. Just a throat that locked shut, and a boy who learned to watch because he could not speak.",
    question: "When a conversation goes quiet mid-argument, what do you watch first?",
    options: [
      "How long the silence lasts before they come back.",
      "The very first word they choose when they break it.",
    ],
    reactions: [
      "The length of the pause. Most people rush to fill it. You count it.",
      "The re-entry word. That word is rarely the one they planned while they were quiet.",
    ],
    axesDelta: [
      [-2, -1, 0, 0],
      [2, 1, 0, 0],
    ],
  },
  {
    id: 2,
    label: "MRS. D'SOUZA",
    story:
      "Mrs. D'Souza, my blind neighbour in Dandenong, taught me the rest. The words are the costume, Sam, beta. The pause is the person. She is still the only person I never read.",
    question:
      "Someone sends a message insisting they are completely fine. What gives them away to you?",
    options: [
      "The reply arrives too fast, like it was rehearsed before you asked.",
      "The extra sentence they tacked on that nobody asked for.",
    ],
    reactions: [
      "Speed. A rehearsed answer lands before the feeling has time to catch up.",
      "The unasked sentence. That is almost always the one doing the defending.",
    ],
    axesDelta: [
      [0, -1, -1, 0],
      [-1, 0, 2, 1],
    ],
  },
  {
    id: 3,
    label: "THE DISAPPEARING PRONOUN",
    story:
      "Watch the pronouns when stakes rise. I becomes we. We becomes they. A person stepping back rarely announces it. They simply step out of the sentence.",
    question:
      "You catch someone quietly stepping back while pretending nothing changed. Act or wait?",
    options: [
      "Wait. Keep watching until the pattern finishes drawing itself.",
      "Name the shift right away so they know I caught it.",
    ],
    reactions: [
      "Patience. One line is a moment. You wait for the second before you move.",
      "You name it while it is still warm. That changes what they can pretend next.",
    ],
    axesDelta: [
      [-2, -2, 0, -1],
      [2, 2, 0, 1],
    ],
  },
  {
    id: 4,
    label: "COLLINS STREET",
    story:
      "Grown up, I sat in Melbourne boardrooms on Collins Street, paid to spot a bluff before money moved. Artificial deadlines were their favourite lever.",
    question: "Someone pushes an artificial deadline to force your hand. How do you meet it?",
    options: [
      "Ask calmly what actually happens if we miss it.",
      "Call the bluff openly and put my own walk-away line on the table.",
    ],
    reactions: [
      "One plain question, and the deadline has to explain itself in daylight.",
      "Named early, a bluff loses its chair. You would rather test the floor than walk on tiptoe.",
    ],
    axesDelta: [
      [-1, -1, 1, -1],
      [2, 2, 1, 1],
    ],
  },
  {
    id: 5,
    label: "THE WEAK SPOT",
    story:
      "I was good at it. Too good. I could find the weak spot in a thread in under a minute, and I saw what pressing it cost people who could not afford a closer on their side.",
    question: "When you see someone's weak spot clearly, what is your first instinct?",
    options: [
      "Leave it covered. It is theirs to show, not mine to pry open.",
      "Press it once. Clarity hurts less than pretending.",
    ],
    reactions: [
      "Restraint. Not every door you can open should be opened.",
      "Once, cleanly. You would rather take the truth with an edge than comfort with fog inside it.",
    ],
    axesDelta: [
      [-1, -1, 0, -2],
      [1, 1, 0, 2],
    ],
  },
  {
    id: 6,
    label: "FLINDERS LANE",
    story:
      "Now I sit in a small office above a cafe off Flinders Lane, on the side of people who cannot afford the boardroom version of me. I order a flat white I never drink. I charge one true story.",
    question: "When you put a conversation on this desk, what do you actually want from me?",
    options: [
      "Show me what they are signalling, plainly, so I can weigh it myself.",
      "Challenge my version first. Test whether I am fooling myself.",
    ],
    reactions: [
      "Plainly, then. Evidence on the table, alternatives beside it, the call stays yours.",
      "Good. I would rather be tested than trusted blindly. Bring your theory. We will quarantine it and check the text.",
    ],
    axesDelta: [
      [0, 1, -2, 0],
      [0, 0, 3, 1],
    ],
  },
  {
    id: 7,
    label: "CALIBRATING THE EDGE",
    story:
      "One door before the last. How I speak across this desk should match how you actually hear. I am calibrating, the same way I would with anyone who takes that chair.",
    question: "Do you trust a read faster when the words are measured, or when I do not spare you?",
    options: [
      "Measured words. Care with timing is a signal in itself.",
      "Do not spare me. Put the sharp part on the table straight.",
    ],
    reactions: [
      "Measured, then. Every word weighed, no theatrics.",
      "Unwrapped, then. Sharp, plain, and yours to act on.",
    ],
    axesDelta: [
      [-1, -2, 0, -2],
      [1, 2, 0, 2],
    ],
  },
  {
    id: 8,
    label: "FLOOR 38 — FLASHBACK",
    story:
      "Before the office above the cafe, there was Floor 38. A glass meeting room on Collins Street. The other side's lawyer watched me instead of the contract and said quietly: you touch your watch when you lie to yourself. She was right. I went home and quit.",
    question:
      "Someone sees all the way through you in front of the whole room. What do you do?",
    options: [
      "Thank her quietly and walk out without making a scene.",
      "Tell her she is right in front of the room and resign on the spot.",
    ],
    reactions: [
      "A quiet exit. You keep the truth and leave the stage to whoever wants it.",
      "You say it where the whole room hears. No quiet bargain, no saving face. The version that costs the most.",
    ],
    axesDelta: [
      [-2, -2, 0, -1],
      [2, 2, 1, 2],
    ],
    isGlassRoom: true,
  },
];

export function computeCadence(latenciesMs: number[]): CadenceType {
  if (!latenciesMs.length) return "measured";
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)];
  if (mid < 2500) return "rushed";
  if (mid > 9000) return "deliberate";
  return "measured";
}

export function buildCadenceNote(cadence: CadenceType): string {
  if (cadence === "rushed") {
    return "You moved fast at the doors. I noticed. I will slow the desk reveal down a touch so the evidence lands before you jump past it.";
  }
  if (cadence === "deliberate") {
    return "You took your time at every door. Deliberate. I will not rush you, and I will not pad the page either.";
  }
  return "Steady pace at the doors. Measured, not hurried. You let each line settle before you moved.";
}

export function deriveBehaviorProfile(state: UserProfileState): SamBehaviorProfile {
  const [wb, qd, tt, gb] = state.axes;
  const primaryAxis: "WATCHFUL" | "BOLD" = wb >= 0 ? "BOLD" : "WATCHFUL";
  const directAxis: "QUIET" | "DIRECT" = qd >= 0 ? "DIRECT" : "QUIET";
  const trustAxis: "TRUSTING" | "TESTING" = tt >= 0 ? "TESTING" : "TRUSTING";
  const edgeAxis: "GENTLE" | "BLUNT" = gb >= 0 ? "BLUNT" : "GENTLE";
  const cadence = computeCadence(state.latenciesMs);
  const fileTag = `FILE ${String(state.fileNumber).padStart(2, "0")} // ${primaryAxis}-${edgeAxis}`;

  // Reveal pace adapts to axis + cadence (rushed users get slightly slower reveal so lines land)
  let revealMsPerChar = primaryAxis === "BOLD" ? 13 : 21;
  if (cadence === "rushed") revealMsPerChar = 24;
  if (cadence === "deliberate") revealMsPerChar = 18;

  const lens =
    trustAxis === "TESTING"
      ? "pressure-tests your own premise against the transcript first"
      : "maps the other person's stated anchors and shifts first";

  const registerSummary =
    edgeAxis === "BLUNT"
      ? "No warm-up, plain sharp phrasing, dry understatement."
      : "Measured pacing, careful timing, zero theatrics.";

  return {
    fileTag,
    primaryAxis,
    edgeAxis,
    directAxis,
    trustAxis,
    cadence,
    cadenceNote: buildCadenceNote(cadence),
    revealMsPerChar,
    lens,
    registerSummary,
  };
}

/**
 * Anti-Barnum single-line read-back.
 * Built strictly from concrete, mutually exclusive choices across the 8 doors.
 * Opposite paths produce opposite sentences that cannot fit the same person.
 */
export function buildReadBackLine(choices: Array<0 | 1>): string {
  const c0 = choices[0] ?? 0; // silence length vs first word
  const c2 = choices[2] ?? 0; // wait vs name pronoun shift
  const c4 = choices[4] ?? 0; // leave weak spot covered vs press once
  const c5 = choices[5] ?? 0; // read them plainly vs challenge my version
  const c7 = choices[7] ?? 0; // quiet exit vs resign out loud

  const openClause =
    c0 === 1
      ? "You lock onto the first word after a silence"
      : "You count the length of the silence before anyone speaks";

  const midClause =
    c4 === 1
      ? c2 === 1
        ? "name a shift while it is still warm and press a weak spot once to end the fog"
        : "hold your move until the pattern holds, then press the weak spot once"
      : c2 === 1
        ? "call out a retreat immediately yet still refuse to pry open someone's weak spot"
        : "wait for the second signal and leave a weak spot covered even when you see it";

  const endClause =
    c7 === 1
      ? c5 === 1
        ? "and when the room sees through you, you want your own story challenged out loud on the spot."
        : "and when the room sees through you, you say it out loud and resign on the spot."
      : c5 === 1
        ? "and when the room sees through you, you take the private correction and walk out without a scene."
        : "and when the room sees through you, you keep the truth and walk out without a scene.";

  return `${openClause}, ${midClause}, ${endClause}`;
}

export function buildDeskGreeting(
  profile: SamBehaviorProfile,
  returning: boolean
): string {
  if (returning) {
    if (profile.edgeAxis === "BLUNT") {
      return "Back again. The flat white is cold, the notebook is where you left it, and I still remember how you take it: straight. Paste the thread when you are ready.";
    }
    return "Back again. The flat white is cold, the notebook is where you left it. Paste the thread when you are ready. No rush.";
  }

  if (profile.primaryAxis === "BOLD" && profile.edgeAxis === "BLUNT") {
    return "Good. No warm-up, then. Paste the conversation exactly as it happened, without tidying it. I will put the quotes and the sharp part on the table plainly. The call stays yours.";
  }
  if (profile.trustAxis === "TESTING") {
    return "Sit down. Paste the thread as it happened, and if you already have a theory about it, put it in the hunch box so I can quarantine it and test the text cleanly. The call stays yours.";
  }
  if (profile.directAxis === "DIRECT") {
    return "Sit down. Paste the thread exactly as it happened. I will show you the quotes, the alternatives, and where it turns. The call stays yours.";
  }
  return "Sit down. Whenever you are ready, paste the conversation as it happened. We will go clue by clue, keep every guess marked as a guess, and leave the decision in your hands.";
}

export function getFlatWhiteStatus(
  phase: UserProfileState["phase"],
  beat: number
): { label: string; temp: "hot" | "warm" | "faint" | "cold" } {
  if (phase === "readback" || phase === "desk" || beat >= 8) {
    return { label: "cold, crema settled, untouched", temp: "cold" };
  }
  if (beat <= 2) {
    return { label: "steaming, untouched", temp: "hot" };
  }
  if (beat <= 5) {
    return { label: "cooling, thin steam, untouched", temp: "warm" };
  }
  return { label: "nearly cold, untouched", temp: "faint" };
}

export interface SampleThread {
  id: string;
  label: string;
  targetName: string;
  contextType: "negotiation" | "interview" | "sales" | "personal" | "other";
  transcript: string;
}

export const CANON_SAMPLES: SampleThread[] = [
  {
    id: "rohan-bike",
    label: "Negotiation: Rohan (bike sale)",
    targetName: "Rohan",
    contextType: "negotiation",
    transcript: `Aarav: Hey Rohan, still selling the bike? Would you take 72k cash today?
Rohan: Price is fixed at 85k. Already getting a lot of interest.
Aarav: Got it, 85 is above my budget. Good luck with the other buyers.
Rohan: Wait, how fast can you come see it? If you close today I can do 78k.
Aarav: I can come at 6pm, but 75k is my ceiling.
Rohan: Fine, 75k if you pay cash tonight. Just please don't tell my brother, he thinks I sold it for 80.`,
  },
  {
    id: "arjun-short",
    label: "Thin thread: Arjun (6 words)",
    targetName: "Arjun",
    contextType: "personal",
    transcript: `Me: Are we still on for Saturday?
Arjun: Yeah sure, maybe. Depends on work.`,
  },
  {
    id: "kabir-interview",
    label: "Interview: Kabir (contradiction)",
    targetName: "Kabir",
    contextType: "interview",
    transcript: `Interviewer: Why fintech now?
Kabir: Honestly fintech is my passion. I have wanted to build in payments for years.
Interviewer: Your resume shows three years in edtech and you mentioned five edtech applications last month.
Kabir: Right, well, my real focus is high-growth consumer products wherever the momentum is.
Interviewer: Which fintech product do you use every day and what would you fix in it?
Kabir: I use a few of them, mostly standard banking apps, hard to pick just one without seeing their internal roadmap.`,
  },
];
