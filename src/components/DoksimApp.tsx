"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CANON_SAMPLES } from "@/lib/canon";
import type { SamReadResponse } from "@/lib/validate-read";
import { OFFLINE_SAMPLE_MAP, pickEarnedCaseFile, type CaseFileNote } from "@/lib/red-ink-markup";
import { ReadDossier } from "./ReadDossier";
import { CaseDrawer } from "./CaseDrawer";
import { SamMark, SAM_STATES, type SamState } from "./SamMark";

/* Sam's room, v3. One continuous thread, Sam beside you,
   evidence kept beside the conversation. He speaks first; reading a
   thread is one of his tricks, not the product. */

const ROUNDS = [
  {
    id: "rohan", sampleId: "rohan-bike", audio: "/audio/sam-blind-01.mp3",
    prompt: "One line here is a bluff. Tap it.",
    lines: [
      { id: "r1", who: "Rohan", text: "Price is fixed at 85k. Already getting a lot of interest." },
      { id: "r2", who: "You", text: "Got it, 85 is above my budget. Good luck with the other buyers." },
      { id: "r3", who: "Rohan", text: "Wait, how fast can you come see it? If you close today I can do 78k." },
    ],
    answer: "r3", innocent: "Nothing here is a bluff",
    verdict: "His fixed price dropped 7k the second you walked away. The urgency was his, not the market's.",
    alts: ["He needs cash tonight and one fast buyer beats five flaky ones.", "He priced high expecting to be negotiated down."],
    confidence: "Medium confidence, two quotes",
  },
  {
    id: "arjun", sampleId: "arjun-short", audio: "/audio/sam-blind-02.mp3",
    prompt: "Which line proves he is avoiding you?",
    lines: [
      { id: "a1", who: "You", text: "Are we still on for Saturday?" },
      { id: "a2", who: "Arjun", text: "Yeah sure, maybe. Depends on work." },
    ],
    answer: "innocent", innocent: "Neither line proves avoidance",
    verdict: "Six words prove nothing. Most people read avoidance into maybe because they were already anxious.",
    alts: ["His work shift is genuinely unpredictable.", "He replied quickly between tasks and kept it short."],
    confidence: "Low confidence, thin ground",
  },
  {
    id: "kabir", sampleId: "kabir-interview", audio: "/audio/sam-blind-03.mp3",
    prompt: "Tap the line where his story widens.",
    lines: [
      { id: "k1", who: "Kabir", text: "Honestly fintech is my passion. I have wanted to build in payments for years." },
      { id: "k2", who: "You", text: "Your resume shows three years in edtech and five edtech applications last month." },
      { id: "k3", who: "Kabir", text: "Right, well, my real focus is high-growth consumer products wherever the momentum is." },
    ],
    answer: "k3", innocent: "His story stays consistent",
    verdict: "When the resume contradicted passion, the claim widened to wherever the momentum is. Watch the widening.",
    alts: ["He is a career switcher refining his pitch under pressure.", "Standard interview nerves, reaching for a safer answer."],
    confidence: "Medium confidence, two quotes",
  },
];

type Scene = "sit" | "thread" | "review" | "report" | "brief" | "notebook" | "draft";
type Tab = "today" | "sam" | "people" | "notebook";
type Turn = { id: number; kind: "sam" | "user"; text: string };
type Report = { read: SamReadResponse; offline: boolean; note: CaseFileNote | null; label: string };
type Person = { name: string; note: string; mentions: number };

const PEOPLE_KEY = "doksim-sam-notebook-v1";
const FILES_KEY = "doksim_mono_state_v5";
/* Opening turns own ids 1 and 2, so the memory callback can find its bubble. */
let nextId = 3;
const tid = () => nextId++;

/* Runs before first paint on the client, so the opening never flashes
   without its memory callback. Falls back to useEffect during SSR. */
const useArrivalEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const SAM_STATE_LINE: Record<SamState, string> = {
  idle: "Here, watching",
  connecting: "Coming in",
  waking: "Waking up",
  working: "Working the desk",
  waiting: "Waiting on you",
  making: "Making your cards",
  milestone: "That landed",
  listening: "Listening",
  thinking: "Reading the words",
  speaking: "Speaking",
  noticing: "Noticing",
  attentive: "Attentive",
  goodbye: "Goodbye for now",
  rest: "Resting, still here",
  leaving: "Stepping away",
  away: "Stepped away",
  returning: "Coming back",
  waving: "Back, hello",
};
function SamPresence({ state }: { state: SamState }) {
  return (
    <span className="sam-presence" data-state={state} role="status" aria-label={`Sam is ${SAM_STATE_LINE[state].toLowerCase()}`}>
      <span aria-hidden="true" className="sam-presence-dot" />
      <span aria-hidden="true" className="sam-bars"><span /><span /><span /></span>
      <span className="sam-status-word">{SAM_STATE_LINE[state]}</span>
    </span>
  );
}

function maskNames(text: string, targetName: string): string {
  const speakers = new Map<string, string>();
  let out = text.replace(/^(\s*)([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,2})(\s*:)/gm, (_m, sp, name, colon) => {
    if (/^(you|me|i)$/i.test(name)) return `${sp}You${colon}`;
    if (!speakers.has(name)) speakers.set(name, `Person ${String.fromCharCode(65 + speakers.size)}`);
    return `${sp}${speakers.get(name)}${colon}`;
  });
  const name = targetName.trim();
  if (name) out = out.split(name).join("Person A");
  return out.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[email removed]")
            .replace(/(\+?\d[\d\s-]{7,}\d)/g, "[number removed]");
}

function ordinalWord(n: number): string {
  const words = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
  if (n >= 1 && n <= 10) return words[n];
  const suffixes = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (suffixes[(v - 20) % 10] || suffixes[v] || suffixes[0]);
}

/* Sam remembering, out loud. Grounded in the stored notebook only:
   the most-mentioned person, their real name and count, offered as a
   question. An empty notebook earns no callback and no fake memory. */
function memoryCallback(people: Person[]): string | null {
  const valid = people.filter((p) => p && typeof p.name === "string" && p.name.trim());
  if (!valid.length) return null;
  const person = valid.reduce((best, p) => ((p.mentions || 0) > (best.mentions || 0) ? p : best), valid[0]);
  const name = person.name.trim();
  const mentions = Math.max(1, Math.floor(person.mentions) || 1);
  if (mentions === 1) {
    return `Before we start. ${name} is still in my notebook from last time. Is today about ${name} again, or someone new?`;
  }
  return `Before we start. That is the ${ordinalWord(mentions)} time ${name} has come up here. Is today about ${name} again, or someone new?`;
}

function samReply(text: string, people: Person[]): string {
  const t = text.toLowerCase();
  const known = people.find((p) => t.includes(p.name.toLowerCase()));
  if (known) return `${known.name} again. That name keeps finding its way into this office. Show me the latest words, or tell me what changed since last time.`;
  if (/lie|lying|lied|bluff|fake|cheat/.test(t)) return "Careful. Lying is the one verdict I will not hand you, because the words rarely carry it and your certainty is doing some of the lifting. Show me the thread. We check for contradiction, together, and I will tell you plainly if it proves nothing.";
  if (/meeting|call|interview|negotiat|boss|manager/.test(t)) return "Then we prepare. Tap Brief me before a call, tell me who and what feels off, and I will deal you three cards. Walking in watching the right thing beats walking in with a speech.";
  if (/sad|anxious|worried|scared|angry|hurt|lonely|tired/.test(t)) return "Sit a moment. I am not a therapist and I will not pretend otherwise, but I notice things, and right now I notice you came here instead of sending the message you drafted. Show me the words that did this, when you are ready. No rush.";
  if (/who are you|your story|about you/.test(t)) return "Sam Bennett. I watch what people skim, I remember who keeps coming up, and I say the quiet part plainly. No face on the wall, no verdicts from thin air. Show me some words and judge me by the working.";
  if (/price|cost|pay|charge|fee/.test(t)) return "I charge one true story. That is the whole price list. The reading itself is free to try, and your words stay yours.";
  if (/hello|hi\b|hey/.test(t)) return "Hello. You have the look of someone rereading a conversation. Am I wrong? Show me the thread, or brief me before the call you are dreading.";
  return "Interesting. Say more, or better, show me. Words on the desk beat theories about words, every time. Slide the thread across, or brief me on who you are facing.";
}

/* Drafts are built from the visitor's own sentence, in three tones.
   Sam never sends anything; approval only copies the chosen draft. */
function makeDrafts(want: string): Array<{ tone: string; text: string }> {
  const core = want.trim().replace(/\s+/g, " ");
  const sentence = /[.!?]$/.test(core) ? core : `${core}.`;
  const lower = sentence.charAt(0).toLowerCase() + sentence.slice(1);
  return [
    { tone: "Calm", text: `I have been thinking about this. ${sentence} Can we talk it through properly?` },
    { tone: "Direct", text: sentence },
    { tone: "Warm", text: `No pressure either way, but ${lower} Tell me honestly what you think.` },
  ];
}

export function DoksimApp() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [scene, setScene] = useState<Scene>("sit");
  const [tab, setTab] = useState<Tab>("today");
  const [todayLine, setTodayLine] = useState("");
  const [turns, setTurns] = useState<Turn[]>([
    { id: 1, kind: "sam", text: "Sit down. Leave the door ajar if you prefer. I am Sam. I notice what everyone else skimmed." },
    { id: 2, kind: "sam", text: "So, what brought you in? Someone's words bothering you, the kind you keep rereading? A call coming you want to walk into ready? Or you do not trust me yet? Fair. Watch me work first." },
  ]);
  /* The opening stays behind a quiet skeleton until the notebook has been
     checked, so Sam never greets a returning visitor as a stranger. */
  const [arrived, setArrived] = useState(false);
  const arrivalDone = useRef(false);
  const [talk, setTalk] = useState("");
  const [composerFocus, setComposerFocus] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState("");
  const [blindOpen, setBlindOpen] = useState(false);
  const [blindIdx, setBlindIdx] = useState(0);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [playing, setPlaying] = useState(false);
  const [noticing, setNoticing] = useState(false);
  /* One-shot movements tied to real events: waking on arrival,
     working on review prep, making on cards/drafts, milestone on a
     read landing or a draft approved, goodbye on a farewell. */
  /* Sam's presence in the circle: present, walking out (leaving),
     away (empty plate), walking back in (returning), waving hello. */
  const [presence, setPresence] = useState<"present" | "leaving" | "away" | "returning" | "waving">("present");
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const presenceTimers = useRef<number[]>([]);
  const clearPresenceTimers = () => {
    presenceTimers.current.forEach((t) => window.clearTimeout(t));
    presenceTimers.current = [];
  };
  const [moment, setMoment] = useState<SamState | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const momentTimer = useRef<number | null>(null);
  const showMoment = useCallback((state: SamState, ms: number) => {
    if (presenceRef.current !== "present") return;
    setNoticing(false);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    setMoment(state);
    if (momentTimer.current) window.clearTimeout(momentTimer.current);
    momentTimer.current = window.setTimeout(() => setMoment(null), ms);
  }, []);
  /* Arrival starts in the single wake itself: no connecting
     idle-closeup first, and only the waking clip's first stretch
     plays (the clip stretches again near 3.5s, which read live as
     waking up twice). Then idle close-up loops, sustained. */
  const [arrival, setArrival] = useState<SamState>("waking");
  const arrivalRef = useRef(arrival);
  arrivalRef.current = arrival;
  /* Typing or focusing the composer calls Sam back: he walks into
     the frame, waves, then listens. Only from away/leaving. */
  const callSamBack = useCallback(() => {
    if (presenceRef.current !== "away" && presenceRef.current !== "leaving") return;
    clearPresenceTimers();
    setPresence("returning");
    /* Walk-return clip: 2.4s walking in, then the wave to 4.7s. */
    presenceTimers.current.push(window.setTimeout(() => setPresence("waving"), 2600));
    /* Wave held in full, then smooth zoom to listening. */
    presenceTimers.current.push(window.setTimeout(() => setPresence("present"), 5300));
  }, []);
  const [showMovements, setShowMovements] = useState(false);
  /* Sam perks up only when Sam actually marks something:
     a blind-round line picked, or a read landing on the desk. */
  const perkUp = useCallback(() => {
    if (presenceRef.current !== "present") return;
    setMoment(null);
    if (momentTimer.current) window.clearTimeout(momentTimer.current);
    setNoticing(true);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    /* Milestone clip runs 5s; never cut it mid-movement. */
    noticeTimer.current = window.setTimeout(() => setNoticing(false), 5000);
  }, []);
  const momentRef = useRef(moment);
  momentRef.current = moment;
  const noticingRef = useRef(noticing);
  noticingRef.current = noticing;
  /* One-shot movement that cannot play even after SamMark's
     watchdog recovery advances here instead of freezing: leaving
     lands away (plain circle), returning cuts to the wave, the
     wave cuts to present/listening, a moment or noticing clears,
     waking settles to idle. Idempotent against current state, so
     the hidden twin mark can never double-advance him. */
  const handleSamStuck = useCallback((state: SamState) => {
    if (state === "leaving" && presenceRef.current === "leaving") {
      clearPresenceTimers();
      setPresence("away");
    } else if (state === "returning" && presenceRef.current === "returning") {
      clearPresenceTimers();
      setPresence("waving");
      presenceTimers.current.push(window.setTimeout(() => setPresence("present"), 2700));
    } else if (state === "waving" && presenceRef.current === "waving") {
      clearPresenceTimers();
      setPresence("present");
    } else if (state === "noticing" && noticingRef.current) {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
      setNoticing(false);
    } else if (momentRef.current === state) {
      if (momentTimer.current) window.clearTimeout(momentTimer.current);
      setMoment(null);
    } else if (state === "waking") {
      setArrival((a) => (a === "waking" ? "idle" : a));
    }
  }, []);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioWatchdog = useRef<number | null>(null);
  const mainRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const [people, setPeople] = useState<Person[]>([]);
  const [personName, setPersonName] = useState("");
  const [personNote, setPersonNote] = useState("");

  const [briefWho, setBriefWho] = useState("");
  const [briefOff, setBriefOff] = useState("");
  const [briefWhen, setBriefWhen] = useState("");
  const [briefDone, setBriefDone] = useState(false);
  const [flipped, setFlipped] = useState<Record<number, boolean>>({});

  const [draftWho, setDraftWho] = useState("");
  const [draftWant, setDraftWant] = useState("");
  const [drafts, setDrafts] = useState<Array<{ tone: string; text: string }>>([]);
  const [approvedDraft, setApprovedDraft] = useState<number | null>(null);
  const [draftNotice, setDraftNotice] = useState("");

  const [composer, setComposer] = useState("");
  const [shotName, setShotName] = useState("");
  const [reviewLines, setReviewLines] = useState<Array<{ text: string; keep: boolean }>>([]);
  const [mask, setMask] = useState(false);
  const [targetName, setTargetName] = useState("");
  const [contextType, setContextType] = useState<"negotiation" | "interview" | "sales" | "personal" | "other">("personal");
  const [userHunch, setUserHunch] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [isReading, setIsReading] = useState(false);
  const [notice, setNotice] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [highlighted, setHighlighted] = useState<string[]>([]);
  const [activeClue, setActiveClue] = useState<string | null>(null);

  const [unlockedFiles, setUnlockedFiles] = useState<string[]>(["collins-street"]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerFileId, setDrawerFileId] = useState<string | null>(null);

  useArrivalEffect(() => {
    /* Once only, even under StrictMode's double-invoked effects. */
    if (arrivalDone.current) return;
    arrivalDone.current = true;
    const t = document.documentElement.getAttribute("data-theme");
    if (t === "dark" || t === "light") setTheme(t);
    setTodayLine(new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }));
    let loadedPeople: Person[] = [];
    try {
      const raw = window.localStorage.getItem(FILES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { unlockedFiles?: string[] };
        if (Array.isArray(parsed.unlockedFiles) && parsed.unlockedFiles.length) setUnlockedFiles(parsed.unlockedFiles);
      }
      const nb = window.localStorage.getItem(PEOPLE_KEY);
      if (nb) {
        const parsed = JSON.parse(nb) as Person[];
        if (Array.isArray(parsed)) loadedPeople = parsed.filter((p) => p && p.name);
      }
    } catch { /* fresh office is fine */ }
    if (loadedPeople.length) setPeople(loadedPeople);
    const callback = memoryCallback(loadedPeople);
    if (callback) {
      setTurns((prev) => {
        /* Only onto the untouched opening, and never twice. */
        if (prev.length !== 2 || prev[0].text.includes("Before we start.")) return prev;
        return [{ ...prev[0], text: `${prev[0].text}\n\n${callback}` }, prev[1]];
      });
    }
    setArrived(true);
    if (new URLSearchParams(window.location.search).has("movements")) setShowMovements(true);
    /* One wake, first stretch only, settle to idle at 2.7s.
       No cleanup clearing: StrictMode's double-invoked effect
       runs cleanup then re-runs into the arrivalDone guard, so
       clearing here would kill the settle timer for good. */
    window.setTimeout(() => setArrival((a) => (a === "waking" ? "idle" : a)), 2700);
  }, []);
  /* Idle vision: after 25s of real inactivity Sam walks out of the
     circle and the plate sits empty. Never while he is speaking,
     reading, mid-moment, or while the visitor is typing. Pointer
     movement alone does not hold him; typing/focus calls him back
     through callSamBack. A ?away=1 preview starts him away so the
     return can be checked without waiting. */
  const busyRef = useRef(false);
  busyRef.current = playing || isReading || Boolean(moment) || noticing ||
    composerFocus || Boolean(talk.trim()) || Boolean(composer.trim()) ||
    scene === "review" || drawerOpen || blindOpen;
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("away")) setPresence("away");
    /* 25s counts only continuous present-and-idle time: arrival,
       waking, listening, typing, focus and any pointer/key activity
       reset it. Sam never steps away 8s after landing. */
    let idleSince = Date.now();
    const touch = () => { idleSince = Date.now(); };
    const events = ["pointerdown", "pointermove", "keydown", "focusin", "input", "touchstart", "wheel"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }));
    const tick = window.setInterval(() => {
      const eligible = presenceRef.current === "present" &&
        arrivalRef.current === "idle" && !busyRef.current;
      if (!eligible) { idleSince = Date.now(); return; }
      if (Date.now() - idleSince > 25000) {
        clearPresenceTimers();
        setMoment(null); setNoticing(false);
        if (momentTimer.current) window.clearTimeout(momentTimer.current);
        if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
        setPresence("leaving");
        /* Walk-away clip runs 4.4s: stand, turn, stride out. */
        presenceTimers.current.push(window.setTimeout(() => {
          if (presenceRef.current === "leaving") setPresence("away");
        }, 4400));
      }
    }, 1000);
    return () => {
      window.clearInterval(tick);
      events.forEach((e) => window.removeEventListener(e, touch));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const savePeople = (next: Person[]) => {
    setPeople(next);
    try { window.localStorage.setItem(PEOPLE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };
  const rememberPerson = useCallback((name: string, note: string) => {
    const clean = name.trim();
    if (!clean) return;
    setPeople((prev) => {
      const found = prev.find((p) => p.name.toLowerCase() === clean.toLowerCase());
      const next = found
        ? prev.map((p) => p === found ? { ...p, mentions: p.mentions + 1, note: note.trim() || p.note } : p)
        : [{ name: clean, note: note.trim(), mentions: 1 }, ...prev];
      try { window.localStorage.setItem(PEOPLE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const mouthRaf = useRef<number | null>(null);
  const stopMouth = useCallback(() => {
    if (mouthRaf.current) cancelAnimationFrame(mouthRaf.current);
    mouthRaf.current = null;
    window.dispatchEvent(new CustomEvent("sam-mouth", { detail: { open: false } }));
  }, []);
  const stopAudio = useCallback(() => {
    if (audioWatchdog.current) { window.clearInterval(audioWatchdog.current); audioWatchdog.current = null; }
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
    stopMouth();
    setPlaying(false);
  }, [stopMouth]);
  const playClip = useCallback((src: string) => {
    stopAudio();
    const audio = new Audio(src);
    audioRef.current = audio;
    /* Mouth opens on real voiced amplitude, closes on pauses.
       Hysteresis stops flicker between syllables. */
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaElementSource(audio).connect(analyser);
      analyser.connect(ctx.destination);
      const data = new Uint8Array(analyser.fftSize);
      let open = false;
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / data.length);
        const next = open ? rms > 0.035 : rms > 0.07;
        if (next !== open) {
          open = next;
          window.dispatchEvent(new CustomEvent("sam-mouth", { detail: { open } }));
        }
        mouthRaf.current = requestAnimationFrame(tick);
      };
      audio.onplay = () => { setPlaying(true); ctx.resume().catch(() => {}); tick(); };
    } catch {
      audio.onplay = () => setPlaying(true);
    }
    audio.onended = () => { stopMouth(); setPlaying(false); };
    audio.onpause = () => { stopMouth(); setPlaying(false); };
    /* A voice clip that errors or stalls must not leave Sam on
       the speaking plate with a frozen mouth. */
    audio.onerror = () => { if (audioRef.current === audio) stopAudio(); };
    let lastAudioTime = -1;
    let lastAudioProgress = Date.now();
    if (audioWatchdog.current) window.clearInterval(audioWatchdog.current);
    audioWatchdog.current = window.setInterval(() => {
      if (audioRef.current !== audio) return;
      if (audio.paused || audio.ended) { lastAudioProgress = Date.now(); return; }
      if (Math.abs(audio.currentTime - lastAudioTime) > 0.01) {
        lastAudioTime = audio.currentTime;
        lastAudioProgress = Date.now();
      } else if (Date.now() - lastAudioProgress > 4000) {
        stopAudio();
      }
    }, 1000);
    audio.play().catch(() => setPlaying(false));
  }, [stopAudio, stopMouth]);
  useEffect(() => () => stopAudio(), [stopAudio]);

  const toggleTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try { window.localStorage.setItem("doksim-theme", next); } catch { /* ignore */ }
  };
  const unlockFile = useCallback((fileId: string) => {
    setUnlockedFiles((prev) => {
      if (prev.includes(fileId)) return prev;
      const next = [...prev, fileId];
      try { window.localStorage.setItem(FILES_KEY, JSON.stringify({ unlockedFiles: next })); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const scrollTop = () => mainRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  const say = (userText: string, samText: string) =>
    setTurns((t) => [...t, { id: tid(), kind: "user", text: userText }, { id: tid(), kind: "sam", text: samText }]);
  const goScene = (s: Scene) => { setScene(s); scrollTop(); };
  const goTab = (next: Tab) => {
    setTab(next);
    if (next === "people" || next === "notebook") goScene("notebook");
    else goScene("sit");
    if (next === "sam") window.setTimeout(() => composerRef.current?.focus(), 60);
  };

  const chooseThread = () => {
    say("Someone's words are bothering me.", "Then slide them across the desk. Exactly as they arrived, no tidying. I read words, not reputations, and nothing leaves this room until you have reviewed every line.");
    setTab("sam"); goScene("thread");
  };
  const chooseTalk = () => {
    say("Talk it through.", "Good. No forms. Tell me who, and what keeps nagging at you. One honest line is enough to start, and I will ask the next question.");
    setTab("sam"); goScene("sit");
    window.setTimeout(() => composerRef.current?.focus(), 60);
  };
  const chooseDraft = () => {
    say("Draft it with me.", "Then we write it together. Tell me who it is for and the one true thing you need to say. I will lay out three tones. You approve, you send. I never send anything.");
    setTab("sam"); goScene("draft");
  };
  const chooseBrief = () => {
    say("Brief me before a call.", "Good instinct. Two lines is all I need: who you are facing, and what feels off. I deal the cards, you keep the call.");
    setTab("sam"); goScene("brief");
  };
  const chooseWatch = () => {
    say("Watch you work first.", "Sceptic. My favourite kind of visitor. Three threads, one bluff hiding in plain sight. Tap the line. I will show my working either way.");
    setBlindOpen(true);
    setTab("sam"); goScene("sit");
  };

  const sendTalk = (e: React.FormEvent) => {
    e.preventDefault();
    const text = talk.trim();
    if (!text) return;
    setTalk("");
    const lines = text.split("\n").filter((l) => l.trim());
    if (lines.length >= 3 || /^[^:\n]{1,30}:/m.test(text)) {
      setComposer(text);
      say("Here, read this.", "Across the desk it goes. Review it first, strike anything you do not want me to see, then I read.");
      setReviewLines(lines.map((l) => ({ text: l, keep: true })));
      goScene("review");
      return;
    }
    if (/\b(bye|goodbye|see you|good night|gtg)\b/i.test(text)) showMoment("goodbye", 5000);
    say(text, samReply(text, people));
  };

  const submitBrief = () => {
    if (!briefWho.trim()) { setNotice("Sam needs a name, or at least a role. Who are you facing?"); return; }
    setNotice("");
    const returning = people.some((p) => p.name.toLowerCase() === briefWho.trim().toLowerCase());
    rememberPerson(briefWho, briefOff);
    setFlipped({});
    setBriefDone(true);
    showMoment("making", 5000);
    say(`Brief me on ${briefWho.trim()}.`,
      returning
        ? `${briefWho.trim()} again. Second time in my notebook, which means the first meeting left a mark. Cards are on the desk. Flip any of them for the innocent reading.`
        : `Noted, and written in the notebook. Cards are on the desk, ${briefWho.trim()}${briefWhen.trim() ? `, ${briefWhen.trim()}` : ""}. Flip any card for the innocent reading. I prepare you to watch, not to trap.`);
  };

  const briefCards = [
    {
      title: "Who holds the clock",
      front: briefOff.trim()
        ? `You said it feels off: "${briefOff.trim()}". Whoever can wait longer holds the clock. If ${briefWho.trim() || "they"} set the deadline, ask what actually happens if it slips. Artificial urgency explains itself when questioned calmly.`
        : `Whoever can wait longer holds the clock. If ${briefWho.trim() || "they"} set the deadline, ask what actually happens if it slips. Artificial urgency explains itself when questioned calmly.`,
      back: "Innocent version: the deadline is real, set by someone above them, and they are as trapped by it as you are. Watch whether they relax when you ask.",
    },
    {
      title: "Don't say",
      front: "Do not accuse, do not over-explain, and do not fill their silences. The first word after a pause is rarely the planned one. Let the pause finish drawing itself.",
      back: "Innocent version: some people think out loud and silence means processing, not pressure. Judge by what changes after the pause, not the pause itself.",
    },
    {
      title: "Your one question",
      front: `"Help me understand what a good outcome looks like on your side." One calm question, then stop talking. Anchors, pronouns, and widening claims all surface in the answer.`,
      back: "Innocent version: they answer plainly and specifically. Believe plain specificity. It is the rarest tell of all, and it points the other way.",
    },
  ];

  const submitDraft = () => {
    if (!draftWant.trim()) { setDraftNotice("Give Sam the one true thing first. Rough is fine, he tidies tones, not truths."); return; }
    setDraftNotice("");
    setApprovedDraft(null);
    setDrafts(makeDrafts(draftWant));
    showMoment("making", 5000);
    if (draftWho.trim()) rememberPerson(draftWho, "Draft written in the office.");
    say(`Draft it${draftWho.trim() ? ` for ${draftWho.trim()}` : ""}.`,
      "Three tones, all built from your own sentence. Read them out loud in your head. The one that sounds like you on a calm day is usually the right one. Approve it and it is yours to copy. I never send.");
  };
  const approveDraft = async (i: number) => {
    setApprovedDraft(i);
    showMoment("milestone", 5000);
    try {
      await navigator.clipboard.writeText(drafts[i].text);
      setDraftNotice("Approved and copied. Sending it, or not, stays entirely yours.");
    } catch {
      setDraftNotice("Approved. Copying was blocked by the browser, so select the words and copy them by hand.");
    }
  };

  const startReview = () => {
    const text = composer.trim();
    if (!text) { setNotice("The desk is empty. Paste the words first, exactly as they arrived."); return; }
    setReviewLines(text.split("\n").filter((l) => l.trim()).map((l) => ({ text: l, keep: true })));
    setMask(false); setNotice("");
    showMoment("working", 5000);
    goScene("review");
  };
  const reviewedText = () => {
    const kept = reviewLines.filter((l) => l.keep).map((l) => l.text).join("\n").trim();
    return mask ? maskNames(kept, targetName) : kept;
  };
  const openReport = (rep: Report, samLine: string) => {
    showMoment("milestone", 5000);
    setReport(rep);
    say("What do you see, Sam?", samLine);
    goScene("report");
  };
  const showSample = (sampleId: string) => {
    const found = CANON_SAMPLES.find((s) => s.id === sampleId) || CANON_SAMPLES[0];
    const read = OFFLINE_SAMPLE_MAP[found.id] || OFFLINE_SAMPLE_MAP["rohan-bike"];
    const note = pickEarnedCaseFile(read, found.contextType, false);
    unlockFile(note.id);
    openReport({ read, offline: true, note, label: found.label },
      "A thread from my drawer, read in full. Every claim points at exact words. Flip to the innocent view before you judge anyone, including me.");
  };
  const submitRead = async () => {
    const transcript = reviewedText();
    if (!transcript || isReading) return;
    setIsReading(true); setNotice("");
    try {
      const res = await fetch("/api/read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transcript, targetName: mask ? "" : targetName, contextType, userHunch,
          register: { primaryAxis: "BOLD", edgeAxis: "BLUNT", directAxis: "DIRECT", trustAxis: userHunch.trim() ? "TESTING" : "TRUSTING" },
        }),
      });
      const data = (await res.json()) as { read?: SamReadResponse; message?: string };
      if (!res.ok || !data.read) {
        setNotice(data.message && /not connected|GROQ|environment/i.test(data.message)
          ? "My reading desk is not connected on this preview yet, so I will not fake a read. Your reviewed words are untouched. Ask me to show a sample from the drawer instead."
          : "That read did not come through cleanly. Your reviewed words are untouched. Try once more.");
      } else {
        const note = pickEarnedCaseFile(data.read, contextType, Boolean(userHunch.trim()));
        unlockFile(note.id);
        if (targetName.trim() && !mask) rememberPerson(targetName, "Thread read in the office.");
        setComposer("");
        openReport({ read: data.read, offline: false, note, label: targetName && !mask ? targetName : "Pasted thread" },
          "Here is what the words support, and what they do not. Wants, what remains unclear, the ordinary explanations beside every dark one, and one calm question for your next move. The call stays yours.");
      }
    } catch {
      setNotice("That read did not come through cleanly. Your reviewed words are untouched. Try once more.");
    } finally { setIsReading(false); }
  };

  const r = ROUNDS[blindIdx];
  const pick = picks[r.id] || null;
  /* Honest presence: each state is a real event, never decoration. */
  const samState: SamState = presence !== "present" ? presence
    : playing ? "speaking"
    : isReading ? "thinking"
    : moment ? moment
    : noticing ? "noticing"
    : (composerFocus || talk.trim() || composer.trim()) ? "listening"
    : scene === "review" ? "waiting"
    : arrival;
  /* The open loop comes from the notebook only. Empty notebook, no loop
     invented, and Sam says so plainly. */
  const loopPerson = people.length
    ? people.reduce((best, p) => ((p.mentions || 0) > (best.mentions || 0) ? p : best), people[0])
    : null;

  const blindCard = (
    <section aria-label="Watch Sam work" className="border border-hairline bg-surface rounded-[30px] shadow-[var(--shadow-soft)] overflow-hidden scene-enter">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-hairline">
        <span className="eyebrow">Sam showing off · {blindIdx + 1} of 3</span>
        <button type="button" className="btn-quiet !py-1 whitespace-nowrap" onClick={() => (playing ? stopAudio() : playClip(r.audio))}>
          {playing ? "Pause" : "Hear this round"}
        </button>
      </div>
      <p className="px-4 pt-3 font-serif text-[16px] font-semibold">{r.prompt}</p>
      <div className="p-3 space-y-2" role="group" aria-label="Choose the line">
        {r.lines.map((ln) => {
          const picked = pick === ln.id;
          const isAnswer = pick !== null && r.answer === ln.id;
          return (
            <button key={ln.id} type="button" disabled={pick !== null} onClick={() => { perkUp(); setPicks((p) => ({ ...p, [r.id]: ln.id })); }} aria-pressed={picked}
              className={`soft-lift w-full text-left px-4 py-3 border rounded-[20px] transition-all duration-300 disabled:cursor-default ${
                isAnswer ? "border-accent bg-accent-tint" : picked ? "border-border-strong bg-surface-muted" : "border-hairline bg-paper hover:border-ink-muted active:bg-surface-muted"}`}>
              <span className="block text-[10px] font-semibold uppercase tracking-[0.1em] text-ink-muted">{ln.who}</span>
              <span className="block mt-0.5 text-[13.5px] leading-snug">{ln.text}</span>
              {pick !== null && (picked || isAnswer) && (
                <span className="block mt-1 text-[10px] font-semibold uppercase tracking-[0.1em] text-accent">
                  {picked && isAnswer ? "Your call, and Sam's" : picked ? "Your call" : "Sam's line"}
                </span>
              )}
            </button>
          );
        })}
        {pick === null && (
          <button type="button" onClick={() => { perkUp(); setPicks((p) => ({ ...p, [r.id]: "innocent" })); }}
            className="soft-lift w-full text-left px-4 py-3 border border-dashed border-hairline rounded-[20px] text-[13px] text-ink-secondary hover:border-ink-muted active:bg-surface-muted transition-all duration-300">
            {r.innocent}
          </button>
        )}
      </div>
      {pick !== null && (
        <div className="px-4 pb-4 scene-enter">
          <p className="font-serif text-[14.5px] leading-relaxed">{pick === r.answer ? "Good eye. " : "Not quite. Watch again. "}{r.verdict}</p>
          <p className="mt-1.5 text-[12.5px] text-ink-secondary">Ordinary explanations: {r.alts[0]} {r.alts[1]}</p>
          <p className="mt-1 text-[12px] text-ink-muted">{r.confidence}. A read is a guess with evidence, not a verdict.</p>
          <div className="flex flex-wrap gap-2 mt-3">
            {blindIdx < ROUNDS.length - 1 ? (
              <button type="button" className="btn-secondary !py-2 !text-[13px]" onClick={() => setBlindIdx(blindIdx + 1)}>Next thread</button>
            ) : (
              <button type="button" className="btn-primary !py-2 !text-[13px]" onClick={chooseThread}>Now show me yours</button>
            )}
            <button type="button" className="btn-quiet !py-2" onClick={() => showSample(r.sampleId)}>Full read of this thread</button>
          </div>
        </div>
      )}
    </section>
  );

  /* Three quiet doors, in the visitor's own words, woven into the thread
     rather than pinned up as a menu. */
  const replyClass =
    "min-h-[40px] sm:min-h-[42px] max-w-full text-center sm:text-left text-[11.5px] sm:text-[13px] leading-[1.2] sm:leading-snug text-ink-secondary bg-surface border border-dashed border-hairline rounded-[20px] rounded-tr-[8px] px-2.5 sm:px-4 py-1.5 sm:py-2 transition-colors duration-300 hover:border-accent hover:text-ink hover:bg-accent-tint active:bg-surface-muted";
  const doors = (
    <div className="grid grid-cols-3 gap-1.5 [&>button]:w-full sm:flex sm:flex-col sm:items-end sm:[&>button]:w-auto" role="group" aria-label="Reply to Sam">
      <button type="button" className={replyClass} onClick={chooseThread}>Show him a thread.</button>
      <button type="button" className={replyClass} onClick={chooseTalk}>Talk it through.</button>
      <button type="button" className={replyClass} onClick={chooseDraft}>Draft it with Sam.</button>
    </div>
  );

  const talkComposer = (id: string, placeholder: string) => (
    <form onSubmit={sendTalk} className="composer-shell border border-hairline bg-surface p-1.5 sm:p-2">
      <div className="flex items-end gap-1.5 sm:gap-2">
        <label className="btn-quiet shrink-0 min-h-[48px] cursor-pointer !px-2.5 sm:!px-3" aria-label="Attach a screenshot for Sam">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M21 12.5l-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8L13 5a3.7 3.7 0 0 1 5.2 5.2l-8.2 8.2a1.85 1.85 0 0 1-2.6-2.6L14.5 8.7" /></svg>
          <span className="hidden sm:inline">Attach</span>
          <input type="file" accept="image/*" className="sr-only" aria-label="Drop a screenshot for Sam"
            onChange={(e) => { setShotName(e.target.files?.[0]?.name || ""); goScene("thread"); }} />
        </label>
        <label className="sr-only" htmlFor={id}>Talk to Sam</label>
        <textarea id={id} ref={id === "talk-sam" ? composerRef : undefined} rows={2} value={talk} onChange={(e) => { setTalk(e.target.value); callSamBack(); }}
          onFocus={() => { setComposerFocus(true); callSamBack(); }} onBlur={() => setComposerFocus(false)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) sendTalk(e); }}
          placeholder={placeholder}
          className="field composer-input flex-1 resize-none max-h-[140px] min-h-[52px] !py-2 !px-2.5 sm:!px-4 !text-[14px] sm:!text-[15px] !leading-[1.4]" />
        <button type="button" className="btn-quiet shrink-0 min-h-[48px] !px-2.5 sm:!px-3" aria-label="Voice, not wired yet"
          onClick={() => setVoiceNotice("Voice is not wired yet, and Sam will not fake it. Hear Sam plays his recorded opening. Typing works, and pasting a thread works best.")}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
          <span className="hidden sm:inline">Voice</span>
        </button>
        <button type="submit" className="btn-primary shrink-0 min-h-[48px] !px-4 sm:!px-[22px]">Say it</button>
      </div>
      <p className="composer-status px-2 pt-1 !text-[10px] sm:!text-[11px] !tracking-[0.01em] sm:!tracking-[0.06em]" role="status">
        {voiceNotice || (samState === "away" ? "Sam stepped away. Type and he walks back in." : samState === "listening" ? "Sam is listening. Ctrl+Enter to send." : "Sam reads words you show him. Never faces, never minds.")}
      </p>
    </form>
  );

  /* Today: Sam already mid-thought. The open loop is real or absent. */
  const todayCard = (
    <section aria-label="Today with Sam" className="today-inset px-3 py-3 sm:p-4">
      <div className="flex flex-col items-center text-center gap-2.5 sm:gap-3.5 lg:flex-row lg:items-start lg:text-left">
        {/* Mobile's one Sam presence. Desktop already has the rail hero,
            so repeating him here only adds noise. */}
        <span className="shrink-0 lg:hidden">
          <SamMark size={68} state={samState} label="Sam Bennett, present" onPlaybackStuck={handleSamStuck} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="eyebrow">Today{todayLine ? ` · ${todayLine}` : ""}</p>
          <p className="today-headline font-serif text-[16.5px] sm:text-[20px] leading-[1.3] sm:leading-snug mt-0.5">
            {loopPerson
              ? `One loop still open: ${loopPerson.name}. You never told me how it landed.`
              : "No open loops yet. That changes the moment you tell me who keeps showing up."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 mt-2">
        <span className="status-pill !px-2 sm:!px-[10px] !tracking-[0.06em] sm:!tracking-[0.1em]">{SAM_STATE_LINE[samState]}</span>
        <span className="source-chip flex-1 basis-[170px] sm:flex-none sm:basis-auto !text-[9.5px] sm:!text-[11px] !px-2.5 sm:!px-[10px]">
          {loopPerson ? `Source: your notebook, this device · ${loopPerson.name} mentioned ${loopPerson.mentions} ${loopPerson.mentions === 1 ? "time" : "times"}` : "Source: nothing remembered yet, and Sam invents nothing"}
        </span>
      </div>
      <div className="today-actions flex flex-wrap gap-1 mt-2 pt-1.5 sm:mt-2.5 sm:pt-2 border-t border-hairline">
        <button type="button" className="btn-quiet !py-1 !px-2.5 sm:!px-3.5 !text-[12.5px] sm:!text-[13px] lg:hidden" onClick={() => (playing ? stopAudio() : playClip("/audio/sam-opening.mp3"))}>
          {playing ? "Pause Sam" : "Hear Sam"}
        </button>
        <button type="button" className="btn-quiet !py-1 !px-2.5 sm:!px-3.5 !text-[12.5px] sm:!text-[13px]" onClick={chooseBrief}>Brief me before a call</button>
        <button type="button" className="btn-quiet !py-1 !px-2.5 sm:!px-3.5 !text-[12.5px] sm:!text-[13px]" onClick={chooseWatch}>Watch Sam work</button>
        <button type="button" className="btn-quiet !py-1 !px-2.5 sm:!px-3.5 !text-[12.5px] sm:!text-[13px]" onClick={() => { setDrawerFileId(null); setDrawerOpen(true); }}>Case drawer</button>
      </div>
    </section>
  );

  /* Right pane on desktop: the artifact beside the conversation.
     Evidence when there is a read, people when there is not. */
  const artifactPane = (
    <aside aria-label={report ? "Evidence beside the conversation" : "People Sam remembers"}
      className={`zone-reference min-w-0 lg:sticky lg:top-[76px] ${scene === "notebook" ? "hidden lg:block" : "block"}`}>
      <div className="flex items-baseline justify-between gap-3 px-1 pb-3 border-b border-hairline">
        <p className="font-serif font-semibold text-[17px] leading-tight">On Sam&rsquo;s desk</p>
        <p className="journal-margin">reference</p>
      </div>
      {report ? (
        <section className="reference-section scene-enter">
          <div className="flex flex-wrap items-center gap-2">
            <p className="eyebrow">Evidence</p>
            <span className="status-pill">{report.offline ? "Sample read" : "Live read"}</span>
          </div>
          <p className="font-serif text-[17px] leading-snug mt-2">{report.label}</p>
          <p className="mt-1.5"><span className="source-chip">Source: the exact words you showed Sam</span></p>
          <ul className="mt-3 space-y-3">
            {report.read.clues.slice(0, 4).map((clue) => (
              <li key={clue.id} className="border-t border-hairline pt-2.5">
                <p className="text-[13.5px] leading-relaxed"><span className="evidence-quote">&ldquo;{clue.quote}&rdquo;</span></p>
                <p className="journal-margin mt-1.5">{clue.signal_type.replace(/_/g, " ")} · {clue.confidence} confidence{clue.is_guess ? " · a guess" : ""}</p>
                <details className="trust-disclosure mt-1">
                  <summary>Why Sam marked it</summary>
                  <p className="text-[12.5px] text-ink-secondary leading-relaxed mt-1">{clue.why_it_matters}</p>
                </details>
              </li>
            ))}
          </ul>
          <p className="font-serif italic text-[14px] text-ink-secondary mt-3.5 pt-3 border-t border-hairline">
            A read, not a verdict. Labels in words, never percentages, and the ordinary explanation always gets its say.
          </p>
        </section>
      ) : (
        <section className="reference-section scene-enter">
          <div className="flex flex-wrap items-center gap-2">
            <p className="eyebrow">People notebook</p>
            <span className="status-pill">{people.length ? `${people.length} remembered` : "Blank page"}</span>
          </div>
          {people.length === 0 ? (
            <p className="font-serif text-[15px] leading-relaxed mt-2.5">
              Nobody written down yet. Mention someone twice and Sam starts noticing the pattern, as a question, never a verdict.
            </p>
          ) : (
            <ul className="mt-2">
              {people.slice(0, 5).map((p) => (
                <li key={p.name} className="journal-entry py-2.5">
                  <p className="font-serif text-[16px] leading-tight">{p.name}</p>
                  <p className="journal-margin mt-0.5">mentioned {p.mentions} {p.mentions === 1 ? "time" : "times"}</p>
                  {p.note && <p className="font-serif italic text-[13.5px] text-ink-secondary leading-snug mt-0.5">{p.note}</p>}
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2.5"><span className="source-chip">Source: this device only · deletable in one tap</span></p>
          <button type="button" className="btn-quiet !px-0 !py-1.5 mt-1" onClick={() => goTab("notebook")}>Open the notebook</button>
        </section>
      )}

      <section aria-label="One question from Sam" className="reference-section scene-enter">
        <p className="eyebrow">One question</p>
        <p className="font-serif text-[16px] leading-snug mt-1.5">
          {report
            ? "Before you act on this read: what would change it?"
            : loopPerson
              ? `Is today about ${loopPerson.name} again, or someone new?`
              : "Who is the conversation you keep rereading?"}
        </p>
        <div className="flex flex-wrap gap-1.5 mt-3">
          {report ? (
            <>
              <button type="button" className={replyClass} onClick={() => say("A reply from them would change it.", "Exactly. One new message outweighs a page of my reading. Bring it when it lands, and we check what actually moved.")}>Their next reply.</button>
              <button type="button" className={replyClass} onClick={() => say("Nothing would change it.", "Careful. That is certainty talking, and certainty is where bad reads are born. Sit with the innocent version once more before you act.")}>Nothing would.</button>
            </>
          ) : (
            <>
              <button type="button" className={replyClass} onClick={chooseThread}>Show him the thread.</button>
              <button type="button" className={replyClass} onClick={chooseTalk}>Just talk first.</button>
            </>
          )}
        </div>
        <details className="trust-disclosure mt-3.5">
          <summary>How Sam reads, honestly</summary>
          <p className="text-[12.5px] text-ink-secondary leading-relaxed mt-1.5">
            Words and situations you show him, nothing else. No faces, no voices, no lie detection.
            Every claim points at exact quotes, carries a word label instead of a percentage, and sits
            beside its ordinary explanation. Your hunch is quarantined as a theory, never used as evidence.
          </p>
        </details>
      </section>
    </aside>
  );

  const railNav: Array<{ id: Tab; label: string; hint: string }> = [
    { id: "today", label: "Today", hint: "open loops" },
    { id: "sam", label: "Sam", hint: "the thread" },
    { id: "people", label: "People", hint: people.length ? `${people.length} remembered` : "nobody yet" },
    { id: "notebook", label: "Notebook", hint: "on this device" },
  ];

  return (
    <div className="min-h-[100dvh] bg-paper text-ink">
      <header className="sticky top-0 z-30 bg-paper/95 border-b border-hairline">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-5 h-11 sm:h-14 flex items-center gap-2.5">
          <h1 className="font-serif font-bold text-[19px] tracking-tight">Doksim</h1>
          <span className="hidden sm:inline text-[12.5px] text-ink-muted">Sam Bennett is in</span>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" className="btn-quiet !px-3" aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`} onClick={toggleTheme}>
              {theme === "light" ? "Dark" : "Light"}
            </button>
          </div>
        </div>
      </header>

      <div ref={mainRef} className="layout-shell max-w-[1440px] mx-auto px-3 sm:px-5 pt-3 pb-28 lg:pt-5 lg:pb-6 grid gap-4 lg:gap-6 lg:grid-cols-[248px_minmax(0,1fr)_348px] items-start">
        {/* Left rail: Sam, his name, the room's few doors. */}
        <aside aria-label="Sam Bennett" className="zone-rail hidden lg:block lg:sticky lg:top-[76px] p-5">
          <div className="flex flex-col items-center text-center">
            <SamMark size={172} state={samState} label="Sam Bennett, present" onPlaybackStuck={handleSamStuck} />
            <p className="font-serif font-semibold text-[24px] leading-tight mt-3">Sam Bennett</p>
            <p className="mt-1.5"><SamPresence state={samState} /></p>
            <p className="font-serif text-[14.5px] leading-relaxed text-ink-secondary mt-3">
              "I notice what everyone else skimmed. I charge one true story. The call always stays yours."
            </p>
            <button type="button" className="btn-secondary !py-2 !text-[13px] mt-3.5" onClick={() => (playing ? stopAudio() : playClip("/audio/sam-opening.mp3"))}>
              {playing ? "Pause Sam" : "Hear Sam"}
            </button>
          </div>
          <nav aria-label="Sam's room" className="mt-5 pt-4 border-t border-hairline space-y-1">
            {railNav.map((item) => (
              <button key={item.id} type="button" aria-current={tab === item.id ? "page" : undefined} onClick={() => goTab(item.id)}
                className={`w-full flex items-baseline justify-between gap-2 text-left rounded-[16px] px-3 py-2.5 transition-colors duration-300 hover:bg-surface-muted active:bg-accent-tint ${tab === item.id ? "bg-accent-tint" : ""}`}>
                <span className={`font-serif text-[16px] ${tab === item.id ? "text-accent" : ""}`}>{item.label}</span>
                <span className="journal-margin">{item.hint}</span>
              </button>
            ))}
          </nav>
          <p className="text-[12px] text-ink-muted leading-relaxed mt-4">
            Labels, never percentages. A read, not a verdict.
          </p>
        </aside>

        <main aria-label="Conversation zone" className="zone-conversation min-w-0">
          {tab === "today" && scene === "sit" && arrived && todayCard}

          {/* Conversation is home. Until the notebook check lands, a quiet
              skeleton in the opening bubble's shape, never the wrong greeting. */}
          {!arrived ? (
            <section aria-label="Conversation with Sam" aria-busy="true" className="min-h-[240px] sm:min-h-[190px]">
              <div className="flex items-start">
                <div aria-hidden="true" className="w-full max-w-[92%] sm:max-w-[85%] bg-surface border border-hairline rounded-[26px] rounded-tl-[12px] px-4 py-2.5 sm:py-3 shadow-[var(--shadow-soft)]">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted mb-2.5"><span aria-hidden="true" className="inline-block w-[6px] h-[6px] rounded-full bg-accent mr-1.5 align-middle" />Sam</p>
                  <div className="space-y-2.5 animate-pulse">
                    <div className="h-3.5 rounded-full bg-surface-muted w-[92%]" />
                    <div className="h-3.5 rounded-full bg-surface-muted w-[78%]" />
                    <div className="h-3.5 rounded-full bg-surface-muted w-[64%]" />
                    <div className="h-3.5 rounded-full bg-surface-muted w-[40%]" />
                  </div>
                </div>
              </div>
              <p role="status" className="sr-only">Sam is opening the office.</p>
            </section>
          ) : (
            <section aria-label="Conversation with Sam" className="space-y-2 sm:space-y-2.5">
              {turns.map((turn) => turn.kind === "sam" ? (
                <div key={turn.id} className="flex items-start scene-enter">
                  <div className="max-w-[92%] sm:max-w-[85%] bg-surface border border-hairline rounded-[26px] rounded-tl-[12px] px-3.5 sm:px-4 py-2 sm:py-2.5 shadow-[var(--shadow-soft)]">
                    <p className="text-[9.5px] sm:text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted mb-0.5"><span aria-hidden="true" className="inline-block w-[6px] h-[6px] rounded-full bg-accent mr-1.5 align-middle" />Sam</p>
                    <p className="font-serif text-[14px] sm:text-[15px] leading-[1.45] sm:leading-[1.5] whitespace-pre-line">{turn.text}</p>
                  </div>
                </div>
              ) : (
                <div key={turn.id} className="flex justify-end scene-enter">
                  <div className="max-w-[92%] sm:max-w-[85%] bg-accent-tint border border-hairline rounded-[26px] rounded-tr-[12px] px-3.5 sm:px-4 py-2 sm:py-2.5">
                    <p className="text-[14px] sm:text-[14.5px] leading-[1.45] sm:leading-[1.5]">{turn.text}</p>
                  </div>
                </div>
              ))}
            </section>
          )}

          {scene === "sit" && arrived && (
            <>
              {doors}
              {blindOpen && blindCard}
              {tab !== "today" && (
                <div className="flex flex-wrap gap-1.5 px-1">
                  <button type="button" className="btn-quiet !py-1.5" onClick={chooseBrief}>Brief me before a call</button>
                  <button type="button" className="btn-quiet !py-1.5" onClick={chooseWatch}>Watch Sam work</button>
                  <button type="button" className="btn-quiet !py-1.5" onClick={() => { setDrawerFileId(null); setDrawerOpen(true); }}>Case drawer</button>
                </div>
              )}
              {talkComposer("talk-sam", "Talk to Sam, or paste a thread.")}
            </>
          )}

          {scene === "thread" && (
            <section aria-label="Show Sam a thread" className="border border-hairline bg-surface rounded-[32px] shadow-[var(--shadow-soft)] p-4 sm:p-5 space-y-3 scene-enter">
              <p className="eyebrow">Across the desk</p>
              <h2 className="font-serif font-semibold text-[22px] leading-tight">Show Sam the thread</h2>
              <label className="sr-only" htmlFor="thread-box">Paste the conversation</label>
              <textarea id="thread-box" rows={8} value={composer} onChange={(e) => { setComposer(e.target.value); callSamBack(); }} onFocus={callSamBack}
                placeholder={"Paste here, names first if you have them. Example:\nRohan: Price is fixed at 85k.\nYou: Got it, above my budget.\nRohan: Wait, if you close today I can do 78k."}
                className="field resize-y min-h-[180px]" />
              <p className="text-[12.5px] text-ink-secondary border border-hairline rounded-[16px] px-3 py-2 bg-paper">
                Not stored on our server, not trained on. Sent for one read only after you review every line. Free to try.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-primary min-h-[52px]" onClick={startReview}>Review it with Sam</button>
                <label className="btn-secondary min-h-[52px] cursor-pointer">
                  Drop a screenshot
                  <input type="file" accept="image/*" className="sr-only" aria-label="Drop a screenshot for Sam"
                    onChange={(e) => setShotName(e.target.files?.[0]?.name || "")} />
                </label>
                <button type="button" className="btn-quiet" onClick={() => showSample("rohan-bike")}>See a sample read first</button>
                <button type="button" className="btn-quiet" onClick={() => goScene("sit")}>Back to Sam</button>
              </div>
              {shotName && (
                <p className="text-[13px] text-ink-secondary scene-enter">
                  Sam has your screenshot ({shotName}) on the desk. Reading words out of images is not wired yet, and he will not pretend otherwise. Paste the text above and he reads it properly.
                </p>
              )}
              {notice && <p role="status" className="text-[13.5px] text-accent">{notice}</p>}
            </section>
          )}

          {scene === "review" && (
            <section aria-label="Review before Sam reads" className="border border-hairline bg-surface rounded-[32px] shadow-[var(--shadow-soft)] p-4 sm:p-5 space-y-3 scene-enter">
              <p className="eyebrow">Before Sam reads</p>
              <h2 className="font-serif font-semibold text-[22px] leading-tight">Strike anything he should not see</h2>
              <p className="text-[13.5px] text-ink-secondary">Nothing has been sent yet. {reviewLines.filter((l) => l.keep).length} of {reviewLines.length} lines will cross the desk.</p>
              <div className="space-y-2 max-h-[320px] overflow-y-auto pr-1">
                {reviewLines.map((line, i) => (
                  <div key={i} className={`flex gap-2 items-start border rounded-[18px] px-3 py-2 ${line.keep ? "border-hairline bg-paper" : "border-hairline bg-surface-muted opacity-55"}`}>
                    <p className="flex-1 text-[13.5px] leading-snug break-words">{mask && line.keep ? maskNames(line.text, targetName) : line.text}</p>
                    <button type="button" className="btn-quiet !py-1 shrink-0" aria-pressed={!line.keep}
                      onClick={() => setReviewLines((ls) => ls.map((l, j) => j === i ? { ...l, keep: !l.keep } : l))}>
                      {line.keep ? "Remove" : "Keep"}
                    </button>
                  </div>
                ))}
              </div>
              <label className="flex items-center gap-2.5 text-[13.5px] cursor-pointer">
                <input type="checkbox" checked={mask} onChange={(e) => setMask(e.target.checked)} className="w-4 h-4 accent-[#8a3324]" />
                Mask names as Person A and You, remove emails and numbers
              </label>
              <button type="button" className="btn-quiet !px-0" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)}>
                {detailsOpen ? "Hide details" : "+ Who, context, or your hunch (optional)"}
              </button>
              {detailsOpen && (
                <div className="grid sm:grid-cols-2 gap-2 scene-enter">
                  <label className="text-[12.5px] text-ink-secondary">Who is this about?
                    <input value={targetName} onChange={(e) => setTargetName(e.target.value)} placeholder="Their name" className="field mt-1" />
                  </label>
                  <label className="text-[12.5px] text-ink-secondary">Situation
                    <select value={contextType} onChange={(e) => setContextType(e.target.value as typeof contextType)} className="field mt-1">
                      <option value="personal">Personal</option>
                      <option value="negotiation">Negotiation</option>
                      <option value="interview">Interview</option>
                      <option value="sales">Sales</option>
                      <option value="other">Other</option>
                    </select>
                  </label>
                  <label className="text-[12.5px] text-ink-secondary sm:col-span-2">Your hunch, quarantined as a theory, never as evidence
                    <input value={userHunch} onChange={(e) => setUserHunch(e.target.value)} placeholder="What you suspect, in one line" className="field mt-1" />
                  </label>
                </div>
              )}
              {notice && <p role="status" className="text-[13.5px] text-accent">{notice}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary min-h-[52px]" disabled={isReading} onClick={submitRead}>
                  {isReading ? "Sam is reading the words..." : "Let Sam read it"}
                </button>
                {isReading && <span className="composer-status self-center" role="status">Reading the words, not the person.</span>}
                <button type="button" className="btn-secondary min-h-[52px]" onClick={() => goScene("thread")}>Back to the thread</button>
              </div>
            </section>
          )}

          {scene === "report" && report && (
            <section aria-label="Sam's read" className="space-y-3 scene-enter">
              <div className="border border-hairline bg-surface rounded-[32px] shadow-[var(--shadow-soft)] p-4 sm:p-5">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="eyebrow">On the desk · {report.label}</p>
                  <span className="status-pill">{report.offline ? "Sample from the drawer" : "Live read"}</span>
                </div>
                <div className="mt-3">
                  <ReadDossier read={report.read} userHunch={userHunch} isOfflineSample={report.offline}
                    highlightedClueIds={highlighted} activeClueId={activeClue}
                    onHighlightClues={(ids, primary) => { setHighlighted(ids); setActiveClue(primary ?? null); }}
                    earnedNote={report.note}
                    onOpenCaseFile={(fileId) => { setDrawerFileId(fileId); setDrawerOpen(true); }} />
                </div>
                <p className="font-serif italic text-[14px] text-ink-secondary mt-3">A read, not a verdict.</p>
              </div>
              {doors}
              {talkComposer("talk-sam-report", "Ask Sam about this read, or paste the next thread.")}
            </section>
          )}

          {scene === "draft" && (
            <section aria-label="Draft it with Sam" className="border border-hairline bg-surface rounded-[32px] shadow-[var(--shadow-soft)] p-4 sm:p-5 space-y-3 scene-enter">
              <p className="eyebrow">On the desk, unsent</p>
              <h2 className="font-serif font-semibold text-[22px] leading-tight">Draft it with Sam</h2>
              <div className="grid sm:grid-cols-2 gap-2">
                <label className="text-[12.5px] text-ink-secondary">Who is it for?
                  <input value={draftWho} onChange={(e) => setDraftWho(e.target.value)} placeholder="Name or role" className="field mt-1" />
                </label>
                <label className="text-[12.5px] text-ink-secondary">The one true thing you need to say
                  <input value={draftWant} onChange={(e) => setDraftWant(e.target.value)} placeholder="Rough is fine" className="field mt-1" />
                </label>
              </div>
              {draftNotice && <p role="status" className="text-[13.5px] text-accent">{draftNotice}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary min-h-[52px]" onClick={submitDraft}>Lay out three tones</button>
                <button type="button" className="btn-quiet" onClick={() => goScene("sit")}>Back to Sam</button>
              </div>
              {drafts.length > 0 && (
                <div className="space-y-2.5 pt-1" role="group" aria-label="Drafts awaiting your approval">
                  <p className="journal-margin">Approval card · nothing sends without you</p>
                  {drafts.map((d, i) => (
                    <article key={d.tone} className={`border rounded-[24px] p-4 scene-enter ${approvedDraft === i ? "border-accent bg-accent-tint" : "border-hairline bg-paper"}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="status-pill">{d.tone}</span>
                        {approvedDraft === i && <span className="status-pill">Approved by you</span>}
                        <span className="source-chip">Source: your own sentence</span>
                      </div>
                      <p className="font-serif text-[16px] leading-relaxed mt-2.5">{d.text}</p>
                      <button type="button" className={approvedDraft === i ? "btn-secondary !py-2 !text-[13px] mt-3" : "btn-primary !py-2 !text-[13px] mt-3"}
                        onClick={() => approveDraft(i)}>
                        {approvedDraft === i ? "Copy it again" : "Approve and copy"}
                      </button>
                    </article>
                  ))}
                  <p className="text-[12.5px] text-ink-muted">Sam drafts, you decide, you send. Edit before sending if it does not sound like you.</p>
                </div>
              )}
            </section>
          )}

          {scene === "brief" && (
            <section aria-label="Brief Sam before a call" className="border border-hairline bg-surface rounded-[32px] shadow-[var(--shadow-soft)] p-4 sm:p-5 space-y-3 scene-enter">
              <p className="eyebrow">Two minutes before</p>
              <h2 className="font-serif font-semibold text-[22px] leading-tight">Brief Sam</h2>
              <div className="grid sm:grid-cols-2 gap-2">
                <label className="text-[12.5px] text-ink-secondary">Who are you facing?
                  <input value={briefWho} onChange={(e) => setBriefWho(e.target.value)} placeholder="Name or role" className="field mt-1" />
                </label>
                <label className="text-[12.5px] text-ink-secondary">When?
                  <input value={briefWhen} onChange={(e) => setBriefWhen(e.target.value)} placeholder="Today 4pm, tomorrow..." className="field mt-1" />
                </label>
                <label className="text-[12.5px] text-ink-secondary sm:col-span-2">What feels off?
                  <input value={briefOff} onChange={(e) => setBriefOff(e.target.value)} placeholder="One honest line" className="field mt-1" />
                </label>
              </div>
              {notice && <p role="status" className="text-[13.5px] text-accent">{notice}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary min-h-[52px]" onClick={submitBrief}>Deal the cards, Sam</button>
                <button type="button" className="btn-quiet" onClick={() => goScene("sit")}>Back to Sam</button>
              </div>
              {briefDone && (
                <div className="grid sm:grid-cols-3 gap-3 pt-1">
                  {briefCards.map((card, i) => (
                    <button key={card.title} type="button" aria-pressed={Boolean(flipped[i])}
                      onClick={() => setFlipped((f) => ({ ...f, [i]: !f[i] }))}
                      className="soft-lift text-left border border-hairline bg-paper rounded-[26px] p-4 min-h-[190px] scene-enter">
                      <span className="eyebrow">Card {i + 1} · {flipped[i] ? "innocent side" : "tap to flip"}</span>
                      <span className="block font-serif font-semibold text-[16px] mt-1.5">{card.title}</span>
                      <span className="block text-[13px] leading-relaxed text-ink-secondary mt-1.5">{flipped[i] ? card.back : card.front}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {scene === "notebook" && (
            <section aria-label={tab === "people" ? "People Sam remembers" : "Sam's notebook"} className="border border-hairline bg-surface rounded-[32px] shadow-[var(--shadow-soft)] p-4 sm:p-5 space-y-3 scene-enter">
              <p className="eyebrow">{tab === "people" ? "People · kept on this device" : "Sam's journal · kept on this device"}</p>
              <h2 className="font-serif font-semibold text-[22px] leading-tight">{tab === "people" ? "People Sam remembers" : "Sam's notebook"}</h2>
              <p className="text-[13.5px] text-ink-secondary leading-relaxed">
                People you mention, remembered on this device only. Sam offers patterns as questions, never verdicts. Delete anyone in one tap.
              </p>
              {people.length > 0 && (
                <p className="journal-margin">{people.length} {people.length === 1 ? "name" : "names"} in the notebook · patterns offered as questions, never verdicts</p>
              )}
              {people.length === 0 ? (
                <p className="font-serif text-[15px] leading-relaxed border border-dashed border-hairline rounded-[22px] px-4 py-4">
                  "Blank page. Tell me who keeps showing up in your life, and I will start noticing with you."
                </p>
              ) : tab === "people" ? (
                <div className="grid sm:grid-cols-2 gap-3">
                  {people.map((p) => (
                    <article key={p.name} className="border border-hairline bg-paper rounded-[24px] p-4">
                      <p className="font-serif text-[19px] leading-tight">{p.name}</p>
                      <p className="journal-margin mt-1">mentioned {p.mentions} {p.mentions === 1 ? "time" : "times"} · source: you</p>
                      {p.note && <p className="font-serif italic text-[14.5px] text-ink-secondary leading-snug mt-1.5">{p.note}</p>}
                      {p.mentions >= 2 && <p className="text-[13px] font-serif mt-1.5">Sam notices: {p.name} keeps returning. Coincidence, or the thread you keep rereading?</p>}
                      <button type="button" className="btn-quiet !px-0 !py-1 mt-1" aria-label={`Forget ${p.name}`}
                        onClick={() => savePeople(people.filter((x) => x.name !== p.name))}>Forget</button>
                    </article>
                  ))}
                </div>
              ) : (
                <ul className="border-t border-hairline">
                  {people.map((p) => (
                    <li key={p.name} className="journal-entry flex gap-3 items-start px-1 sm:px-2 py-3.5">
                      <div className="flex-1 min-w-0">
                        <p className="font-serif text-[19px] leading-tight">{p.name}</p>
                        <p className="journal-margin mt-0.5">mentioned {p.mentions} {p.mentions === 1 ? "time" : "times"}</p>
                        {p.note && <p className="font-serif italic text-[15px] text-ink-secondary leading-snug mt-1">{p.note}</p>}
                        {p.mentions >= 2 && <p className="text-[13px] font-serif mt-1">Sam notices: {p.name} keeps returning. Coincidence, or the thread you keep rereading?</p>}
                      </div>
                      <button type="button" className="btn-quiet !py-1 shrink-0" aria-label={`Forget ${p.name}`}
                        onClick={() => savePeople(people.filter((x) => x.name !== p.name))}>Forget</button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="grid sm:grid-cols-[1fr_1.4fr_auto] gap-2 items-end">
                <label className="text-[12.5px] text-ink-secondary">Name
                  <input value={personName} onChange={(e) => setPersonName(e.target.value)} placeholder="Who?" className="field mt-1" />
                </label>
                <label className="text-[12.5px] text-ink-secondary">What Sam should remember
                  <input value={personNote} onChange={(e) => setPersonNote(e.target.value)} placeholder="One true line" className="field mt-1" />
                </label>
                <button type="button" className="btn-primary min-h-[50px]" disabled={!personName.trim()}
                  onClick={() => { rememberPerson(personName, personNote); setPersonName(""); setPersonNote(""); }}>
                  Write it down
                </button>
              </div>
              <button type="button" className="btn-quiet !px-0" onClick={() => goTab("sam")}>Back to Sam</button>
            </section>
          )}

          <footer className="px-1 pb-4 text-[12px] text-ink-muted leading-relaxed">
            A read is a guess with evidence, not a verdict. Sam charges one true story.
            Built by Kartikey Singh, code and research public on{" "}
            <a className="underline underline-offset-2 hover:text-accent" href="https://github.com/KARTIKEYSINGH009/doksim" target="_blank" rel="noreferrer">GitHub</a>.
          </footer>
        </main>

        {artifactPane}
      </div>

      {/* Mobile: four quiet tabs, thumb zone, Sam in the middle of your day. */}
      <nav aria-label="Sam's room" className="mobile-tabbar lg:hidden fixed bottom-0 inset-x-0 z-30 bg-surface border-t border-hairline">
        <div className="grid grid-cols-4">
          {railNav.map((item) => (
            <button key={item.id} type="button" aria-current={tab === item.id ? "page" : undefined} onClick={() => goTab(item.id)}
              className={`min-h-[54px] flex flex-col items-center justify-center gap-0.5 px-1 py-1.5 transition-colors duration-300 active:bg-accent-tint ${tab === item.id ? "text-accent" : "text-ink-secondary"}`}>
              <span aria-hidden="true" className={`w-[7px] h-[7px] rounded-full ${tab === item.id ? "bg-accent" : "bg-hairline"}`} />
              <span className="font-serif text-[14px] leading-none">{item.label}</span>
            </button>
          ))}
        </div>
      </nav>

      {/* Local movement audit only: open /?movements=1. Not a product surface. */}
      {showMovements && (
        <section aria-label="Sam movement audit" className="max-w-[1440px] mx-auto px-3 sm:px-4 pb-32 lg:pb-10">
          <h2 className="font-serif font-semibold text-[22px]">Sam movements</h2>
          <p className="text-[13px] text-ink-muted mb-4">Exact engine movements, plus Sam walking out and back in with a wave. Speaking mouth follows real recorded audio amplitude.</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-4">
            {SAM_STATES.map((state) => (
              <figure key={state} className="flex flex-col items-center gap-2 border border-hairline bg-surface rounded-[24px] p-3">
                <SamMark size={84} state={state} label={`Sam ${state}`} />
                <figcaption className="journal-margin">{state}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      <CaseDrawer open={drawerOpen} initialFileId={drawerFileId} unlockedIds={unlockedFiles}
        theme={theme} onUnlockFile={unlockFile} onClose={() => setDrawerOpen(false)} />
    </div>
  );
}
