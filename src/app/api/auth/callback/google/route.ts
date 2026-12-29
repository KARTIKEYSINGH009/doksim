import { NextRequest, NextResponse } from "next/server";
import { getEnv, tryGetEnv } from "@/lib/env";
import {
  clearOAuthTxCookie,
  exchangeGoogleCodeForIdToken,
  getOAuthTxCookieName,
  sanitizeNextPath,
  timingSafeEqualStr,
  verifyGoogleIdToken,
  verifyOAuthTransactionCookie,
} from "@/lib/auth/oauth";
import { attachSessionCookie, createSessionToken } from "@/lib/auth/session";
import { getSyncRepository } from "@/lib/db/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function redirectWithError(
  envOrigin: string,
  code: "cancelled" | "failed",
  env: ReturnType<typeof getEnv>
): NextResponse {
  const url = new URL("/", envOrigin);
  url.searchParams.set("auth", code === "cancelled" ? "cancelled" : "failed");
  const res = NextResponse.redirect(url, { status: 302 });
  res.headers.set("Cache-Control", "no-store, max-age=0");
  clearOAuthTxCookie(res, env);
  return res;
}

export async function GET(req: NextRequest) {
  const env = tryGetEnv();
  if (!env) return NextResponse.redirect(new URL("/?auth=setup", req.url));
  const params = req.nextUrl.searchParams;

  // 1. User cancelled or Google returned an OAuth error
  const oauthError = params.get("error");
  if (oauthError) {
    const code = oauthError === "access_denied" ? "cancelled" : "failed";
    return redirectWithError(env.APP_ORIGIN, code, env);
  }

  const code = params.get("code");
  const returnedState = params.get("state");
  const rawTxCookie = req.cookies.get(getOAuthTxCookieName(env))?.value;

  // 2. Validate transaction cookie & state (single-use: clear cookie on EVERY path)
  const tx = await verifyOAuthTransactionCookie(rawTxCookie, env);
  if (!code || !returnedState || !tx || !timingSafeEqualStr(tx.state, returnedState)) {
    const res = NextResponse.json(
      { error: "invalid_oauth_state" },
      {
        status: 400,
        headers: { "Cache-Control": "no-store, max-age=0" },
      }
    );
    clearOAuthTxCookie(res, env);
    return res;
  }

  try {
    // 3. Exchange authorization code + PKCE verifier server-to-server
    const idToken = await exchangeGoogleCodeForIdToken(code, tx.code_verifier, env);

    // 4. Verify Google ID token signature (JWKS), iss, aud, exp, nonce, email_verified
    const user = await verifyGoogleIdToken(idToken, tx.nonce, env);

    // 5. Best-effort Neon profile upsert; sync DB failure must not block sign-in.
    let sessionVersion = env.SESSION_MIN_VERSION;
    try {
      const repo = getSyncRepository(env);
      if (repo) {
        const dbUser = await repo.upsertUserOnLogin(user);
        sessionVersion = Math.max(sessionVersion, dbUser.sessionVersion);
      }
    } catch {
      // Local-only mode remains available if Neon is unavailable.
    }

    // 6. Issue signed HttpOnly session cookie
    const { token, maxAge } = await createSessionToken(user, {
      env,
      version: sessionVersion,
    });

    const safeNext = sanitizeNextPath(tx.next);
    const destination = new URL(safeNext, env.APP_ORIGIN);
    const response = NextResponse.redirect(destination, { status: 302 });
    response.headers.set("Cache-Control", "no-store, max-age=0");

    // Clear single-use OAuth transaction cookie & attach session cookie
    clearOAuthTxCookie(response, env);
    attachSessionCookie(response, token, maxAge, env);

    return response;
  } catch {
    // Do not leak raw OAuth error payloads or stack traces to browser
    return redirectWithError(env.APP_ORIGIN, "failed", env);
  }
}
