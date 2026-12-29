import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { getEnv, type ServerEnv } from "@/lib/env";

/**
 * Hashes an identifier (IP address or google_sub) with HMAC-SHA256 using a server secret.
 * Ensures zero raw IPs, emails, or user IDs are ever stored in Redis keys.
 * Output is 24 hex chars (96 bits) — compact for Redis memory and irreversible without secret.
 */
export function hashIdentifier(
  namespace: "user" | "ip",
  rawValue: string,
  env: ServerEnv = getEnv()
): string {
  const secret = env.REDIS_KEY_HASH_SECRET ?? env.SESSION_SIGNING_SECRET;
  return crypto
    .createHmac("sha256", secret)
    .update(`${namespace}:${rawValue.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 24);
}

/**
 * Extracts client IP on Vercel with spoofing resistance:
 * 1. Prefer `x-vercel-forwarded-for` (set by Vercel Edge).
 * 2. Fallback to `x-real-ip`.
 * 3. Fallback to leftmost entry of `x-forwarded-for`.
 * 4. Fallback to "unknown" (never throws; still bucketed safely).
 */
export function extractClientIp(req: Pick<NextRequest, "headers">): string {
  const vercelFwd = req.headers.get("x-vercel-forwarded-for");
  if (vercelFwd) {
    const first = vercelFwd.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }

  return "unknown";
}
