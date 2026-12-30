import { NextRequest, NextResponse } from "next/server";
import { tryGetEnv, type ServerEnv } from "@/lib/env";
import { requireSession, UnauthorizedError, type SessionData } from "@/lib/auth/session";
import { isSessionRevoked } from "@/lib/auth/revocation";
import { assertSameOrigin, OriginForbiddenError } from "@/lib/security/origin";

export function parseAdminAllowlist(raw?: string): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.includes("@"))
  );
}

export type AdminGuardResult =
  | { ok: true; session: SessionData; errorResponse: null }
  | { ok: false; session: null; errorResponse: NextResponse };

/**
 * Strict fail-closed admin gate for `/admin` and `/api/admin/*`.
 * - Requires authenticated, non-revoked Google session (401 otherwise).
 * - Requires email to match `ADMIN_EMAILS` allowlist (403 if empty or not listed).
 * - Optionally verifies same-origin CSRF on mutating requests.
 */
export async function requireAdminSession(options?: {
  req?: NextRequest;
  requireSameOrigin?: boolean;
  adminEmailsRaw?: string;
  sessionOverride?: SessionData | null;
  env?: ServerEnv;
}): Promise<AdminGuardResult> {
  const env = options?.env ?? tryGetEnv();
  if (!env && (options?.sessionOverride === undefined || options?.requireSameOrigin)) {
    return {
      ok: false,
      session: null,
      errorResponse: NextResponse.json(
        { error: "auth_not_configured" },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }
  let session: SessionData;

  try {
    if (options?.sessionOverride !== undefined) {
      if (!options.sessionOverride) throw new UnauthorizedError();
      session = options.sessionOverride;
    } else {
      session = await requireSession(env as ServerEnv);
    }
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return {
        ok: false,
        session: null,
        errorResponse: NextResponse.json(
          { error: "unauthorized" },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    throw err;
  }

  if (options?.sessionOverride === undefined) {
    if (env && (await isSessionRevoked(session.sub, session.ver, { env }))) {
      return {
        ok: false,
        session: null,
        errorResponse: NextResponse.json(
          { error: "session_revoked" },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
  }

  const allowlist = parseAdminAllowlist(
    options?.adminEmailsRaw ?? env?.ADMIN_EMAILS
  );
  if (allowlist.size === 0 || !allowlist.has(session.user.email.toLowerCase())) {
    return {
      ok: false,
      session: null,
      errorResponse: NextResponse.json(
        { error: "forbidden_admin_only" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  if (options?.requireSameOrigin && options.req) {
    try {
      assertSameOrigin(options.req, env as ServerEnv);
    } catch (err) {
      if (err instanceof OriginForbiddenError) {
        return {
          ok: false,
          session: null,
          errorResponse: NextResponse.json(
            { error: "forbidden_origin" },
            { status: 403, headers: { "Cache-Control": "no-store" } }
          ),
        };
      }
      throw err;
    }
  }

  return { ok: true, session, errorResponse: null };
}
