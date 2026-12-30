import { NextRequest, NextResponse } from "next/server";
import { getEnv, type ServerEnv } from "@/lib/env";
import { requireSession, UnauthorizedError, type SessionData } from "@/lib/auth/session";
import { isSessionRevoked } from "@/lib/auth/revocation";
import {
  assertJsonContentType,
  assertSameOrigin,
  OriginForbiddenError,
  UnsupportedMediaTypeError,
} from "@/lib/security/origin";
import { getSyncRepository, type SyncRepository } from "@/lib/db/repository";
import { enforceBetaGate } from "@/lib/beta/gate";
import { BetaStoreUnavailableError, type BetaRepository } from "@/lib/beta/repository";

export type SyncRouteGuardResult =
  | { ok: true; session: SessionData; repo: SyncRepository; errorResponse: null }
  | { ok: false; session: null; repo: null; errorResponse: NextResponse };

export async function guardSyncRoute(
  req: NextRequest,
  options?: {
    requireMutationChecks?: boolean;
    requireJson?: boolean;
    env?: ServerEnv;
    sessionOverride?: SessionData | null;
    requireBetaGate?: boolean;
    betaRepo?: BetaRepository;
    betaGateEnabled?: boolean;
  }
): Promise<SyncRouteGuardResult> {
  const env = options?.env ?? getEnv();

  // 1. Auth + P0.2 Redis per-user revocation
  let session: SessionData;
  try {
    if (options?.sessionOverride !== undefined) {
      if (!options.sessionOverride) throw new UnauthorizedError();
      session = options.sessionOverride;
    } else {
      session = await requireSession(env);
    }
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return {
        ok: false,
        session: null,
        repo: null,
        errorResponse: NextResponse.json(
          { error: "unauthorized" },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    throw err;
  }

  if (await isSessionRevoked(session.sub, session.ver, { env })) {
    return {
      ok: false,
      session: null,
      repo: null,
      errorResponse: NextResponse.json(
        { error: "session_revoked" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  // 2. Origin + JSON Content-Type for mutating methods
  if (options?.requireMutationChecks) {
    try {
      assertSameOrigin(req, env);
      if (options.requireJson !== false) {
        assertJsonContentType(req);
      }
    } catch (err) {
      if (err instanceof OriginForbiddenError) {
        return {
          ok: false,
          session: null,
          repo: null,
          errorResponse: NextResponse.json(
            { error: "forbidden_origin" },
            { status: 403, headers: { "Cache-Control": "no-store" } }
          ),
        };
      }
      if (err instanceof UnsupportedMediaTypeError) {
        return {
          ok: false,
          session: null,
          repo: null,
          errorResponse: NextResponse.json(
            { error: "unsupported_media_type" },
            { status: 415, headers: { "Cache-Control": "no-store" } }
          ),
        };
      }
      throw err;
    }
  }

  // 2b. Beta gate for cases/import (before sync availability + consent).
  // Privacy/export/delete/logout routes never pass requireBetaGate.
  if (options?.requireBetaGate) {
    try {
      const betaGate = await enforceBetaGate({
        userSub: session.sub,
        email: session.user.email,
        name: session.user.name,
        emailVerified: true,
        repo: options.betaRepo,
        enabled: options.betaGateEnabled ?? env.BETA_GATE_ENABLED,
        adminEmailsRaw: env.ADMIN_EMAILS,
        allowlistRaw: env.BETA_ALLOWLIST_EMAILS,
        cohortCap: env.BETA_MAX_MEMBERS,
      });
      if (!betaGate.allowed) {
        return { ok: false, session: null, repo: null, errorResponse: betaGate.errorResponse };
      }
    } catch (err) {
      if (err instanceof BetaStoreUnavailableError) {
        return {
          ok: false,
          session: null,
          repo: null,
          errorResponse: NextResponse.json(
            { error: "beta_store_unavailable", message: err.message },
            { status: 503, headers: { "Cache-Control": "no-store" } }
          ),
        };
      }
      throw err;
    }
  }

  // 3. Check Neon availability (graceful 503 when SYNC_ENABLED=false or DATABASE_URL absent in dev)
  const repo = getSyncRepository(env);
  if (!repo) {
    return {
      ok: false,
      session: null,
      repo: null,
      errorResponse: NextResponse.json(
        {
          error: "sync_disabled",
          code: "SYNC_UNAVAILABLE",
          message: "Cloud sync is not enabled in this environment. Your cases stay safely on this device.",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  return { ok: true, session, repo, errorResponse: null };
}

export type AccountRouteGuardResult =
  | { ok: true; session: SessionData; repo: SyncRepository | null; errorResponse: null }
  | { ok: false; session: null; repo: null; errorResponse: NextResponse };

/** Auth/origin guard for privacy rights; does not require cloud sync enabled. */
export async function guardAccountRoute(
  req: NextRequest,
  options?: { requireMutationChecks?: boolean; requireJson?: boolean; env?: ServerEnv }
): Promise<AccountRouteGuardResult> {
  const env = options?.env ?? getEnv();
  let session: SessionData;
  try {
    session = await requireSession(env);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return { ok: false, session: null, repo: null, errorResponse: NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } }) };
    }
    throw err;
  }
  if (await isSessionRevoked(session.sub, session.ver, { env })) {
    return { ok: false, session: null, repo: null, errorResponse: NextResponse.json({ error: "session_revoked" }, { status: 401, headers: { "Cache-Control": "no-store" } }) };
  }
  if (options?.requireMutationChecks) {
    try {
      assertSameOrigin(req, env);
      if (options.requireJson !== false) assertJsonContentType(req);
    } catch (err) {
      if (err instanceof OriginForbiddenError) return { ok: false, session: null, repo: null, errorResponse: NextResponse.json({ error: "forbidden_origin" }, { status: 403, headers: { "Cache-Control": "no-store" } }) };
      if (err instanceof UnsupportedMediaTypeError) return { ok: false, session: null, repo: null, errorResponse: NextResponse.json({ error: "unsupported_media_type" }, { status: 415, headers: { "Cache-Control": "no-store" } }) };
      throw err;
    }
  }
  return { ok: true, session, repo: getSyncRepository(env), errorResponse: null };
}
