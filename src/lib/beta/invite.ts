import crypto from "node:crypto";

/**
 * Unambiguous human-shareable alphabet (no 0/O/1/I).
 * Format: DOK-XXXX-XXXX (~40 bits of entropy — resistant to guessing, easy on mobile).
 */
const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export class BetaPepperConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BetaPepperConfigError";
  }
}

export function generateInviteCode(): string {
  const bytes = crypto.randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    raw += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return `DOK-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function normalizeInviteCode(input: string): string {
  return input.trim().toUpperCase().replace(/\s+/g, "");
}

export function isValidInviteCodeFormat(input: string): boolean {
  return /^DOK-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(normalizeInviteCode(input));
}

/**
 * Resolves the independent BETA_INVITE_PEPPER.
 * Security rule: NEVER reuse AUTH_SECRET or SESSION_SIGNING_SECRET.
 * In production/staging (NODE_ENV === "production"), missing or reused pepper throws.
 */
export function resolveBetaInvitePepper(pepperOverride?: string): string {
  const candidate = (pepperOverride ?? process.env.BETA_INVITE_PEPPER ?? "").trim();
  const authSecret = (process.env.AUTH_SECRET ?? "").trim();
  const sessionSecret = (process.env.SESSION_SIGNING_SECRET ?? "").trim();

  if (candidate) {
    if (
      (authSecret && candidate === authSecret) ||
      (sessionSecret && candidate === sessionSecret)
    ) {
      throw new BetaPepperConfigError(
        "BETA_INVITE_PEPPER must be independent of AUTH_SECRET and SESSION_SIGNING_SECRET."
      );
    }
    if (candidate.length < 32 && process.env.NODE_ENV === "production") {
      throw new BetaPepperConfigError(
        "BETA_INVITE_PEPPER must be at least 32 characters in production."
      );
    }
    return candidate;
  }

  if (process.env.NODE_ENV === "production") {
    throw new BetaPepperConfigError(
      "BETA_INVITE_PEPPER is required in production/staging when beta gate is active."
    );
  }

  // Local dev/test deterministic fallback only (never reachable in NODE_ENV=production)
  return "dev-only-independent-beta-pepper-do-not-use-in-prod";
}

/**
 * Computes HMAC-SHA256 hex digest using independent BETA_INVITE_PEPPER.
 * Plaintext invite codes and waitlist emails are NEVER stored in Postgres or logs.
 */
export function hashWithBetaPepper(value: string, pepperOverride?: string): string {
  const pepper = resolveBetaInvitePepper(pepperOverride);
  return crypto.createHmac("sha256", pepper).update(value, "utf8").digest("hex");
}

export function hashInviteCode(code: string, pepperOverride?: string): string {
  return hashWithBetaPepper(`invite:${normalizeInviteCode(code)}`, pepperOverride);
}

/**
 * Returns [primaryHash] or [primaryHash, previousHash] during key rotation
 * when BETA_INVITE_PEPPER_PREVIOUS is set.
 */
export function getCandidateInviteHashes(
  code: string,
  pepperOverride?: string,
  previousPepperOverride?: string
): string[] {
  const primary = hashInviteCode(code, pepperOverride);
  const prev = (
    previousPepperOverride ??
    process.env.BETA_INVITE_PEPPER_PREVIOUS ??
    ""
  ).trim();
  if (!prev) return [primary];
  const secondary = hashInviteCode(code, prev);
  return secondary === primary ? [primary] : [primary, secondary];
}

export function hashWaitlistEmail(email: string, pepperOverride?: string): string {
  return hashWithBetaPepper(`waitlist:${email.trim().toLowerCase()}`, pepperOverride);
}

export function hashAllowlistEmail(email: string, pepperOverride?: string): string {
  return hashWithBetaPepper(`allowlist:${email.trim().toLowerCase()}`, pepperOverride);
}

/**
 * Constant-time comparison of two hex digests.
 */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function maskEmailForStorage(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const [local, domain] = trimmed.split("@");
  if (!local || !domain) return "***";
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export function getBetaCohortCap(): number {
  const n = Number(process.env.BETA_MAX_MEMBERS ?? 20);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 20;
}
