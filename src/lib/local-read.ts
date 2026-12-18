import type { SamReadResponse, ClueItem, ReadClaim } from "./validate-read";

/* Local structured read, used only when the live reading desk is not
   connected. Deterministic, quote-backed, and labelled as local in the
   UI. It never claims model accuracy: every inference is a guess with
   a low or medium label and two ordinary explanations beside it. */

type Turn = { who: string; text: string };

export function parseTurns(transcript: string): Turn[] {
  return transcript.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = line.match(/^([^:\n]{1,30}):\s*(.+)$/);
    return m ? { who: m[1].trim(), text: m[2].trim() } : { who: "", text: line };
  });
}

const SIGNALS: Array<{ re: RegExp; type: ClueItem["signal_type"]; why: string }> = [
  { re: /\d|₹|\$|%|lakh|crore|k\b/i, type: "word_choice", why: "A number on the table. Numbers are anchors; watch whether this one moves when pressed." },
  { re: /\b(today|tonight|tomorrow|deadline|urgent|asap|by friday|by monday|this week|right now)\b/i, type: "timing", why: "A clock is being set. Ask who benefits if you hurry, and what actually happens if it slips." },
  { re: /\b(but|actually|wait|however|to be honest|honestly)\b/i, type: "contradiction", why: "The sentence turns here. What follows the turn usually carries the real position." },
  { re: /\b(fixed|final|never|always|everyone|no one|impossible|must)\b/i, type: "word_choice", why: "An absolute. Absolutes are often opening positions dressed as facts; test one calmly." },
  { re: /\?/, type: "tone_shift", why: "A question back at you. Whoever asks, steers. Notice what your answer would commit you to." },
];

export function localRead(transcript: string, contextType: SamReadResponse["context_type"] = "other"): SamReadResponse {
  const turns = parseTurns(transcript);
  const speakers = new Map<string, number>();
  turns.forEach((t) => { if (t.who && !/^(you|me|i)$/i.test(t.who)) speakers.set(t.who, (speakers.get(t.who) || 0) + 1); });
  const otherName = Array.from(speakers.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  const other = turns.filter((t) => !otherName || t.who === otherName);
  const words = other.reduce((n, t) => n + t.text.split(/\s+/).length, 0);
  const sufficient = other.length >= 4 && words >= 60;

  const scored = other.map((t) => {
    const hits = SIGNALS.filter((s) => s.re.test(t.text));
    return { t, hits, score: hits.length * 2 + Math.min(t.text.length / 60, 2) };
  }).sort((a, b) => b.score - a.score);
  const picked = scored.filter((s) => s.hits.length > 0).slice(0, 4);
  const chosen = picked.length ? picked : scored.slice(0, 2);
  const clues: ClueItem[] = chosen.map((s, i) => ({
    id: `c${i + 1}`,
    quote: s.t.text,
    signal_type: s.hits[0]?.type || "word_choice",
    why_it_matters: s.hits[0]?.why || "One of the fuller lines in the thread. Read it against the lines around it.",
    confidence: s.hits.length >= 2 && sufficient ? "medium" : "low",
    is_guess: true,
  }));
  const ids = clues.map((c) => c.id);
  const conf: ReadClaim["confidence"] = clues.length >= 2 && sufficient ? "medium" : "low";
  const who = otherName || "They";
  const hasClock = clues.some((c) => c.signal_type === "timing");
  const hasNumber = clues.some((c) => /\d/.test(c.quote));

  const claim = (text: string, alts: [string, string]): ReadClaim => ({
    claim: text, alternative_explanations: alts, confidence: conf, is_guess: true, supporting_clue_ids: ids,
  });

  return {
    sam_opening: sufficient
      ? `Read locally, on this device, because my live desk is not connected yet. Still, the words are here and they say more than they meant to.`
      : `Read locally, on this device, because my live desk is not connected yet. Thin thread, so I keep my voice down and my labels low.`,
    context_type: contextType,
    baseline: {
      sufficient,
      traits: sufficient ? [
        `${who} writes about ${Math.round(words / Math.max(other.length, 1))} words a turn across ${other.length} turns.`,
        other.some((t) => t.text.includes("?")) ? "Asks questions back rather than only answering." : "Answers without asking much back.",
        hasNumber ? "Puts concrete numbers in writing." : "Keeps numbers and dates out of writing.",
      ] : [],
      caution: sufficient
        ? "Within-thread contrast only. One conversation is not a personal baseline."
        : `Sample too short for a baseline: ${other.length} turn${other.length === 1 ? "" : "s"} from ${who}. Confidence stays capped at low. More of the thread would change this read.`,
    },
    clues,
    the_read: {
      wants: [claim(
        hasClock ? `Guess: ${who} wants this settled on their clock, before you have time to compare or cool down.`
          : hasNumber ? `Guess: ${who} wants the number in the thread to become the frame you negotiate inside.`
          : `Guess: ${who} wants a yes without giving you a verifiable detail to hold.`,
        ["The deadline or number may be set by someone above them, not chosen as pressure.",
         "They may simply write the way they talk, with no strategy behind the framing."])],
      fears: [claim(
        `Guess: ${who} fears losing control of the terms if you slow down and ask for specifics.`,
        ["They may fear wasting time, theirs or yours, with nothing darker underneath.",
         "They may be juggling other threads and keeping this one short on purpose."])],
      hides: [claim(
        `Guess: what remains unclear is what happens on their side if you say no, or simply wait.`,
        ["Nothing may be hidden; the missing context may be ordinary and boring.",
         "They may not know their own next step yet, which reads like concealment but is not."])],
    },
    new_observations: clues.slice(0, 2).map((c) => ({ note: c.why_it_matters, supporting_clue_ids: [c.id] })),
    stable_patterns: [],
    next_move: {
      options: [
        { text: "Help me understand what a good outcome looks like on your side.", why: "One calm question. Their answer separates the benign explanations from the read." },
        { text: hasClock ? "I need a little time to think. What actually happens if this slips a day?" : "Can you put the key detail in writing so I can decide properly?", why: "Tests whether the pressure or vagueness is real, without accusing anyone." },
        { text: "Let me sit with this and come back to you tomorrow.", why: "Whoever can wait, holds the clock. Silence after this line is information." },
      ],
      what_not_to_say: [
        "Do not accuse them of lying or bluffing. The words rarely carry that verdict, and the accusation ends the information flow.",
        "Do not over-explain your position or fill their silences. The first word after a pause is rarely the planned one.",
      ],
    },
    safety_redactions: [],
  };
}


/* Follow-up chat on the pinned file: 2 to 4 quiet sentences, grounded
   in the pinned transcript and read. Local and deterministic until the
   live desk is connected; it never invents words that are not there. */
export function followUpReply(question: string, transcript: string, read: SamReadResponse | null, pages: string[]): string {
  const q = question.toLowerCase();
  const top = read?.clues[0];
  const pageMatch = q.match(/page\s+(\d+)/);
  if (pageMatch && pages.length) {
    const n = Math.min(Math.max(parseInt(pageMatch[1], 10), 1), pages.length);
    const snippet = pages[n - 1].replace(/\s+/g, " ").trim().slice(0, 180);
    return `Page ${n}, in their own words: "${snippet}${pages[n - 1].length > 180 ? "..." : ""}" Read that against the clue I marked first. If the two disagree, believe the plainer sentence.`;
  }
  if (/draft|write|reply with|respond|say back|two lines|2 lines|needy/.test(q)) {
    const opt = read?.next_move.options[0];
    return `Try this, two lines, no neediness in it: "${opt?.text || "Help me understand what a good outcome looks like on your side."}" Then stop. Do not add a second message explaining the first; the pause after it does the work.`;
  }
  if (/what if i|should i|send this|say this/.test(q)) {
    return `Before you send it, check it against this line of theirs: "${top?.quote || "the fullest line in the thread"}" If your reply accepts their frame without a question, you have negotiated against yourself. One calm question first, then your answer.`;
  }
  if (/lie|lying|bluff|fake|hiding/.test(q)) {
    return `Careful. Lying is the one verdict the words rarely carry, and I will not hand it to you. What the thread does show is in the marked clues; what remains unclear is listed beside them, with ordinary explanations. Test it with the calm question, not an accusation.`;
  }
  if (top) {
    return `Stay with the marked line: "${top.quote}" ${top.why_it_matters} My read is a guess with that evidence, labelled ${top.confidence}, and the ordinary explanations sit beside it in the dossier. Ask me to draft the reply when you are ready.`;
  }
  return `The thread is pinned above us, so we are looking at the same words. Point me at the line that keeps pulling you back, or ask me to draft the reply. I read words, not minds, and I will say plainly when the ground is thin.`;
}
