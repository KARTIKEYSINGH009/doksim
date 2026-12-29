import { NextRequest, NextResponse } from "next/server";
import { tryGetEnv, type ServerEnv } from "@/lib/env";
import { requireSession, UnauthorizedError, type SessionData } from "@/lib/auth/session";

export class OriginForbiddenError extends Error {
  readonly status = 403;
  constructor(message = "Invalid or missing request origin") {
    super(message);
    this.name = "OriginForbiddenError";
  }
}

export class UnsupportedMediaTypeError extends Error {
  readonly status = 415;
  constructor(message = "Content-Type must be application/json") {
    super(message);
    this.name = "UnsupportedMediaTypeError";
  }
}

/**
 * Verifies exact-match Origin (or fallback Referer origin) against ALLOWED_ORIGINS.
 * Required on all state-changing API routes (POST, PUT, PATCH, DELETE).
 */
export function assertSameOrigin(
  req: Pick<NextRequest, "headers">,
  env?: ServerEnv
): void {
  const resolvedEnv = env ?? tryGetEnv();
  if (!resolvedEnv) throw new OriginForbiddenError("Auth is not configured");
  const originHeader = req.headers.get("origin");
  const refererHeader = req.headers.get("referer");

  let candidateOrigin: string | null = null;

  if (originHeader) {
    try {
      candidateOrigin = new URL(originHeader).origin;
    } catch {
      throw new OriginForbiddenError("Malformed Origin header");
    }
  } else if (refererHeader) {
    try {
      candidateOrigin = new URL(refererHeader).origin;
    } catch {
      throw new OriginForbiddenError("Malformed Referer header");
    }
  } else {
    throw new OriginForbiddenError("Missing Origin and Referer headers");
  }

  if (!resolvedEnv.ALLOWED_ORIGINS.includes(candidateOrigin)) {
    throw new OriginForbiddenError(`Origin not allowed: ${candidateOrigin}`);
  }
}

/**
 * Enforces application/json Content-Type on JSON API endpoints (returns 415 otherwise).
 */
export function assertJsonContentType(req: Pick<NextRequest, "headers">): void {
  const contentType = req.headers.get("content-type")?.toLowerCase() ?? "";
  const mediaType = contentType.split(";")[0]?.trim() ?? "";
  if (mediaType !== "application/json") {
    throw new UnsupportedMediaTypeError();
  }
}

/**
 * Convenience guard for existing Doksim POST API routes (chat, conversation read,
 * Gemini Live ephemeral token mint). Returns either `{ session }` or `{ errorResponse }`.
 */
export async function guardProtectedJsonPost(
  req: NextRequest,
  env?: ServerEnv
): Promise<
  | { session: SessionData; errorResponse: null }
  | { session: null; errorResponse: NextResponse }
> {
  const resolvedEnv = env ?? tryGetEnv();
  if (!resolvedEnv) {
    return {
      session: null,
      errorResponse: NextResponse.json(
        { error: "auth_not_configured", message: "Sign-in is not configured on the server yet." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }
  try {
    assertSameOrigin(req, resolvedEnv);
    assertJsonContentType(req);
    const session = await requireSession(resolvedEnv);
    return { session, errorResponse: null };
  } catch (err) {
    if (err instanceof OriginForbiddenError) {
      return {
        session: null,
        errorResponse: NextResponse.json(
          { error: "forbidden_origin" },
          { status: 403, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    if (err instanceof UnsupportedMediaTypeError) {
      return {
        session: null,
        errorResponse: NextResponse.json(
          { error: "unsupported_media_type" },
          { status: 415, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    if (err instanceof UnauthorizedError) {
      return {
        session: null,
        errorResponse: NextResponse.json(
          { error: "unauthorized" },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
    throw err;
  }
}
