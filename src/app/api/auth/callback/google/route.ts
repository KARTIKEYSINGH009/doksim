import { NextRequest, NextResponse } from "next/server";
import {
  authConfigured,
  createSessionCookie,
  exchangeGoogleCode,
  publicOrigin,
  sessionCookieOptions,
  SESSION_COOKIE,
  STATE_COOKIE,
} from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const origin = publicOrigin(req);
  if (!authConfigured()) return NextResponse.redirect(`${origin}/?auth=setup`);
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  const expectedState = req.cookies.get(STATE_COOKIE)?.value;
  if (!code || !state || !expectedState || state !== expectedState) {
    return NextResponse.redirect(`${origin}/?auth=failed`);
  }
  const user = await exchangeGoogleCode(req, code);
  if (!user) return NextResponse.redirect(`${origin}/?auth=failed`);
  const res = NextResponse.redirect(`${origin}/`);
  res.cookies.set(SESSION_COOKIE, createSessionCookie(user), sessionCookieOptions());
  res.cookies.set(STATE_COOKIE, "", { ...sessionCookieOptions(0) });
  return res;
}
