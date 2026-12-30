"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SamReadResponse } from "@/lib/validate-read";
import { pickEarnedCaseFile, type CaseFileNote } from "@/lib/red-ink-markup";
import { ReadDossier } from "./ReadDossier";
import { extractFiles, isDocFile, isSupportedFile } from "@/lib/extract-files";
import { CaseDrawer } from "./CaseDrawer";
import { SamMark, SAM_STATES, type SamState } from "./SamMark";
import { SamVoicePanel } from "./SamVoicePanel";
import { doksimSessionId } from "@/lib/session-id";
import type { VoiceStatus } from "@/lib/live-voice";
import { usePrivacyController, clearCachedConsents } from "@/lib/privacy/use-privacy-controller";
import { ConsentModal } from "./privacy/ConsentModal";
import { ReviewRedactSheet } from "./privacy/ReviewRedactSheet";
import { PrivacySettingsPanel } from "./privacy/PrivacySettingsPanel";
import { PrivacyFooterLinks } from "./privacy/PrivacyFooterLinks";
import { useBetaController } from "@/hooks/useBetaController";
import { BetaInviteSheet } from "./beta/BetaInviteSheet";
import { BetaOnboardingSheet, SAMPLE_SYNTHETIC_CONVERSATION } from "./beta/BetaOnboardingSheet";
import { BetaFeedbackSheet } from "./beta/BetaFeedbackSheet";
import { BetaLimitNotice } from "./beta/BetaLimitNotice";

/* Sam's room, v3. One continuous thread, Sam beside you,
   evidence kept beside the conversation. He speaks first; reading a
   thread is one of his tricks, not the product. */


type Scene = "sit" | "thread" | "review" | "report" | "brief" | "notebook" | "draft";
type Tab = "today" | "sam" | "people" | "notebook";
type Turn = { id: number; kind: "sam" | "user"; text: string; local?: boolean; pending?: boolean };
type Report = { read: SamReadResponse; offline: boolean; note: CaseFileNote | null; label: string; local?: boolean };
type Pinned = { label: string; transcript: string; pages: string[]; thumbs: string[] };
type Person = { name: string; note: string; mentions: number; source?: string; sourceCaseId?: string };
type PendingAttachment = { id: string; file: File; thumb?: string };
type CaseItem = {
  id: string;
  label: string;
  title?: string;
  titleLocked?: boolean;
  kind?: "case" | "chat";
  when: number;
  report: Report | null;
  pinned: Pinned | null;
  turns: Turn[];
};

const PEOPLE_KEY = "doksim-sam-notebook-v1";
const FILES_KEY = "doksim_mono_state_v5";
const CASES_KEY = "doksim-cases-v1";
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
function SamPresence({ state, cue }: { state: SamState; cue?: "attach" | "voice" | null }) {
  const cueWord = cue === "attach" ? "Hand it over" : cue === "voice" ? "Voice" : null;
  return (
    <span className="sam-presence" data-state={state} data-cue={cue || undefined} role="status" aria-label={`Sam is ${SAM_STATE_LINE[state].toLowerCase()}`}>
      <span aria-hidden="true" className="sam-presence-dot" />
      <span aria-hidden="true" className="sam-bars"><span /><span /><span /></span>
      {state === "away" ? <span className="sam-status-word">{SAM_STATE_LINE[state]}</span>
        : cueWord ? <span className="sam-status-word">{cueWord}</span>
        : <span className="sr-only">{SAM_STATE_LINE[state]}</span>}
    </span>
  );
}

const GENERIC_TITLES = new Set(["pasted thread", "new conversation", "conversation", "case", "chat", "thread", "untitled"]);
const TITLE_STOP = new Set("the a an and or but if then else when while of at by for with about into through after over between out against during without before under around among i you he she we they me him her us them my your his its our their mine yours this that these those am is are was were be been being have has had do does did will would shall should can could may might must to from in on as so than too very just not no yes ok okay hi hello hey please tell say said ask asked want wants need needs think thinks feel feels like get got go going come came know really still even also one two sam doksim conversation thread chat message reply read".split(" "));
function cleanTitle(value: string, max = 46): string {
  const clean = value.replace(/[*_`#>"“”]/g, "").replace(/\s+/g, " ").replace(/^[\s:;,.!?-]+|[\s:;,.!?-]+$/g, "").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return `${cut.slice(0, at > 24 ? at : max).trim()}…`;
}
function titleCase(value: string): string {
  return value.split(" ").map((w) => w.length <= 2 && !/^(ai|hr|pdf)$/i.test(w) ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1)).join(" ").replace(/^./, (c) => c.toUpperCase());
}
function topicWords(text: string): string[] {
  const counts = new Map<string, number>();
  for (const raw of text.toLowerCase().replace(/https?:\/\/\S+/g, " ").match(/[a-z][a-z'-]{2,}/g) || []) {
    const word = raw.replace(/^'+|'+$/g, "");
    if (TITLE_STOP.has(word) || word.length < 3) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).map(([w]) => w);
}
function namedTopic(text: string): string | null {
  const t = text.toLowerCase();
  const rules: Array<[RegExp, string]> = [
    [/\b(salary|pay raise|compensation|offer letter)\b/, "Salary discussion"],
    [/\b(bike|motorcycle|scooter)\b.*\b(price|sell|buy|offer|cash|₹|rs\.?|k\b)/, "Bike price negotiation"],
    [/\b(interview|hiring|recruiter|job offer)\b/, "Interview conversation"],
    [/\b(invoice|payment|refund|money|price|discount|budget|cost)\b/, "Payment discussion"],
    [/\b(saturday|sunday|weekend|plans?|meet|dinner|lunch|coffee)\b/, "Plans to confirm"],
    [/\b(deadline|delivery|delay|late|tomorrow|schedule|meeting|call)\b/, "Timing and deadline"],
    [/\b(sorry|apology|apologise|apologize|forgive)\b/, "Apology conversation"],
    [/\b(client|customer|project|proposal|contract)\b/, "Client conversation"],
    [/\b(exam|study|assignment|college|class)\b/, "Study conversation"],
    [/\b(love|relationship|breakup|angry|upset|hurt)\b/, "Relationship conversation"],
  ];
  return rules.find(([re]) => re.test(t))?.[1] || null;
}
function speakersFrom(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,2})\s*:/);
    if (!m || /^(you|me|i|sam)$/i.test(m[1]) || names.includes(m[1])) continue;
    names.push(m[1]);
    if (names.length >= 2) break;
  }
  return names;
}
function deriveTopicTitle(input: { text?: string; report?: Report | null; label?: string; fallback?: string }): string {
  const label = (input.label || "").trim();
  const text = (input.text || "").trim();
  const report = input.report;
  const claim = report?.read.the_read.wants[0]?.claim || report?.read.the_read.fears[0]?.claim || "";
  const opening = report?.read.sam_opening || "";
  const clue = report?.read.clues[0]?.quote || "";
  const corpus = [text, claim, opening, clue].filter(Boolean).join("\n");
  const named = namedTopic(corpus);
  const speakers = speakersFrom(text);
  const person = label && !GENERIC_TITLES.has(label.toLowerCase()) && label.length <= 28 ? label : speakers[0];
  if (named) return cleanTitle(person && !named.toLowerCase().includes(person.toLowerCase()) ? `${person} · ${named}` : named);
  const words = topicWords(corpus).slice(0, 4);
  if (words.length >= 2) return cleanTitle(titleCase(words.join(" ")));
  if (claim) {
    const claimTitle = cleanTitle(claim.replace(/^(the other person|they|he|she|this person)\s+(wants|fears|needs|is|seems)\s+/i, ""));
    if (claimTitle && !GENERIC_TITLES.has(claimTitle.toLowerCase())) return titleCase(claimTitle);
  }
  const firstLine = text.split("\n").map((l) => l.replace(/^\s*[^:]{1,32}:\s*/, "").trim()).find((l) => l.length >= 8);
  if (firstLine) return cleanTitle(titleCase(firstLine.replace(/^(hi|hello|hey)[,!\s]+/i, "")));
  if (person) return cleanTitle(`${person} conversation`);
  return input.fallback || "Conversation with Sam";
}
function caseTitle(item: CaseItem): string {
  if (item.title?.trim()) return item.title.trim();
  if (item.label?.trim() && !GENERIC_TITLES.has(item.label.trim().toLowerCase()) && item.titleLocked) return item.label.trim();
  return deriveTopicTitle({
    text: item.pinned?.transcript || item.turns.filter((t) => t.kind === "user").map((t) => t.text).join("\n"),
    report: item.report,
    label: item.label,
    fallback: item.kind === "chat" ? "Conversation with Sam" : "Thread read",
  });
}
function migrateCase(item: CaseItem): CaseItem {
  const title = caseTitle(item);
  return {
    ...item, title, label: title, kind: item.kind || (item.report ? "case" : "chat"),
    report: item.report ? { ...item.report, label: title } : null,
    pinned: item.pinned ? { ...item.pinned, label: title } : null,
  };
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
  const [auth, setAuth] = useState<
    | { state: "loading" }
    | { state: "setup" }
    | { state: "guest"; error?: string }
    | { state: "user"; user: { sub?: string; name: string; email: string; picture?: string } }
  >({ state: "loading" });
  const [authRedirecting, setAuthRedirecting] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => r.json())
      .then((data: { configured?: boolean; user?: { sub?: string; name: string; email: string; picture?: string } | null }) => {
        if (!alive) return;
        const authParam = new URLSearchParams(window.location.search).get("auth");
        if (!data.configured || authParam === "setup") setAuth({ state: "setup" });
        else if (data.user) setAuth({ state: "user", user: data.user });
        else setAuth({ state: "guest", error: authParam === "failed" ? "Google sign-in did not finish. Nothing was changed. Try again when ready." : undefined });
      })
      .catch(() => { if (alive) setAuth({ state: "guest" }); });
    return () => { alive = false; };
  }, []);
  const signOut = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    clearCachedConsents(auth.state === "user" ? auth.user.sub ?? null : null);
    setAuth({ state: "guest" });
    setMobileNav(false);
  };
  const [privacySettingsOpen, setPrivacySettingsOpen] = useState(false);
  const privacy = usePrivacyController({
    isSignedIn: auth.state === "user",
    userSub: auth.state === "user" ? auth.user.sub ?? null : null,
    onAccountDeletedOrDeclined: ({ wipeLocalCases }) => {
      clearCachedConsents(auth.state === "user" ? auth.user.sub ?? null : null);
      if (wipeLocalCases && typeof window !== "undefined") {
        [CASES_KEY, PEOPLE_KEY, FILES_KEY].forEach((key) => window.localStorage.removeItem(key));
      }
      window.location.href = "/";
    },
  });
  const beta = useBetaController({ isSignedIn: auth.state === "user" });
  const [scene, setScene] = useState<Scene>("sit");
  const [tab, setTab] = useState<Tab>("today");
  const [turns, setTurns] = useState<Turn[]>([
    { id: 1, kind: "sam", text: "I am Sam. Show me the conversation you keep rereading, or just talk." },
  ]);
  /* The opening stays behind a quiet skeleton until the notebook has been
     checked, so Sam never greets a returning visitor as a stranger. */
  const [arrived, setArrived] = useState(false);
  const arrivalDone = useRef(false);
  const [talk, setTalk] = useState("");
  const [composerMode, setComposerMode] = useState<"chat" | "read">("chat");
  const [samMenuOpen, setSamMenuOpen] = useState(false);
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const anyInputRef = useRef<HTMLInputElement | null>(null);
  const [composerFocus, setComposerFocus] = useState(false);
  const [hoverCue, setHoverCue] = useState<"attach" | "voice" | null>(null);
  /* Programmatic autofocus must not call Sam back from away;
     only the visitor typing or clicking does. */
  const autoFocusRef = useRef(false);
  const [voiceNotice, setVoiceNotice] = useState("");
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>("idle");
  const [chatPending, setChatPending] = useState(false);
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
     a read landing on the desk. */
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
  /* Premium composer auto-grow: textarea expands with content to a
     calm ceiling, then scrolls inside itself. */
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  });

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
  const [pinned, setPinned] = useState<Pinned | null>(null);
  const [extracting, setExtracting] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [highlighted, setHighlighted] = useState<string[]>([]);
  const [activeClue, setActiveClue] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [deskOpen, setDeskOpen] = useState(false);
  /* One inline Open desk prompt, only on the Sam message created by
     the read that just finished. Session-only: reopening a case or
     sending another message clears it; the header Desk button is
     the lasting way in. */
  const [deskPromptTurnId, setDeskPromptTurnId] = useState<number | null>(null);
  const sidebarBeforeDesk = useRef<boolean | null>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);

  const [unlockedFiles, setUnlockedFiles] = useState<string[]>(["collins-street"]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileNav, setMobileNav] = useState(false);
  const [cases, setCases] = useState<CaseItem[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const activeCaseRef = useRef<string | null>(null);
  const [editingCaseId, setEditingCaseId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [drawerFileId, setDrawerFileId] = useState<string | null>(null);
  useEffect(() => { activeCaseRef.current = activeCaseId; }, [activeCaseId]);

  useArrivalEffect(() => {
    /* Once only, even under StrictMode's double-invoked effects. */
    if (arrivalDone.current) return;
    arrivalDone.current = true;
    const t = document.documentElement.getAttribute("data-theme");
    if (t === "dark" || t === "light") setTheme(t);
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
    try {
      const rawCases = window.localStorage.getItem(CASES_KEY);
      if (rawCases) {
        const parsed = JSON.parse(rawCases) as CaseItem[];
        if (Array.isArray(parsed)) {
          const migrated = parsed.filter((c) => c && c.id && (c.report || c.turns?.length)).map(migrateCase);
          setCases(migrated);
          window.localStorage.setItem(CASES_KEY, JSON.stringify(migrated));
        }
      }
    } catch { /* no cases yet */ }
    const callback = memoryCallback(loadedPeople);
    if (callback) {
      setTurns((prev) => {
        /* Only onto the untouched opening, and never twice. */
        if (prev.length !== 1 || prev[0].text.includes("Before we start.")) return prev;
        return [{ ...prev[0], text: `${prev[0].text}

${callback}` }];
      });
    }
    setArrived(true);
    if (new URLSearchParams(window.location.search).has("movements")) setShowMovements(true);
    /* One wake, first stretch only, settle to idle at 2.7s.
       No cleanup clearing: StrictMode's double-invoked effect
       runs cleanup then re-runs into the arrivalDone guard, so
       clearing here would kill the settle timer for good. */
    window.setTimeout(() => setArrival((a) => (a === "waking" ? "idle" : a)), 2700);
    /* Keyboard-first on desktop only: autofocus without scroll
       jump, never pop a phone keyboard on arrival. */
    if (window.matchMedia("(min-width: 1024px) and (pointer: fine)").matches) {
      window.setTimeout(() => { autoFocusRef.current = true; composerRef.current?.focus({ preventScroll: true }); }, 90);
    }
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
    scene === "review" || drawerOpen;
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
  const rememberPerson = useCallback((name: string, note: string, source?: string, sourceCaseId?: string) => {
    const clean = name.trim();
    if (!clean) return;
    setPeople((prev) => {
      const found = prev.find((p) => p.name.toLowerCase() === clean.toLowerCase());
      const next = found
        ? prev.map((p) => p === found ? { ...p, mentions: p.mentions + 1, note: note.trim() || p.note, source: source || p.source, sourceCaseId: sourceCaseId || p.sourceCaseId } : p)
        : [{ name: clean, note: note.trim(), mentions: 1, source, sourceCaseId }, ...prev];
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
  useEffect(() => () => stopAudio(), [stopAudio]);

  /* Talk to Sam opens the realtime panel. The panel asks
     /api/voice-session for a one-use token; no server key means
     Sam says so plainly inside the panel. No fake voice. */
  const openVoice = useCallback(() => {
    callSamBack();
    setVoiceNotice("");
    if (beta.status?.gateEnabled && !beta.status.member) {
      beta.openGateSheet();
      return;
    }
    setVoiceOpen(true);
  }, [callSamBack, beta]);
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
  const scrollThreadBottom = useCallback(() => {
    window.requestAnimationFrame(() => {
      const el = mainRef.current;
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    });
  }, []);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const commitTurns = useCallback((next: Turn[]) => {
    turnsRef.current = next;
    setTurns(next);
    const currentId = activeCaseRef.current || activeCaseId;
    if (currentId) {
      setCases((prev) => {
        const updated = prev.map((c) => c.id === currentId ? { ...c, turns: next } : c);
        try { window.localStorage.setItem(CASES_KEY, JSON.stringify(updated)); } catch { /* ignore */ }
        return updated;
      });
    }
  }, [activeCaseId]);
  const persistCases = useCallback((next: CaseItem[]) => {
    const trimmed = next.slice(0, 30);
    setCases(trimmed);
    try { window.localStorage.setItem(CASES_KEY, JSON.stringify(trimmed)); } catch { /* ignore */ }
    return trimmed;
  }, []);
  const ensureChatItem = useCallback((firstUserText: string, nextTurns: Turn[]) => {
    if (activeCaseId) return activeCaseId;
    const title = deriveTopicTitle({ text: firstUserText, fallback: "Conversation with Sam" });
    const item: CaseItem = {
      id: `chat-${Date.now()}`, label: title, title, kind: "chat", when: Date.now(),
      report: null, pinned: null, turns: nextTurns,
    };
    activeCaseRef.current = item.id;
    setActiveCaseId(item.id);
    setCases((prev) => {
      const next = [item, ...prev].slice(0, 30);
      try { window.localStorage.setItem(CASES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    return item.id;
  }, [activeCaseId]);
  const renameCase = useCallback((id: string, rawTitle: string) => {
    const title = cleanTitle(rawTitle, 64);
    setEditingCaseId(null);
    if (!title) return;
    setCases((prev) => {
      const next = prev.map((c) => c.id === id ? {
        ...c, title, label: title, titleLocked: true,
        report: c.report ? { ...c.report, label: title } : null,
        pinned: c.pinned ? { ...c.pinned, label: title } : null,
      } : c);
      try { window.localStorage.setItem(CASES_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    if (activeCaseId === id) {
      setReport((prev) => prev ? { ...prev, label: title } : prev);
      setPinned((prev) => prev ? { ...prev, label: title } : prev);
    }
  }, [activeCaseId]);
  const say = (userText: string, samText: string) => {
    setDeskPromptTurnId(null);
    const next = [...turnsRef.current, { id: tid(), kind: "user" as const, text: userText }, { id: tid(), kind: "sam" as const, text: samText }];
    if (!activeCaseId && scene === "sit") ensureChatItem(userText, next);
    commitTurns(next);
  };
  /* Plain Chat always calls live /api/chat. If live Sam cannot
     answer, the thread says so plainly; no local reply and no
     desk/read card is substituted for a greeting or follow-up. */
  const askSam = async (userText: string) => {
    if (chatPending) return;
    setDeskPromptTurnId(null);
    const history = turnsRef.current
      .filter((t) => !t.pending)
      .slice(-10)
      .map((t) => ({ role: t.kind === "user" ? "user" as const : "assistant" as const, content: t.text.slice(0, 2000) }));
    const pendingId = tid();
    const nextTurns = [...turnsRef.current,
      { id: tid(), kind: "user" as const, text: userText },
      { id: pendingId, kind: "sam" as const, text: "One moment. I am checking the exact words.", pending: true }];
    if (!activeCaseId && scene !== "report") {
      ensureChatItem(userText, nextTurns);
      turnsRef.current = nextTurns;
      setTurns(nextTurns);
    } else {
      commitTurns(nextTurns);
    }
    setChatPending(true);
    const readSummary = report
      ? [
          `Opening: ${report.read.sam_opening}`,
          ...report.read.clues.map((c) => `Clue (${c.confidence}${c.is_guess ? ", guess" : ""}): "${c.quote}" ${c.why_it_matters}`),
          ...report.read.the_read.wants.map((c) => `Wants (${c.confidence}, guess): ${c.claim}`),
          ...report.read.the_read.fears.map((c) => `Fears (${c.confidence}, guess): ${c.claim}`),
          ...report.read.the_read.hides.map((c) => `What remains unclear (${c.confidence}, guess): ${c.claim}`),
        ].join("\n").slice(0, 4000)
      : "";
    /* Pinned thread is context only when the user actually asks
       about it. Greetings and small talk inside an old case get a
       normal Sam reply, never the old read again. */
    const lower = userText.toLowerCase();
    const casual = /^(hey+|hi+|hello|yo|hola|namaste|good (morning|afternoon|evening|night)|how are you|how r u|how're you|what'?s up|sup|thanks|thank you|ok(ay)?|cool|nice|great|bye|see you|sam\b[^?]*)$/.test(lower.replace(/[!.,?\s]+$/g, "").trim())
      || /\bhow (are|r) (you|u)\b/.test(lower);
    const threadIntent = /\b(thread|reply|respond|response|draft|read|desk|clue|phrasing|message|text|chat|conversation|send|say to|what (do|did|does) (he|she|they)|what should i|mean(s|t)? by|confirm|plans?|saturday|tomorrow)\b/.test(lower)
      || (pinned ? pinned.label.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2).some((w) => lower.includes(w)) : false);
    const usePinned = scene === "report" && !casual && threadIntent;
    try {
      const gated = await privacy.sendProtectedText({
        text: userText,
        source: "chat_message",
        sendFn: (redacted) => beta.executeWithBetaRecovery(() => fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-doksim-session": doksimSessionId() },
          body: JSON.stringify({
            message: redacted.text,
            history,
            pinnedTranscript: usePinned && pinned ? pinned.transcript : "",
            readSummary: usePinned ? readSummary : "",
            redaction_confirmed: redacted.redaction_confirmed,
            redaction_version: redacted.redaction_version,
            redaction_overrides: redacted.redaction_overrides,
          }),
        })),
      });
      if (gated.cancelled || !gated.response) {
        setTalk(gated.finalText);
        commitTurns(turnsRef.current.map((t) => t.id === pendingId ? { ...t, text: gated.calmError || "No problem. Nothing was sent, and your draft is back in the box.", pending: false } : t));
        return;
      }
      const res = gated.response;
      const data = (await res.json().catch(() => ({}))) as { reply?: string; error?: string; message?: string };
      if (res.ok && data.reply) {
        commitTurns(turnsRef.current.map((t) => t.id === pendingId ? { ...t, text: data.reply!, pending: false } : t));
      } else {
        const honestError = res.status === 401
          ? "Your sign-in has expired. Sign in again and I will answer properly."
          : data.message || "Sam's live reply did not come through cleanly. Try again.";
        commitTurns(turnsRef.current.map((t) => t.id === pendingId ? { ...t, text: honestError, pending: false } : t));
      }
    } catch {
      commitTurns(turnsRef.current.map((t) => t.id === pendingId ? { ...t, text: "Sam's live reply did not come through cleanly. Check the connection and try again.", pending: false } : t));
    } finally {
      setChatPending(false);
    }
  };
  /* Desk drawer opens only when needed/tapped. Opening it collapses
     the left sidebar if open so the chat shifts left animated;
     closing restores the sidebar state from before the desk. */
  const openDesk = () => {
    if (!deskOpen) {
      sidebarBeforeDesk.current = sidebarOpen;
      if (sidebarOpen) setSidebarOpen(false);
    }
    setMobileNav(false);
    setDeskOpen(true);
  };
  const closeDesk = useCallback(() => {
    setDeskOpen(false);
    if (sidebarBeforeDesk.current !== null) {
      setSidebarOpen(sidebarBeforeDesk.current);
      sidebarBeforeDesk.current = null;
    }
  }, []);
  const goScene = (s: Scene) => {
    if (s !== "report") closeDesk();
    setScene(s);
    if (s !== "sit" && s !== "report") scrollTop();
  };
  const goTab = (next: Tab) => {
    setTab(next);
    if (next === "people" || next === "notebook") goScene("notebook");
    else goScene("sit");
    if (next === "sam") window.setTimeout(() => composerRef.current?.focus(), 60);
  };

  const sendTalk = (e: React.FormEvent) => {
    e.preventDefault();
    const text = talk.trim();
    if (pendingAttachments.length) {
      const files = pendingAttachments.map((a) => a.file);
      pendingAttachments.forEach((a) => { if (a.thumb) URL.revokeObjectURL(a.thumb); });
      setPendingAttachments([]);
      setTalk("");
      void handleFiles(files);
      return;
    }
    if (!text) return;
    setTalk("");
    const lines = text.split("\n").filter((l) => l.trim());
    /* Chat stays chat, even for multiline text or a colon. Only the
       explicit Read pill (or an attachment) sends words to review. */
    if (composerMode === "read") {
      setComposer(text);
      say("Here, read this.", "Across the desk it goes. Review it first, strike anything you do not want me to see, then I read.");
      setReviewLines(lines.map((l) => ({ text: l, keep: true })));
      goScene("review");
      return;
    }
    if (pinned && report && scene === "report" && !/watch you work|brief me|notebook/i.test(text)) {
      void askSam(text);
      return;
    }
    if (/\b(bye|goodbye|see you|good night|gtg)\b/i.test(text)) showMoment("goodbye", 5000);
    if (/watch you work|show me how you work|prove it/i.test(text)) { say(text, "Then give me real words, not a performance. Paste the thread, drop the screenshot, and judge the working."); return; }
    if (/brief me|before (a|the) call|meeting coming|interview coming/i.test(text)) { say(text, "Good instinct. Two lines is all I need: who you are facing, and what feels off. I deal the cards, you keep the call."); goScene("brief"); return; }
    if (/draft|write (a|the) message|help me reply/i.test(text)) { say(text, "Then we write it together. Tell me who it is for and the one true thing you need to say. You approve, you send. I never send anything."); goScene("draft"); return; }
    if (/notebook|who do you remember|people you remember/i.test(text)) { say(text, people.length ? "Open it. Everyone there came from your own words, and you can forget anyone in one tap." : "Blank page so far. I invent no one. Mention someone twice and I will start noticing with you."); goScene("notebook"); return; }
    if (/talk to you|voice|call you|speak to you/i.test(text)) { say(text, "I would like that too. Real voice only, no robot reading my lines. The panel is open; if my voice is not wired today, it will tell you plainly."); openVoice(); return; }
    void askSam(text);
  };

  const submitBrief = () => {
    if (!briefWho.trim()) { setNotice("Sam needs a name, or at least a role. Who are you facing?"); return; }
    setNotice("");
    const returning = people.some((p) => p.name.toLowerCase() === briefWho.trim().toLowerCase());
    rememberPerson(briefWho, briefOff, `Brief${briefWhen.trim() ? ` · ${briefWhen.trim()}` : ""}`);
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
    if (draftWho.trim()) rememberPerson(draftWho, "Draft written in the office.", "Draft written with Sam");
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
  const openReport = (rep: Report, samLine: string, pinnedOverride?: Pinned | null) => {
    /* Follow-up starts in Chat, never stale Read mode. */
    setComposerMode("chat");
    showMoment("milestone", 5000);
    const samTurnId = tid();
    const caseTurns = [...turns, { id: tid(), kind: "user" as const, text: "What do you see, Sam?" }, { id: samTurnId, kind: "sam" as const, text: samLine }];
    const existing = cases.find((c) => c.id === activeCaseRef.current);
    const derivedTitle = existing?.titleLocked && existing.title
      ? existing.title
      : deriveTopicTitle({ text: (pinnedOverride ?? pinned)?.transcript || "", report: rep, label: rep.label, fallback: "Thread read" });
    const titledReport = { ...rep, label: derivedTitle };
    const item: CaseItem = {
      id: existing?.id || `case-${Date.now()}`, label: derivedTitle, title: derivedTitle,
      titleLocked: existing?.titleLocked, kind: "case", when: existing?.when || Date.now(), report: titledReport,
      pinned: (pinnedOverride ?? pinned) ? { ...(pinnedOverride ?? pinned)!, label: derivedTitle, thumbs: [] } : null, turns: caseTurns,
    };
    activeCaseRef.current = item.id;
    setActiveCaseId(item.id);
    setDeskOpen(false);
    sidebarBeforeDesk.current = null;
    if (rep.label && rep.label !== "Pasted thread") rememberPerson(rep.label, "Thread read in the office.", derivedTitle, item.id);
    setCases((prev) => { const next = [item, ...prev.filter((c) => c.id !== item.id)].slice(0, 30); try { window.localStorage.setItem(CASES_KEY, JSON.stringify(next)); } catch { /* ignore */ } return next; });
    setReport(titledReport);
    setTurns(caseTurns);
    setDeskPromptTurnId(samTurnId);
    goScene("report");
  };
  const stageFiles = (files: File[]) => {
    if (!files.length) return;
    setUploadMenuOpen(false);
    const unsupported = files.filter((f) => !isSupportedFile(f));
    if (unsupported.length) {
      const names = unsupported.map((f) => f.name).join(", ");
      setNotice(`Sam cannot read ${names} yet. Screenshots, PDF, Word .docx, or plain text work. Paste the words and he reads them properly.`);
    }
    const usable = files.filter(isSupportedFile);
    if (!usable.length) return;
    setComposerMode("read");
    callSamBack();
    setPendingAttachments((prev) => {
      let imgCount = prev.filter((a) => a.file.type.startsWith("image/")).length;
      let docCount = prev.filter((a) => isDocFile(a.file)).length;
      const next = [...prev];
      for (const file of usable) {
        if (isDocFile(file)) { if (docCount >= 1) continue; docCount++; }
        else if (imgCount >= 3) continue;
        else imgCount++;
        next.push({ id: `${file.name}-${file.size}-${Date.now()}-${next.length}`, file, thumb: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined });
      }
      if (next.length === prev.length) setNotice("Sam takes up to 3 screenshots, or one document, at a time.");
      else if (!unsupported.length) setNotice("");
      return next;
    });
  };
  const pasteConversation = async () => {
    setUploadMenuOpen(false);
    setComposerMode("read");
    callSamBack();
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) { setTalk(text); setNotice(""); }
      else setNotice("Clipboard looks empty. Paste the conversation in the box.");
    } catch {
      setNotice("Paste the conversation in the box with Ctrl+V. Sam reads it after your review.");
    }
    composerRef.current?.focus();
  };
  const removeAttachment = (id: string) => setPendingAttachments((prev) => {
    const gone = prev.find((a) => a.id === id);
    if (gone?.thumb) URL.revokeObjectURL(gone.thumb);
    return prev.filter((a) => a.id !== id);
  });
  const clearAttachments = useCallback(() => {
    setPendingAttachments((prev) => {
      prev.forEach((a) => { if (a.thumb) URL.revokeObjectURL(a.thumb); });
      return [];
    });
  }, []);
  /* Dragging a file anywhere over the canvas arms the composer
     drop state; dropping anywhere hands it to Sam. Esc clears a
     staged attachment from anywhere. */
  const stageFilesRef = useRef(stageFiles);
  stageFilesRef.current = stageFiles;
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes("Files");
    const onEnter = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; setDragOver(true); };
    const onOver = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const onLeave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setDragOver(false); };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; setDragOver(false);
      stageFilesRef.current(Array.from(e.dataTransfer?.files || []));
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") clearAttachments(); };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("keydown", onKey);
    };
  }, [clearAttachments]);
  useEffect(() => {
    if (!uploadMenuOpen && !samMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest(".composer-upload-wrap")) setUploadMenuOpen(false);
      if (!t.closest(".composer-sam-wrap")) setSamMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setUploadMenuOpen(false); setSamMenuOpen(false); } };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("pointerdown", onDown); window.removeEventListener("keydown", onKey); };
  }, [uploadMenuOpen, samMenuOpen]);
  const handleFiles = async (files: File[]) => {
    if (!files.length || extracting) return;
    callSamBack();
    setExtracting("Sam is looking at what you dropped...");
    setNotice("");
    const thumbs = files.filter((f) => f.type.startsWith("image/")).slice(0, 3).map((f) => URL.createObjectURL(f));
    try {
      const { results, errors } = await extractFiles(files, setExtracting);
      if (!results.length) {
        setNotice(errors.join(" ") || "Sam could not read that. Paste the text and he reads it properly.");
        say("Here, look at this.", errors[0] || "I could not read clear words in that, and I will not pretend otherwise. Paste the text and I read it properly.");
        return;
      }
      const text = results.map((r) => r.text).join("\n");
      const label = results.map((r) => r.name).join(", ");
      setPinned({ label, transcript: text, pages: results.flatMap((r) => r.pages), thumbs });
      setComposer(text);
      setReviewLines(text.split("\n").filter((l) => l.trim()).map((l) => ({ text: l, keep: true })));
      say(`Here, read this. (${label})`,
        `Got it. I pulled the words out on your device, nothing left it. Review every line, strike what I should not see, then I read.${errors.length ? " " + errors.join(" ") : ""}`);
      goScene("review");
    } finally { setExtracting(""); }
  };
  const submitRead = async () => {
    const transcript = reviewedText();
    if (!transcript || isReading) return;
    setIsReading(true); setNotice("");
    try {
      const gated = await privacy.sendProtectedText({
        text: transcript,
        source: pinned?.thumbs.length ? "extracted_file" : "pasted_conversation",
        sendFn: (redacted) => beta.executeWithBetaRecovery(() => fetch("/api/read", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-doksim-session": doksimSessionId() },
          body: JSON.stringify({
            transcript: redacted.text, targetName: mask ? "" : targetName, contextType, userHunch,
            redaction_confirmed: redacted.redaction_confirmed,
            redaction_version: redacted.redaction_version,
            redaction_overrides: redacted.redaction_overrides,
            register: { primaryAxis: "BOLD", edgeAxis: "BLUNT", directAxis: "DIRECT", trustAxis: userHunch.trim() ? "TESTING" : "TRUSTING" },
          }),
        })),
      });
      if (gated.cancelled || !gated.response) {
        setNotice(gated.calmError || "Nothing was sent. Your reviewed words are untouched.");
        return;
      }
      const res = gated.response;
      const data = (await res.json()) as { read?: SamReadResponse; message?: string };
      if (!res.ok || !data.read) {
        /* Honest failure only. A failed live read never becomes a
           local-read desk card. Reviewed words stay untouched. */
        setNotice(data.message || "That read did not come through cleanly. Your reviewed words are untouched. Try once more.");
      } else {
        const note = pickEarnedCaseFile(data.read, contextType, Boolean(userHunch.trim()));
        unlockFile(note.id);
        setComposer("");
        const livePinned: Pinned = { label: deriveTopicTitle({ text: transcript, label: targetName && !mask ? targetName : "", fallback: "Thread read" }), transcript, pages: pinned?.pages?.length ? pinned.pages : [transcript], thumbs: pinned?.thumbs || [] };
        setPinned(livePinned);
        openReport({ read: data.read, offline: false, note, label: targetName && !mask ? targetName : "Pasted thread" },
          [
            data.read.clues[0] ? `The line I keep coming back to: “${data.read.clues[0].quote}”` : "No exact line is strong enough on its own yet.",
            `${data.read.the_read.wants[0]?.claim || data.read.the_read.fears[0]?.claim || "Not enough proof for a clear meaning yet."}${data.read.the_read.wants[0]?.is_guess || data.read.the_read.fears[0]?.is_guess ? " This is a guess, not proof." : ""}`,
            data.read.next_move.options[0]
              ? `If you reply, keep it simple: “${data.read.next_move.options[0].text}”`
              : "Wait. Ask for one clear fact before you decide.",
            "Full breakdown is ready when you want it.",
          ].join("\n"), livePinned);
      }
    } catch {
      setNotice("That read did not come through cleanly. Your reviewed words are untouched. Try once more.");
    } finally { setIsReading(false); }
  };

  const newConversation = () => {
    setComposerMode("chat");
    activeCaseRef.current = null; setActiveCaseId(null); setEditingCaseId(null); setReport(null); setPinned(null); setComposer(""); setTalk(""); setNotice("");
    pendingAttachments.forEach((a) => { if (a.thumb) URL.revokeObjectURL(a.thumb); });
    setPendingAttachments([]); setDeskOpen(false); setDeskPromptTurnId(null); sidebarBeforeDesk.current = null; setSidebarOpen(true); setPrefsOpen(false);
    setTurns([{ id: 1, kind: "sam", text: "I am Sam. Show me the conversation you keep rereading, or just talk." }]);
    setTab("today"); goScene("sit"); setMobileNav(false);
    window.setTimeout(() => composerRef.current?.focus(), 60);
  };
  const openCase = (item: CaseItem) => {
    setComposerMode("chat");
    activeCaseRef.current = item.id;
    setActiveCaseId(item.id); setEditingCaseId(null); setReport(item.report); setPinned(item.pinned); setDeskOpen(false); setDeskPromptTurnId(null); sidebarBeforeDesk.current = null;
    setTurns(item.turns?.length ? item.turns : [
      { id: 1, kind: "sam", text: "I am Sam. Show me the conversation you keep rereading, or just talk." },
      { id: tid(), kind: "user", text: "What do you see, Sam?" },
      { id: tid(), kind: "sam", text: "Ask me here, or use Desk in the header when you want the full working." },
    ]);
    setMobileNav(false); setPrefsOpen(false); goScene(item.report ? "report" : "sit");
  };
  const sidebarBody = (collapsed: boolean, instance = "desktop") => (
    <div className="flex flex-col gap-1 h-full min-h-0">
      <div className={`flex items-center gap-2 px-2 pt-1 pb-3 ${collapsed ? "justify-center" : ""}`}>
        {!collapsed && <span className="font-serif font-bold text-[19px] tracking-tight">Doksim</span>}
        <button type="button" className="btn-quiet !p-2 ml-auto" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          onClick={() => { setSidebarOpen(!sidebarOpen); setMobileNav(false); }}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="4" /><path d="M9.5 4v16" /></svg>
        </button>
      </div>
      <button type="button" onClick={newConversation} aria-label="New conversation"
        className={`flex items-center gap-2.5 rounded-full border border-hairline bg-surface px-3.5 py-2.5 text-[13.5px] font-semibold hover:border-accent ${collapsed ? "justify-center !px-2" : ""}`}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        {!collapsed && "New conversation"}
      </button>
      {!collapsed && <p className="journal-margin px-2 pt-4 pb-1">Conversations</p>}
      <nav aria-label="Conversations and cases" className="flex-1 min-h-0 overflow-y-auto space-y-0.5 pr-0.5">
        {cases.length === 0 && !collapsed && <p className="px-2 py-2 text-[12.5px] text-ink-muted leading-snug">No conversations yet. Talk to Sam or drop a thread and it will live here.</p>}
        {cases.map((item) => {
          const title = caseTitle(item);
          const editing = editingCaseId === item.id && !collapsed;
          return (
            <div key={item.id} className={`group relative flex items-center rounded-[16px] ${activeCaseId === item.id ? "bg-accent-tint" : "hover:bg-surface-muted"}`}>
              {editing ? (
                <form className="flex-1 min-w-0 px-2 py-1.5" onSubmit={(e) => { e.preventDefault(); renameCase(item.id, renameDraft); }}>
                  <label className="sr-only" htmlFor={`rename-${instance}-${item.id}`}>Rename conversation</label>
                  <input id={`rename-${instance}-${item.id}`} value={renameDraft} autoFocus maxLength={64}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setEditingCaseId(null); } }}
                    onBlur={() => { if (editingCaseId === item.id) renameCase(item.id, renameDraft); }}
                    className="w-full min-w-0 rounded-[12px] border border-accent bg-surface px-2.5 py-2 text-[13.5px] font-medium outline-none" />
                  <span className="block px-1 pt-1 text-[10.5px] text-ink-muted">Enter saves · Esc cancels</span>
                </form>
              ) : (
                <>
                  <button type="button" onClick={() => openCase(item)} title={title}
                    aria-current={activeCaseId === item.id ? "true" : undefined}
                    className={`flex-1 min-w-0 text-left rounded-[16px] px-3 py-2.5 ${collapsed ? "flex justify-center !px-2" : ""}`}>
                    {collapsed ? <span aria-hidden="true" className="w-2 h-2 rounded-full bg-accent inline-block" /> : <>
                      <span className="block text-[13.5px] font-medium truncate">{title}</span>
                      <span className="block text-[11px] text-ink-muted mt-0.5">{new Date(item.when).toLocaleDateString(undefined, { day: "numeric", month: "short" })} · {item.report ? "case" : "chat"}</span>
                    </>}
                  </button>
                  {!collapsed && (
                    <button type="button" aria-label={`Rename ${title}`} title="Rename"
                      onClick={(e) => { e.stopPropagation(); setRenameDraft(title); setEditingCaseId(item.id); }}
                      className="mr-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-muted opacity-100 hover:bg-surface hover:text-accent focus-visible:opacity-100 lg:opacity-0 lg:group-hover:opacity-100">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })}
      </nav>
      <div className="border-t border-hairline pt-2 space-y-0.5">
        <button type="button" aria-label="Notebook" onClick={() => { setTab("notebook"); goScene("notebook"); setMobileNav(false); }}
          className={`w-full flex items-center gap-2.5 rounded-[16px] px-3 py-2.5 text-[13.5px] hover:bg-surface-muted ${collapsed ? "justify-center !px-2" : ""}`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M5 4a2 2 0 0 1 2-2h12v18H7a2 2 0 0 0-2 2z" /><path d="M5 18a2 2 0 0 1 2-2h12" /></svg>
          {!collapsed && <>Notebook{people.length > 0 && <span className="ml-auto inline-flex items-center gap-1.5"><span aria-hidden="true" className="sidebar-entry-dot" /><span className="text-[11px] text-ink-muted">{people.length}</span></span>}</>}
          {collapsed && people.length > 0 && <span aria-hidden="true" className="sidebar-entry-dot" />}
        </button>
        <button type="button" aria-label="People Sam remembers" onClick={() => { setTab("people"); goScene("notebook"); setMobileNav(false); }}
          className={`w-full flex items-center gap-2.5 rounded-[16px] px-3 py-2.5 text-[13.5px] hover:bg-surface-muted ${collapsed ? "justify-center !px-2" : ""}`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2" /><path d="M3.5 20c.6-3.2 2.7-5 5.5-5s4.9 1.8 5.5 5M16 5.5a3.2 3.2 0 0 1 0 5.6M17.5 15.4c1.7.7 2.7 2.2 3 4.6" /></svg>
          {!collapsed && <>People{people.length > 0 && <span className="ml-auto inline-flex items-center gap-1.5"><span aria-hidden="true" className="sidebar-entry-dot" /><span className="text-[11px] text-ink-muted">{people.length}</span></span>}</>}
          {collapsed && people.length > 0 && <span aria-hidden="true" className="sidebar-entry-dot" />}
        </button>
        <div className="relative">
          <button type="button" aria-label="Preferences" aria-expanded={prefsOpen} onClick={() => setPrefsOpen(!prefsOpen)}
            className={`w-full flex items-center gap-2.5 rounded-[16px] px-3 py-2.5 text-[13.5px] hover:bg-surface-muted ${collapsed ? "justify-center !px-2" : ""}`}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></svg>
            {!collapsed && "Preferences"}
          </button>
          {prefsOpen && (
            <div role="dialog" aria-label="Preferences" className={`absolute bottom-full mb-2 z-30 w-[220px] border border-hairline bg-surface rounded-[20px] p-3 space-y-2 scene-enter ${collapsed ? "left-0" : "left-0"}`}>
              <p className="journal-margin">Preferences</p>
              <button type="button" aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`} onClick={toggleTheme}
                className="w-full flex items-center justify-between rounded-[14px] px-3 py-2.5 text-[13.5px] hover:bg-surface-muted border border-hairline">
                <span>Theme</span><span className="text-ink-muted">{theme === "light" ? "Light" : "Dark"}</span>
              </button>
              <button type="button" onClick={() => { setPrefsOpen(false); setPrivacySettingsOpen(true); }}
                className="w-full flex items-center justify-between rounded-[14px] px-3 py-2.5 text-[13.5px] hover:bg-surface-muted border border-hairline">
                <span>Privacy &amp; data</span><span className="text-ink-muted">Open</span>
              </button>
              <p className="text-[12px] leading-snug text-ink-muted px-1">Cases and notebook stay on this device. Your Google account only opens the door.</p>
              <button type="button" className="btn-quiet !py-1" onClick={() => setPrefsOpen(false)}>Close</button>
            </div>
          )}
        </div>
        {auth.state === "user" && (
          <div className={`flex items-center gap-2.5 rounded-[16px] px-3 py-2.5 ${collapsed ? "justify-center !px-2" : ""}`} aria-label="Your account">
            {auth.user.picture ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={auth.user.picture} alt="" width={26} height={26} className="rounded-full shrink-0" referrerPolicy="no-referrer" />
            ) : (
              <span aria-hidden="true" className="w-[26px] h-[26px] rounded-full bg-accent text-white flex items-center justify-center text-[12px] font-bold shrink-0">
                {auth.user.name.slice(0, 1).toUpperCase()}
              </span>
            )}
            {!collapsed && (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold truncate">{auth.user.name}</span>
                  <span className="block text-[11px] text-ink-muted truncate">{auth.user.email}</span>
                </span>
                <button type="button" onClick={signOut} className="btn-quiet !px-2 !py-1 text-[12px] shrink-0">Sign out</button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
  /* Honest presence: each state is a real event, never decoration. */
  const samState: SamState = presence !== "present" ? presence
    : voiceOpen && voiceStatus === "speaking" ? "speaking"
    : playing ? "speaking"
    : isReading || chatPending || (voiceOpen && voiceStatus === "thinking") ? "thinking"
    : voiceOpen && (voiceStatus === "listening" || voiceStatus === "connecting") ? "listening"
    : moment ? moment
    : noticing ? "noticing"
    : (composerFocus || talk.trim() || composer.trim()) ? "listening"
    : scene === "review" ? "waiting"
    : arrival;
  /* Hero Sam only on the clean home. After the first message or
     any scene change he shrinks into the compact thread header. */
  const started = turns.length > 1 || scene !== "sit" || Boolean(report);
  const activeItem = cases.find((c) => c.id === activeCaseId) || null;
  const activeTitle = activeItem ? caseTitle(activeItem) : report ? deriveTopicTitle({ text: pinned?.transcript || "", report, label: report.label }) : "";
  useEffect(() => {
    if ((scene === "sit" || scene === "report") && turns.length > 1) scrollThreadBottom();
  }, [turns.length, scene, scrollThreadBottom]);
  const talkComposer = (id: string, placeholder: string) => {
    const hasContent = Boolean(talk.trim()) || pendingAttachments.length > 0;
    const expanded = pendingAttachments.length > 0 || talk.includes("\n") || talk.length > 88;
    const effectivePlaceholder = dragOver ? "Drop to hand Sam"
      : composerMode === "read" ? "Paste a conversation, or drop screenshots or a PDF"
      : placeholder;
    return (
    <div>
    <form onSubmit={sendTalk} aria-label="Ask Sam: chat, or read a conversation"
      data-drop={dragOver ? "true" : undefined}
      data-mode={composerMode}
      data-expanded={expanded ? "true" : undefined}
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }} onDragLeave={() => setDragOver(false)}
      onDrop={(e) => { e.preventDefault(); setDragOver(false); stageFiles(Array.from(e.dataTransfer.files)); }}
      className={`composer-shell border bg-surface ${dragOver ? "border-accent" : "border-hairline"}`}>
      {dragOver && <p className="composer-drop-cue" role="status">Drop to hand Sam</p>}
      {(pendingAttachments.length > 0 || (composerMode === "read" && talk.split("\n").filter((l) => l.trim()).length >= 3)) && (
        <div aria-label="Attachment tray" className="composer-tray">
          {pendingAttachments.map((a) => (
            <span key={a.id} className="inline-flex items-center gap-2 border border-hairline bg-paper rounded-full pl-1.5 pr-1 py-1 text-[12px] max-w-full">
              {a.thumb ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.thumb} alt="" className="w-7 h-7 rounded-full object-cover border border-hairline" />
              ) : <span aria-hidden="true" className="journal-margin px-1">{(a.file.name.match(/\.([a-z0-9]+)$/i)?.[1] || "FILE").toUpperCase().slice(0, 4)}</span>}
              <span className="truncate max-w-[160px]">{a.file.name}</span>
              <span className="text-ink-muted">{Math.max(1, Math.round(a.file.size / 1024))} KB</span>
              <button type="button" aria-label={`Remove ${a.file.name}`} onClick={() => removeAttachment(a.id)}
                className="w-6 h-6 rounded-full hover:bg-surface-muted text-ink-secondary" >×</button>
            </span>
          ))}
          {composerMode === "read" && talk.split("\n").filter((l) => l.trim()).length >= 3 && (
            <span className="inline-flex items-center gap-2 border border-dashed border-hairline bg-paper rounded-full px-2.5 py-1.5 text-[12px]">
              Pasted thread · {talk.split("\n").filter((l) => l.trim()).length} lines
              <button type="button" aria-label="Remove pasted thread" onClick={() => setTalk("")} className="w-6 h-6 rounded-full hover:bg-surface-muted text-ink-secondary">×</button>
            </span>
          )}
          {pendingAttachments.length > 0 && <span className="composer-status self-center">Press send and Sam reads {pendingAttachments.length === 1 ? "it" : "them"} after your review.</span>}
        </div>
      )}
      <div className="composer-row">
        <div className="composer-upload-wrap shrink-0">
          <button type="button" className="composer-tool" aria-label="Add to Sam: image, document, file, or paste" title="Add image, document, or file"
            aria-expanded={uploadMenuOpen} aria-haspopup="menu"
            onMouseEnter={() => setHoverCue("attach")} onMouseLeave={() => setHoverCue(null)}
            onFocus={() => setHoverCue("attach")} onBlur={() => setHoverCue(null)}
            onClick={() => { setUploadMenuOpen(!uploadMenuOpen); setSamMenuOpen(false); }}>
            <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          <input ref={imageInputRef} type="file" accept="image/*" multiple className="sr-only" aria-label="Upload screenshots for Sam"
            onChange={(e) => { stageFiles(Array.from(e.target.files || [])); e.target.value = ""; }} />
          <input ref={docInputRef} type="file" accept=".pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.log,application/pdf,text/plain" className="sr-only" aria-label="Upload a document for Sam"
            onChange={(e) => { stageFiles(Array.from(e.target.files || [])); e.target.value = ""; }} />
          <input ref={anyInputRef} type="file" multiple className="sr-only" aria-label="Upload any file for Sam"
            onChange={(e) => { stageFiles(Array.from(e.target.files || [])); e.target.value = ""; }} />
          {uploadMenuOpen && (
            <div role="menu" aria-label="Add to Sam" className="composer-upload-menu scene-enter">
              <button type="button" role="menuitem" onClick={() => { setUploadMenuOpen(false); imageInputRef.current?.click(); }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" /><circle cx="9" cy="10" r="1.6" /><path d="m5 17 4.5-4.5 3 3L17 11l2 2" /></svg>
                <span><strong>Image / screenshot</strong><small>Up to 3 chat screenshots</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => { setUploadMenuOpen(false); docInputRef.current?.click(); }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v4h4M10 12h5M10 16h5" /></svg>
                <span><strong>Document / PDF</strong><small>PDF, Word, or text file</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => { setUploadMenuOpen(false); anyInputRef.current?.click(); }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V4m0 0 4 4m-4-4L8 8" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
                <span><strong>File / anything</strong><small>Add anything, Sam says if he can read it</small></span>
              </button>
              <button type="button" role="menuitem" onClick={() => void pasteConversation()}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="6" y="4" width="12" height="17" rx="2" /><path d="M9 4a3 3 0 0 1 6 0M9 11h6M9 15h4" /></svg>
                <span><strong>Paste conversation</strong><small>From your clipboard, review first</small></span>
              </button>
            </div>
          )}
        </div>
        <label className="sr-only" htmlFor={id}>Ask Sam</label>
        <textarea id={id} ref={composerRef} rows={1} value={talk} onChange={(e) => { setTalk(e.target.value); callSamBack(); }}
          onFocus={() => { setComposerFocus(true); if (autoFocusRef.current) { autoFocusRef.current = false; } else callSamBack(); }}
          onClick={() => callSamBack()}
          onBlur={() => setComposerFocus(false)}
          onPaste={(e) => { const fs = Array.from(e.clipboardData.files); if (fs.length) { e.preventDefault(); stageFiles(fs); } }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); sendTalk(e); }
            if (e.key === "Escape") { clearAttachments(); setSamMenuOpen(false); setUploadMenuOpen(false); }
          }}
          placeholder={effectivePlaceholder}
          aria-describedby={`${id}-hint`}
          className="field composer-input" />
        <span id={`${id}-hint`} className="sr-only">Enter to send. Shift plus Enter for a new line.</span>
        <div className="composer-sam-wrap shrink-0">
          <button type="button" className="composer-sam" aria-label={`Sam mode: ${composerMode === "chat" ? "Chat" : "Read"}. Change mode`}
            aria-expanded={samMenuOpen} aria-haspopup="menu" onClick={() => setSamMenuOpen(!samMenuOpen)}>
            <span aria-hidden="true" className="composer-sam-dot" />
            <span>Sam</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
          {samMenuOpen && (
            <div role="menu" aria-label="Sam mode" className="composer-sam-menu scene-enter">
              <button type="button" role="menuitemradio" aria-checked={composerMode === "chat"}
                onClick={() => { setComposerMode("chat"); setSamMenuOpen(false); composerRef.current?.focus(); }}>
                <span aria-hidden="true" className="composer-sam-dot" /> Sam · Chat
              </button>
              <button type="button" role="menuitemradio" aria-checked={composerMode === "read"}
                onClick={() => { setComposerMode("read"); setSamMenuOpen(false); composerRef.current?.focus(); }}>
                <span aria-hidden="true" className="composer-sam-dot" /> Sam · Read
              </button>
            </div>
          )}
        </div>
        <button type="button" className="composer-tool shrink-0" aria-label="Talk to Sam by voice" title="Voice"
          onMouseEnter={() => setHoverCue("voice")} onMouseLeave={() => setHoverCue(null)}
          onFocus={() => setHoverCue("voice")} onBlur={() => setHoverCue(null)}
          onClick={() => { openVoice(); }}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
        </button>
        {hasContent && (
          <button type="submit" aria-label="Say it" title="Send" className="composer-send shrink-0 scene-enter">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          </button>
        )}
      </div>
      {(extracting || voiceNotice || notice) && (
        <p className="composer-status composer-status-line" role="status">
          {extracting || voiceNotice || notice}
        </p>
      )}
    </form>
    <p className="composer-privacy">Local device · Reads only what you show</p>
    </div>
    );
  };

  if (auth.state !== "user") {
    const authBusy = auth.state === "loading" || authRedirecting;
    return (
      <div className="app-shell auth-shell bg-paper text-ink">
        <header className="auth-topbar">
          <p className="auth-wordmark">Doksim</p>
          <button type="button" className="auth-theme" onClick={toggleTheme}
            aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}>
            {theme === "light" ? "Dark" : "Light"}
          </button>
        </header>
        <main className="auth-layout scene-enter" aria-label="Sign in to Doksim">
          <section className="auth-story" aria-label="Sam Bennett">
            <div className="auth-sam-wrap">
              <SamMark size={176} state={authBusy ? "thinking" : "idle"} still label="Sam Bennett, present" onPlaybackStuck={handleSamStuck} />
              <span className="auth-presence"><span aria-hidden="true" />Sam Bennett is in</span>
            </div>
            <p className="eyebrow">A read is a guess with evidence</p>
            <h1>Show Sam the conversation you keep rereading.</h1>
            <p className="auth-lede">Sign in once. Then paste a thread, drop screenshots, or talk it through before you reply.</p>
            <ul className="auth-trust">
              <li><strong>Only what you show</strong><span>Sam reads the words you choose to bring.</span></li>
              <li><strong>Evidence, not verdicts</strong><span>Quotes first. Guess labels, never percentages.</span></li>
              <li><strong>Your account opens the door</strong><span>Cases and notebook stay on this device.</span></li>
            </ul>
          </section>
          <section className="auth-card" aria-labelledby="auth-title">
            <p className="eyebrow">Private office</p>
            <h2 id="auth-title">{auth.state === "setup" ? "Sam's door is not fitted yet." : auth.state === "loading" ? "Sam is checking the door." : "Welcome in."}</h2>
            <p className="auth-card-copy">
              {auth.state === "setup"
                ? "Google sign-in is not configured on the server yet, so the office stays closed rather than open to everyone."
                : auth.state === "loading"
                  ? "One moment while Sam checks whether you are already signed in."
                  : "Continue with Google to use Sam chat, thread reads, and voice. No password to create or remember."}
            </p>
            {auth.state === "guest" && auth.error && (
              <p className="auth-error" role="alert">{auth.error}</p>
            )}
            {auth.state === "guest" && (
              <a href="/api/auth/google" aria-disabled={authRedirecting || undefined}
                onClick={(e) => { if (authRedirecting) e.preventDefault(); else setAuthRedirecting(true); }}
                className={`auth-google ${authRedirecting ? "auth-google-busy" : ""}`}>
                {authRedirecting ? <span className="auth-spinner" aria-hidden="true" /> : (
                  <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>
                )}
                {authRedirecting ? "Opening Google..." : "Continue with Google"}
              </a>
            )}
            {auth.state === "loading" && (
              <div className="auth-loading" role="status"><span className="auth-spinner" aria-hidden="true" />Checking your session</div>
            )}
            <div className="auth-divider"><span>Google sign-in only</span></div>
            <p className="auth-fineprint">By continuing, you agree to the <a href="/terms">Terms of Service</a> and acknowledge the <a href="/privacy">Privacy Policy</a>. Sam never sends a reply for you.</p>
          </section>
        </main>
        <footer className="auth-footer">Doksim · Sam reads only what you show him</footer>
      </div>
    );
  }

  return (
    <div className="app-shell bg-paper text-ink flex" data-desk-open={deskOpen ? "true" : undefined} data-started={started ? "true" : undefined}>
      {/* Left sidebar: persistent in the fixed shell, collapsible. */}
      <aside aria-label="Sidebar" data-sidebar={sidebarOpen ? "open" : "collapsed"}
        className={`hidden lg:flex flex-col shrink-0 h-full min-h-0 border-r border-hairline bg-surface/60 px-3 py-3 transition-[width] duration-500 ${sidebarOpen ? "w-[264px]" : "w-[68px]"}`}>
        {sidebarBody(!sidebarOpen)}
      </aside>
      {mobileNav && (
        <div className="lg:hidden fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label="Menu">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/35 overlay-enter" onClick={() => setMobileNav(false)} />
          <aside aria-label="Sidebar" className="absolute left-0 top-0 h-full w-[280px] max-w-[85vw] bg-surface border-r border-hairline px-3 py-3 mobile-drawer-enter shadow-[var(--shadow-lift)]">
            {sidebarBody(false, "mobile")}
          </aside>
        </div>
      )}
      {/* Centre chat column: shifts left animated as the desk opens. */}
      <div className="chat-column flex-1 min-w-0 h-full min-h-0 flex flex-col">
      <header className="thread-header shrink-0 bg-paper/95 border-b border-hairline/60">
        <div className={`mx-auto px-3 sm:px-4 flex items-center gap-2.5 transition-[max-width] duration-500 ${deskOpen ? "max-w-[700px]" : "max-w-[800px]"} ${started ? "h-[68px]" : "h-12"}`}>
          <button type="button" className="btn-quiet !p-2 lg:hidden shrink-0" aria-label="Open menu" onClick={() => setMobileNav(true)}>
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          </button>
          {started ? (
            <div className="flex items-center gap-2.5 min-w-0 scene-enter">
              <SamMark size={56} state={samState} label="Sam Bennett, present" onPlaybackStuck={handleSamStuck} />
              <div className="min-w-0">
                <p className="font-serif font-semibold text-[17px] leading-tight truncate">Sam Bennett</p>
                <p className="flex min-w-0 items-center gap-2">
                  <SamPresence state={samState} cue={hoverCue} />
                  {activeTitle && <span className="min-w-0 truncate text-[12px] text-ink-muted" title={activeTitle}>· {activeTitle}</span>}
                </p>
              </div>
            </div>
          ) : (
            <h1 className="font-serif font-bold text-[18px] tracking-tight lg:hidden">Doksim</h1>
          )}
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {beta.status?.gateEnabled && beta.status.member && (
              <button type="button" className="btn-quiet !py-2 !px-3 !text-[13px]" onClick={beta.openFeedback}>
                Beta feedback
              </button>
            )}
            {report && (
              <button type="button" className="btn-secondary !py-2 !px-3.5 !text-[13px]" aria-label={deskOpen ? "Close desk drawer" : "Open desk drawer"} aria-expanded={deskOpen}
                onClick={() => deskOpen ? closeDesk() : openDesk()}>
                {deskOpen ? "Close desk" : "Desk"}
              </button>
            )}
            <div className="lg:hidden relative">
              <button type="button" className="btn-quiet !p-2" aria-label="Preferences" aria-expanded={prefsOpen} onClick={() => setPrefsOpen(!prefsOpen)}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></svg>
              </button>
              {prefsOpen && (
                <div role="dialog" aria-label="Preferences" className="absolute right-0 top-full mt-1 z-30 w-[220px] border border-hairline bg-surface rounded-[20px] p-3 space-y-2 scene-enter">
                  <p className="journal-margin">Preferences</p>
                  <button type="button" aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`} onClick={toggleTheme}
                    className="w-full flex items-center justify-between rounded-[14px] px-3 py-2.5 text-[13.5px] hover:bg-surface-muted border border-hairline">
                    <span>Theme</span><span className="text-ink-muted">{theme === "light" ? "Light" : "Dark"}</span>
                  </button>
                  <button type="button" onClick={() => { setPrefsOpen(false); setPrivacySettingsOpen(true); }}
                    className="w-full flex items-center justify-between rounded-[14px] px-3 py-2.5 text-[13.5px] hover:bg-surface-muted border border-hairline">
                    <span>Privacy &amp; data</span><span className="text-ink-muted">Open</span>
                  </button>
                  <p className="text-[12px] leading-snug text-ink-muted px-1">Cases and notebook stay on this device.</p>
                  <button type="button" className="btn-quiet !py-1" onClick={() => setPrefsOpen(false)}>Close</button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <BetaLimitNotice
        visible={beta.limitNotice.visible}
        reason={beta.limitNotice.reason}
        resetLabel={beta.limitNotice.resetLabel}
        onDismiss={beta.dismissLimitNotice}
      />
      {/* Internally scrolling compact thread. Document never scrolls. */}
      <div ref={mainRef} data-thread-scroll="true" className="thread-scroll flex-1 min-h-0 overflow-y-auto overscroll-contain">
      <div className={`mx-auto px-4 pt-5 pb-6 flex flex-col gap-5 min-h-full transition-[max-width] duration-500 ${deskOpen ? "max-w-[700px]" : "max-w-[800px]"}`}>
        {!started && (
          <section aria-label="Sam Bennett" className="flex flex-col items-center text-center pt-4 sm:pt-8">
            <SamMark size={104} state={samState} label="Sam Bennett, present" onPlaybackStuck={handleSamStuck} />
            <p className="font-serif font-semibold text-[22px] leading-tight mt-3">Sam Bennett</p>
            <p className="mt-1"><SamPresence state={samState} cue={hoverCue} /></p>
          </section>
        )}

        <main aria-label="Conversation with Sam" className="flex flex-col gap-4 flex-1 min-w-0 w-full">
          {/* Conversation is home. Until the notebook check lands, a quiet
              skeleton in the opening bubble's shape, never the wrong greeting. */}
          {!arrived ? (
            <section aria-label="Conversation with Sam" aria-busy="true">
              <div aria-hidden="true" className="space-y-2.5 animate-pulse max-w-[85%]">
                <div className="h-3.5 rounded-full bg-surface-muted w-[92%]" />
                <div className="h-3.5 rounded-full bg-surface-muted w-[64%]" />
              </div>
              <p role="status" className="sr-only">Sam is opening the office.</p>
            </section>
          ) : (
            <section aria-label="Conversation with Sam" className="space-y-4">
              {turns.map((turn) => turn.kind === "sam" ? (
                <div key={turn.id} className={`scene-enter max-w-[92%] sm:max-w-[85%] ${turn.id === 1 ? "mx-auto text-center" : ""}`}>
                  <p className="sam-reply whitespace-pre-line">{turn.text}</p>
                  {turn.id === deskPromptTurnId && report && (
                    <button type="button" className="btn-secondary !py-2 !px-4 !text-[13px] mt-2.5"
                      aria-label={deskOpen ? "Close desk drawer" : "Open desk drawer"} aria-expanded={deskOpen}
                      onClick={() => deskOpen ? closeDesk() : openDesk()}>
                      {deskOpen ? "Close desk" : "Open desk"}
                    </button>
                  )}
                  {turn.local && <p className="journal-margin mt-1.5">Local reply · live Sam not connected</p>}
                  {turn.pending && <p className="journal-margin mt-1.5" role="status">Sam is thinking</p>}
                </div>
              ) : (
                <div key={turn.id} className="flex justify-end scene-enter">
                  <div className="max-w-[92%] sm:max-w-[85%] bg-accent-tint border border-hairline rounded-[26px] rounded-tr-[12px] px-3.5 sm:px-4 py-2 sm:py-2.5">
                    <p className="sam-reply">{turn.text}</p>
                  </div>
                </div>
              ))}
            </section>
          )}

          {scene === "sit" && arrived && (
            <>
              {notice && <p role="status" className="text-[13.5px] text-accent">{notice}</p>}
            </>
          )}

          {scene === "thread" && (
            <section aria-label="Show Sam a thread" className="border border-hairline bg-surface rounded-[32px] shadow-[var(--shadow-soft)] p-4 sm:p-5 space-y-3 scene-enter">
              <p className="eyebrow">Across the desk</p>
              <h2 className="font-serif font-semibold text-[22px] leading-tight">Show Sam the thread</h2>
              <label className="sr-only" htmlFor="thread-box">Paste the conversation</label>
              <textarea id="thread-box" rows={8} value={composer} onChange={(e) => { setComposer(e.target.value); callSamBack(); }} onFocus={callSamBack}
                placeholder="Paste the conversation, names first if you have them."
                className="field resize-y min-h-[180px]" />
              <p className="text-[12.5px] text-ink-secondary border border-hairline rounded-[16px] px-3 py-2 bg-paper">
                Not stored on our server, not trained on. Sent for one read only after you review every line. Free to try.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-primary min-h-[52px]" onClick={startReview}>Review it with Sam</button>
                <label className="btn-secondary min-h-[52px] cursor-pointer">
                  Drop screenshots or a document
                  <input type="file" accept="image/*,.pdf,.docx,.txt,.md,.csv,.json,application/pdf" multiple className="sr-only" aria-label="Drop screenshots or a document for Sam"
                    onChange={(e) => { void handleFiles(Array.from(e.target.files || [])); e.target.value = ""; }} />
                </label>
                <button type="button" className="btn-quiet" onClick={() => goScene("sit")}>Back to Sam</button>
              </div>
              {extracting && <p role="status" className="text-[13px] text-ink-secondary scene-enter">{extracting}</p>}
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
                      <p className="sam-reply mt-2.5">{d.text}</p>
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
                <p className="sam-reply border border-dashed border-hairline rounded-[22px] px-4 py-4">
                  "Blank page. Tell me who keeps showing up in your life, and I will start noticing with you."
                </p>
              ) : tab === "people" ? (
                <div className="grid sm:grid-cols-2 gap-3">
                  {people.map((p) => (
                    <article key={p.name} className="border border-hairline bg-paper rounded-[24px] p-4">
                      <p className="font-serif text-[19px] leading-tight">{p.name}</p>
                      <p className="journal-margin mt-1">mentioned {p.mentions} {p.mentions === 1 ? "time" : "times"} · source: {p.source || "you"}</p>
                      {p.sourceCaseId && cases.some((c) => c.id === p.sourceCaseId) && (
                        <button type="button" className="btn-quiet !px-0 !py-1" onClick={() => { const c = cases.find((x) => x.id === p.sourceCaseId); if (c) openCase(c); }}>Open source case</button>
                      )}
                      {p.note && <p className="sam-reply !text-[14.5px] text-ink-secondary mt-1.5">{p.note}</p>}
                      {p.mentions >= 2 && <p className="sam-reply !text-[13.5px] mt-1.5">Sam notices: {p.name} keeps returning. Coincidence, or the thread you keep rereading?</p>}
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
                        <p className="journal-margin mt-0.5">mentioned {p.mentions} {p.mentions === 1 ? "time" : "times"} · source: {p.source || "you"}</p>
                        {p.sourceCaseId && cases.some((c) => c.id === p.sourceCaseId) && (
                          <button type="button" className="btn-quiet !px-0 !py-1" onClick={() => { const c = cases.find((x) => x.id === p.sourceCaseId); if (c) openCase(c); }}>Open source case</button>
                        )}
                        {p.note && <p className="sam-reply !text-[15px] text-ink-secondary mt-1">{p.note}</p>}
                        {p.mentions >= 2 && <p className="sam-reply !text-[13.5px] mt-1">Sam notices: {p.name} keeps returning. Coincidence, or the thread you keep rereading?</p>}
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
                  onClick={() => { rememberPerson(personName, personNote, "You told Sam"); setPersonName(""); setPersonNote(""); }}>
                  Write it down
                </button>
              </div>
              <button type="button" className="btn-quiet !px-0" onClick={() => goTab("sam")}>Back to Sam</button>
            </section>
          )}

        </main>
      {/* Local movement audit only: open /?movements=1. Not a product surface. */}
      {showMovements && (
        <section aria-label="Sam movement audit" className="pt-2 pb-4">
          <h2 className="font-serif font-semibold text-[22px]">Sam movements</h2>
          <p className="text-[13px] text-ink-muted mb-4">Exact engine movements, plus Sam walking out and back in with a wave. Speaking mouth follows real recorded audio amplitude.</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {SAM_STATES.map((state) => (
              <figure key={state} className="flex flex-col items-center gap-2 border border-hairline bg-surface rounded-[24px] p-3">
                <SamMark size={84} state={state} label={`Sam ${state}`} />
                <figcaption className="journal-margin">{state}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      </div>
      </div>

      {/* Gemini pill composer pinned in the shell, never in the scroll. */}
      {(scene === "sit" || scene === "report") && (
        <div className="composer-dock shrink-0 bg-paper/95 px-3 sm:px-4 pt-2">
          <div className={`mx-auto transition-[max-width] duration-500 ${deskOpen ? "max-w-[700px]" : "max-w-[800px]"}`}>
            {talkComposer(scene === "report" ? "talk-sam-report" : "talk-sam", scene === "report" ? "Ask Sam about this thread" : "Ask Sam")}
          </div>
        </div>
      )}
      </div>

      {/* Right desk artifact drawer: the one dossier surface.
          Desktop slides in-flow (chat shifts left animated);
          mobile is a full-height right overlay like Muse/Gemini. */}
      {deskOpen && report && (
        <button type="button" aria-label="Close desk drawer" onClick={closeDesk}
          className="lg:hidden fixed inset-0 z-40 bg-black/35 overlay-enter" />
      )}
      <aside aria-label="Desk drawer" data-desk-drawer={deskOpen ? "open" : "closed"} aria-hidden={!deskOpen || !report}
        className="desk-drawer shrink-0 bg-surface">
        {report && (
          <div className="desk-inner flex flex-col h-full min-h-0">
            <div className="shrink-0 flex items-start gap-2 px-4 sm:px-5 pt-4 pb-3 border-b border-hairline">
              <div className="min-w-0">
                <p className="eyebrow">On the desk · {report.label}</p>
                <p className="font-serif font-semibold text-[19px] leading-tight mt-1">Sam&apos;s read</p>
                <div className="flex flex-wrap gap-1.5 mt-2">
                  <span className="source-chip">Source: {pinned?.label || report.label}</span>
                  <span className="status-pill">{report.local ? "Local read, live Sam not connected" : report.offline ? "Offline read" : "Live read"}</span>
                </div>
              </div>
              <button type="button" className="btn-quiet !p-2 ml-auto shrink-0" aria-label="Close desk drawer" onClick={closeDesk}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>
            <div data-desk-scroll="true" className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-5 py-4">
              {pinned && (
                <div className="border border-hairline bg-paper rounded-[20px] px-3.5 py-2.5 mb-4" aria-label="Pinned thread">
                  <p className="journal-margin">Pinned in this thread · {pinned.label}{pinned.pages.length > 1 ? ` · ${pinned.pages.length} pages` : ""}</p>
                  {pinned.thumbs.length > 0 && (
                    <div className="flex gap-2 mt-2">{pinned.thumbs.map((src, i) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img key={i} src={src} alt={`Screenshot ${i + 1} you dropped`} className="h-16 w-auto rounded-[12px] border border-hairline object-cover" />
                    ))}</div>
                  )}
                  <details className="mt-1.5">
                    <summary className="text-[12.5px] text-ink-secondary cursor-pointer">The exact words Sam read</summary>
                    <pre className="whitespace-pre-wrap text-[12.5px] leading-relaxed mt-1.5 max-h-[220px] overflow-y-auto">{pinned.transcript}</pre>
                  </details>
                </div>
              )}
              <ReadDossier read={report.read} userHunch={userHunch} isOfflineSample={report.offline}
                highlightedClueIds={highlighted} activeClueId={activeClue}
                onHighlightClues={(ids, primary) => { setHighlighted(ids); setActiveClue(primary ?? null); }}
                earnedNote={report.note}
                onOpenCaseFile={(fileId) => { setDrawerFileId(fileId); setDrawerOpen(true); }} />
              <p className="sam-reply !text-[14px] text-ink-secondary mt-4 pb-2">A read, not a verdict.</p>
            </div>
          </div>
        )}
      </aside>

      <SamVoicePanel open={voiceOpen} onClose={() => setVoiceOpen(false)} onStatus={setVoiceStatus} isSignedIn={auth.state === "user"} privacy={privacy} executeWithBetaRecovery={beta.executeWithBetaRecovery} />
      {privacySettingsOpen && auth.state === "user" && (
        <div className="fixed inset-0 z-[65] flex items-center justify-center bg-black/50 p-3" role="presentation">
          <div role="dialog" aria-modal="true" aria-label="Privacy and data settings" className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-[28px] border border-hairline bg-surface p-3 sm:p-4 shadow-lift">
            <div className="mb-2 flex items-center justify-between gap-3 px-1">
              <PrivacyFooterLinks showReopenConsent={privacy.declinedRequired} onReopenConsent={() => privacy.openConsentModalManual()} />
              <button type="button" onClick={() => setPrivacySettingsOpen(false)} className="btn-quiet !px-3 !py-1.5 text-[12px]">Close</button>
            </div>
            <PrivacySettingsPanel consents={privacy.consents} onRefreshConsents={privacy.refreshConsents} onAccountDeleted={privacy.onAccountDeletedOrDeclined} betaStatus={beta.status} />
          </div>
        </div>
      )}
      <BetaInviteSheet
        open={beta.showGateSheet}
        cohortFull={beta.status?.cohortFull ?? false}
        userEmail={auth.state === "user" ? auth.user.email : null}
        onRedeemed={beta.handleRedeemSuccess}
        onStayGuest={beta.closeGateSheet}
      />
      <BetaOnboardingSheet
        open={beta.showOnboardingSheet && !privacy.consentModal}
        onComplete={(options) => {
          void beta.handleOnboardingComplete(options);
          if (options?.loadSample) {
            setComposerMode("read");
            setComposer(SAMPLE_SYNTHETIC_CONVERSATION);
            setReviewLines(SAMPLE_SYNTHETIC_CONVERSATION.split("\n").filter((l) => l.trim()).map((l) => ({ text: l, keep: true })));
            setPinned({ label: "Sample conversation", transcript: SAMPLE_SYNTHETIC_CONVERSATION, pages: [SAMPLE_SYNTHETIC_CONVERSATION], thumbs: [] });
            goScene("review");
          }
        }}
        onSkip={() => void beta.closeOnboardingSheet()}
      />
      <BetaFeedbackSheet
        open={beta.showFeedbackSheet}
        currentRedactedExcerpt={pinned?.transcript}
        onClose={beta.closeFeedback}
      />
      <ConsentModal open={Boolean(privacy.consentModal)} missing={privacy.consentModal?.missing ?? []} dismissible={privacy.consentModal?.dismissible ?? true} onComplete={privacy.handleConsentModalComplete} onDecline={privacy.handleConsentModalDecline} />
      <ReviewRedactSheet open={Boolean(privacy.reviewSheet)} initialText={privacy.reviewSheet?.initialText ?? ""} flaggedCategories={privacy.reviewSheet?.flaggedCategories} bannerMessage={privacy.reviewSheet?.bannerMessage} existingTokenMap={privacy.reviewSheet?.existingTokenMap} onConfirm={privacy.handleReviewConfirm} onCancel={privacy.handleReviewCancel} />
      <CaseDrawer open={drawerOpen} initialFileId={drawerFileId} unlockedIds={unlockedFiles}
        theme={theme} onUnlockFile={unlockFile} onClose={() => setDrawerOpen(false)} />
    </div>
  );
}
