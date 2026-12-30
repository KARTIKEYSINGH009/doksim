/**
 * Personal-email allowlist for closed beta (`BETA_ALLOWLIST_EMAILS` env).
 *
 * Design choice:
 * - Primary store is env var `BETA_ALLOWLIST_EMAILS` (comma-separated personal emails,
 *   normalized lowercase) so Kartikey + initial test accounts are grandfathered without
 *   needing a separate DB allowlist table. Runtime invites use hashed `beta_invites` codes.
 * - Domain wildcards (`@company.com`, `*@gmail.com`) are EXPLICITLY REJECTED to prevent
 *   accidental broad access.
 * - Requires Google `email_verified === true` so unverified accounts cannot match.
 */
export function parseBetaAllowlist(raw?: string): Set<string> {
  if (!raw) return new Set();
  const out = new Set<string>();
  for (const part of raw.split(",")) {
    const email = part.trim().toLowerCase();
    // Strict personal email only — reject domain-only entries like "@example.com" or "*@example.com"
    if (!email || email.startsWith("@") || email.includes("*")) continue;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      out.add(email);
    }
  }
  return out;
}

export function isEmailAllowlisted(params: {
  email?: string | null;
  emailVerified?: boolean;
  allowlistRaw?: string;
}): boolean {
  if (params.emailVerified === false) return false;
  if (!params.email) return false;
  const set = parseBetaAllowlist(
    params.allowlistRaw ?? process.env.BETA_ALLOWLIST_EMAILS
  );
  return set.has(params.email.trim().toLowerCase());
}
