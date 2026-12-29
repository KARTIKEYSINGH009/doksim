/**
 * On-device deterministic redaction pipeline for Doksim.
 * Runs entirely in the browser BEFORE any conversation text leaves the device.
 *
 * Design principles:
 * 1. Stable tokens within a case ([EMAIL_1], [PHONE_1], etc.) so Sam can still
 *    reason about speakers, timelines, and relationships.
 * 2. Zero over-redaction of normal prose, dates, currency amounts, or quote text.
 * 3. Luhn validation on payment cards to prevent false positives on numeric IDs.
 * 4. Careful ordering so emails, URLs, UPI IDs, cards, Aadhaar, PAN, phones,
 *    OTPs, IPs, and @handles/speaker names do not collide.
 */

export const REDACTION_VERSION = "2026-12-v1";

export type RedactionCategory =
  | "EMAIL"
  | "PHONE"
  | "URL"
  | "UPI"
  | "CARD"
  | "AADHAAR"
  | "PAN"
  | "OTP"
  | "IP"
  | "NAME_HANDLE";

export interface RedactionSpan {
  id: string;
  category: RedactionCategory;
  token: string;
  original: string;
  start: number;
  end: number;
  confidence: "high" | "heuristic";
  /** True when user explicitly un-redacted this token during review. */
  overridden?: boolean;
}

export interface RedactionResult {
  version: string;
  originalText: string;
  redactedText: string;
  spans: RedactionSpan[];
  tokenMap: Record<string, string>; // normalizedKey -> token
  countsByCategory: Partial<Record<RedactionCategory, number>>;
}

export interface RedactOptions {
  /** Existing normalizedKey -> token map to preserve token numbers across turns in a case. */
  existingTokenMap?: Record<string, string>;
  /** Include heuristic NAME_HANDLE detection (default: true). */
  includeHeuristics?: boolean;
}

/**
 * Standard Luhn check for 13–19 digit payment card numbers.
 */
export function isValidLuhn(digitsOnly: string): boolean {
  if (!/^[0-9]{13,19}$/.test(digitsOnly)) return false;
  // Reject all-same-digit strings like 0000000000000000
  if (/^(\d)\1+$/.test(digitsOnly)) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digitsOnly.length - 1; i >= 0; i--) {
    let digit = digitsOnly.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Known Indian UPI PSP handles (common banks & apps).
 * Distinguishes UPI IDs (e.g. rahul@okaxis, 9876543210@ybl) from standard emails
 * (which have a dot TLD like gmail.com).
 */
const UPI_HANDLES = new Set([
  "upi",
  "ybl",
  "ibl",
  "axl",
  "okaxis",
  "okhdfcbank",
  "okicici",
  "oksbi",
  "paytm",
  "ptyes",
  "ptaxis",
  "pthdfc",
  "ptsbi",
  "apl",
  "rapl",
  "yapl",
  "ikwik",
  "barodampay",
  "cnrb",
  "fbl",
  "federal",
  "hdfcbank",
  "hsbc",
  "icici",
  "idbi",
  "idfcbank",
  "indus",
  "jio",
  "kotak",
  "mahb",
  "pnb",
  "rbl",
  "sbi",
  "sib",
  "uboi",
  "unionbank",
  "yesbank",
  "airtel",
  "freecharge",
  "slice",
  "jupiteraxis",
  "niyoicici",
  "waaxis",
  "wahdfcbank",
  "waicici",
  "wasbi",
]);

/** Generic chat/transcript speaker labels that should NOT be treated as personal names. */
const GENERIC_SPEAKER_LABELS = new Set([
  "me",
  "you",
  "sam",
  "sam bennett",
  "user",
  "assistant",
  "system",
  "note",
  "notes",
  "date",
  "time",
  "subject",
  "from",
  "to",
  "cc",
  "bcc",
  "re",
  "fwd",
  "speaker",
  "person",
  "person a",
  "person b",
  "caller",
  "agent",
  "support",
  "admin",
  "host",
  "guest",
  "summary",
  "transcript",
  "context",
  "quote",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "card",
  "email",
  "phone",
  "mobile",
  "otp",
  "pan",
  "aadhaar",
  "upi",
  "order",
  "order ref",
  "reference",
  "ticket",
  "account",
  "address",
]);

interface RawMatch {
  category: RedactionCategory;
  start: number;
  end: number;
  text: string;
  confidence: "high" | "heuristic";
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    if (p.length > 1 && p.startsWith("0")) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

function normalizeForKey(category: RedactionCategory, raw: string): string {
  switch (category) {
    case "EMAIL":
    case "UPI":
    case "PAN":
    case "URL":
    case "NAME_HANDLE":
      return `${category}:${raw.trim().toLowerCase()}`;
    case "PHONE":
    case "CARD":
    case "AADHAAR":
    case "OTP":
      return `${category}:${raw.replace(/[^0-9+]/g, "")}`;
    case "IP":
      return `${category}:${raw.trim().toLowerCase()}`;
  }
}

/**
 * Detects candidate spans in deterministic priority order and resolves overlaps
 * by preferring earlier-priority / longer high-confidence spans.
 */
export function detectPiiSpans(
  text: string,
  options?: { includeHeuristics?: boolean }
): RawMatch[] {
  const includeHeuristics = options?.includeHeuristics ?? true;
  const candidates: RawMatch[] = [];

  const pushRegex = (
    regex: RegExp,
    category: RedactionCategory,
    confidence: "high" | "heuristic",
    filter?: (match: RegExpExecArray) => { start: number; end: number; text: string } | null
  ) => {
    regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      if (filter) {
        const res = filter(m);
        if (res) {
          candidates.push({ category, confidence, ...res });
        }
      } else {
        candidates.push({
          category,
          confidence,
          start: m.index,
          end: m.index + m[0].length,
          text: m[0],
        });
      }
      if (m[0].length === 0) regex.lastIndex++;
    }
  };

  // 1. URLs (http/https/www)
  pushRegex(
    /\b(?:https?:\/\/|www\.)[^\s<>()"'\]}]+/gi,
    "URL",
    "high",
    (m) => {
      // Trim trailing sentence punctuation
      const cleaned = m[0].replace(/[.,;:!?]+$/, "");
      if (cleaned.length < 7) return null;
      return { start: m.index, end: m.index + cleaned.length, text: cleaned };
    }
  );

  // 2. Emails (must have dot-TLD)
  pushRegex(
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    "EMAIL",
    "high"
  );

  // 3. Indian UPI IDs (user@psp without dot TLD, matched against known PSP handles)
  pushRegex(
    /\b([A-Za-z0-9._-]{2,64})@([A-Za-z]{2,24})\b/g,
    "UPI",
    "high",
    (m) => {
      const handle = m[2].toLowerCase();
      // Ensure not followed by a dot (which would be an email domain)
      const afterChar = text[m.index + m[0].length];
      if (afterChar === ".") return null;
      if (!UPI_HANDLES.has(handle)) return null;
      return { start: m.index, end: m.index + m[0].length, text: m[0] };
    }
  );

  // 4. Indian PAN (ABCDE1234F — strict 5 uppercase letters, 4 digits, 1 uppercase letter)
  pushRegex(/\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, "PAN", "high");

  // 5. Payment card numbers (13–19 digits with optional spaces/hyphens, Luhn-verified)
  pushRegex(
    /(?<![0-9A-Za-z])(?:\d[ -]?){13,19}(?![0-9A-Za-z])/g,
    "CARD",
    "high",
    (m) => {
      const raw = m[0].trim();
      const digits = raw.replace(/[^0-9]/g, "");
      if (digits.length < 13 || digits.length > 19) return null;
      if (!isValidLuhn(digits)) return null;
      const trimStart = m.index + m[0].indexOf(raw);
      return { start: trimStart, end: trimStart + raw.length, text: raw };
    }
  );

  // 6. Aadhaar-like 12-digit numbers (starts with 2-9; 4-4-4 spaced/hyphenated or contiguous 12 digits)
  pushRegex(
    /(?<![0-9+])[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?![0-9])/g,
    "AADHAAR",
    "high",
    (m) => {
      const digits = m[0].replace(/[^0-9]/g, "");
      if (digits.length !== 12) return null;
      return { start: m.index, end: m.index + m[0].length, text: m[0] };
    }
  );

  // 7. Phone numbers (Indian mobile/landline + international formats)
  // 7a. Explicit +country code or 0-prefixed Indian mobile
  pushRegex(
    /(?<![0-9A-Za-z])(?:\+91[\s-]?[6-9]\d{4}[\s-]?\d{5}|\+(?:1|44|61|65|971|49|33|81)[\s-]?(?:\(?\d{2,4}\)?[\s-]?)?\d{3,4}[\s-]?\d{3,4}|0[6-9]\d{9}|\b[6-9]\d{4}[\s-]\d{5}\b|\b[6-9]\d{9}\b|\(\d{3}\)\s?\d{3}[-\s]\d{4})(?![0-9])/g,
    "PHONE",
    "high",
    (m) => {
      const digits = m[0].replace(/[^0-9]/g, "");
      if (digits.length < 10 || digits.length > 15) return null;
      return { start: m.index, end: m.index + m[0].length, text: m[0] };
    }
  );

  // 8. OTP / verification codes in explicit context (prevents redacting years or normal numbers)
  pushRegex(
    /\b(?:otp|one[- ]time[- ]pass(?:word|code)?|verification\s+code|security\s+code|login\s+code|passcode|pin)\b(?:\s*(?:is|:|=|-|code))?\s*(\d{4,8})\b/gi,
    "OTP",
    "high",
    (m) => {
      const code = m[1];
      const codeOffset = m[0].lastIndexOf(code);
      if (codeOffset < 0) return null;
      const start = m.index + codeOffset;
      return { start, end: start + code.length, text: code };
    }
  );

  // 9. IPv4 and IPv6 addresses
  pushRegex(
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
    "IP",
    "high",
    (m) => {
      if (!isValidIpv4(m[0])) return null;
      // Avoid redacting version numbers prefixed by v (e.g. v1.2.3.4)
      const prevChar = m.index > 0 ? text[m.index - 1] : "";
      if (prevChar === "v" || prevChar === "V") return null;
      return { start: m.index, end: m.index + m[0].length, text: m[0] };
    }
  );
  pushRegex(
    /\b(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}\b|\b(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}\b/g,
    "IP",
    "high"
  );

  // 10. Heuristics (for user review): @handles and chat-line speaker names
  if (includeHeuristics) {
    // @handles (must not be preceded by email/word char)
    pushRegex(
      /(?<![A-Za-z0-9._%+-])@[A-Za-z][A-Za-z0-9._-]{2,29}\b/g,
      "NAME_HANDLE",
      "heuristic"
    );

    // Transcript speaker prefixes at line start: "Rohan Sharma: ..." or "[10:32] Priya Verma: ..."
    pushRegex(
      /(?:^|\n)(?:\[[^\]]{1,24}\]\s*)?([A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20}){0,2})\s*:/g,
      "NAME_HANDLE",
      "heuristic",
      (m) => {
        const name = m[1];
        if (GENERIC_SPEAKER_LABELS.has(name.toLowerCase())) return null;
        const nameOffset = m[0].indexOf(name);
        const start = m.index + nameOffset;
        return { start, end: start + name.length, text: name };
      }
    );
  }

  // Resolve overlaps: sort by start asc, then high-confidence first, then longer span first
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.confidence !== b.confidence) return a.confidence === "high" ? -1 : 1;
    return b.end - b.start - (a.end - a.start);
  });

  const nonOverlapping: RawMatch[] = [];
  let lastEnd = -1;
  for (const c of candidates) {
    if (c.start < lastEnd) continue;
    nonOverlapping.push(c);
    lastEnd = c.end;
  }

  return nonOverlapping;
}

/**
 * Redacts conversation text deterministically on-device, assigning stable
 * per-case tokens ([EMAIL_1], [PHONE_1], ...) so Sam can still follow the thread.
 */
export function redactConversationText(
  text: string,
  options?: RedactOptions
): RedactionResult {
  const tokenMap: Record<string, string> = { ...(options?.existingTokenMap ?? {}) };
  const counters: Partial<Record<RedactionCategory, number>> = {};

  // Seed counters from existingTokenMap so new tokens never collide with prior ones
  for (const token of Object.values(tokenMap)) {
    const m = /^\[([A-Z_]+)_(\d+)\]$/.exec(token);
    if (m) {
      const cat = m[1] as RedactionCategory;
      const num = Number(m[2]);
      if (Number.isFinite(num) && num > (counters[cat] ?? 0)) {
        counters[cat] = num;
      }
    }
  }

  const rawMatches = detectPiiSpans(text, {
    includeHeuristics: options?.includeHeuristics ?? true,
  });

  const spans: RedactionSpan[] = [];
  const countsByCategory: Partial<Record<RedactionCategory, number>> = {};
  let out = "";
  let cursor = 0;

  for (let i = 0; i < rawMatches.length; i++) {
    const match = rawMatches[i];
    const key = normalizeForKey(match.category, match.text);
    let token = tokenMap[key];
    if (!token) {
      const nextNum = (counters[match.category] ?? 0) + 1;
      counters[match.category] = nextNum;
      const prefix = match.category === "NAME_HANDLE" ? "PERSON" : match.category;
      token = `[${prefix}_${nextNum}]`;
      tokenMap[key] = token;
    }

    out += text.slice(cursor, match.start) + token;
    cursor = match.end;

    countsByCategory[match.category] = (countsByCategory[match.category] ?? 0) + 1;
    spans.push({
      id: `span_${i + 1}`,
      category: match.category,
      token,
      original: match.text,
      start: match.start,
      end: match.end,
      confidence: match.confidence,
    });
  }

  out += text.slice(cursor);

  return {
    version: REDACTION_VERSION,
    originalText: text,
    redactedText: out,
    spans,
    tokenMap,
    countsByCategory,
  };
}

/**
 * Deterministic normalization helper shared with server-side override hash verification.
 */
export function normalizeOverrideValue(category: RedactionCategory, raw: string): string {
  return normalizeForKey(category, raw);
}
