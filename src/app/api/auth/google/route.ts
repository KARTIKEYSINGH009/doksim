import { NextRequest, NextResponse } from "next/server";
import { authConfigured, googleAuthUrl, newOAuthState, publicOrigin, STATE_COOKIE } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!authConfigured()) {
    return NextResponse.redirect(`${publicOrigin(req)}/?auth=setup`);
  }
  const state = newOAuthState();
  const res = NextResponse.redirect(googleAuthUrl(req, state));
  res.cookies.set(STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return res;
}
