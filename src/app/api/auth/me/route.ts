import { NextResponse } from "next/server";
import { tryGetEnv } from "@/lib/env";
import {
  attachSessionCookie,
  clearSessionCookie,
  createSessionToken,
  getSession,
  shouldRefreshSession,
} from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const env = tryGetEnv();
  if (!env) {
    return NextResponse.json(
      { configured: false, authenticated: false, user: null },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
  const session = await getSession(env);

  if (!session) {
    const res = NextResponse.json(
      { configured: true, authenticated: false, user: null },
      {
        status: 200,
        headers: { "Cache-Control": "no-store, max-age=0" },
      }
    );
    clearSessionCookie(res, env);
    return res;
  }

  const response = NextResponse.json(
    {
      configured: true,
      authenticated: true,
      user: session.user,
      sessionVersion: session.ver,
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store, max-age=0" },
    }
  );

  // Rolling 7-day refresh (never exceeds 30-day abs_exp)
  if (shouldRefreshSession(session)) {
    const { token, maxAge } = await createSessionToken(session.user, {
      version: session.ver,
      absExp: session.abs_exp,
      env,
    });
    attachSessionCookie(response, token, maxAge, env);
  }

  return response;
}
