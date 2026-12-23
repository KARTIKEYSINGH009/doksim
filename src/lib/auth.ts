import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { serverEnv } from "@/lib/server-env";

/* Google sign-in only. Own OAuth flow, no auth dependency.
   Session is an HMAC-signed httpOnly cookie; the Google client
   secret and AUTH_SECRET live only in server env vars.
   Required env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
   AUTH_SECRET. Optional NEXTAUTH_URL sets the public origin.
   Redirect URI to register in Google Cloud:
   https://doksim.vercel.app/api/auth/callback/google */

export const SESSION_COOKIE = "doksim_session";
export const STATE_COOKIE = "doksim_oauth_state";
const SESSION_DAYS = 30;

export type SamUser = { sub: string; email: string; name: string; picture?: string };

export function authConfigured(): boolean {
  return Boolean(
    serverEnv("GOOGLE", "CLIENT", "ID") &&
      serverEnv("GOOGLE", "CLIENT", "SECRET") &&
      serverEnv("AUTH", "SECRET")
  );
}

export function publicOrigin(req: { headers: { get(name: string): string | null }; url: string }): string {
  const configured = serverEnv("NEXTAUTH", "URL");
  if (configured) return configured.replace(/\/$/, "");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") || "https";
  if (host) return `${proto}://${host}`;
  return new URL(req.url).origin;
}

export function redirectUri(req: { headers: { get(name: string): string | null }; url: string }): string {
  return `${publicOrigin(req)}/api/auth/callback/google`;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function sign(payload: string): string {
  const secret = serverEnv("AUTH", "SECRET") ?? "";
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function createSessionCookie(user: SamUser): string {
  const payload = b64url(
    JSON.stringify({ ...user, exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400 })
  );
  return `${payload}.${sign(payload)}`;
}

export function readSession(req: { headers: { get(name: string): string | null } }): SamUser | null {
  if (!authConfigured()) return null;
  const cookieHeader = req.headers.get("cookie") ?? "";
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  if (!match) return null;
  const [payload, signature] = decodeURIComponent(match[1]).split(".");
  if (!payload || !signature) return null;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SamUser & { exp?: number };
    if (!data.sub || !data.email || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return { sub: data.sub, email: data.email, name: data.name || data.email, picture: data.picture };
  } catch {
    return null;
  }
}

export function sessionCookieOptions(maxAgeSeconds = SESSION_DAYS * 86400) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

export function newOAuthState(): string {
  return randomBytes(24).toString("base64url");
}

export function googleAuthUrl(req: { headers: { get(name: string): string | null }; url: string }, state: string): string {
  const params = new URLSearchParams({
    client_id: serverEnv("GOOGLE", "CLIENT", "ID") ?? "",
    redirect_uri: redirectUri(req),
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export async function exchangeGoogleCode(
  req: { headers: { get(name: string): string | null }; url: string },
  code: string
): Promise<SamUser | null> {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: serverEnv("GOOGLE", "CLIENT", "ID") ?? "",
      client_secret: serverEnv("GOOGLE", "CLIENT", "SECRET") ?? "",
      redirect_uri: redirectUri(req),
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!tokenRes.ok) {
    console.error(`[doksim] google token exchange failed status=${tokenRes.status}`);
    return null;
  }
  const token = (await tokenRes.json()) as { access_token?: string };
  if (!token.access_token) return null;
  const infoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${token.access_token}` },
    signal: AbortSignal.timeout(12000),
  });
  if (!infoRes.ok) {
    console.error(`[doksim] google userinfo failed status=${infoRes.status}`);
    return null;
  }
  const info = (await infoRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };
  if (!info.sub || !info.email || info.email_verified === false) return null;
  return { sub: info.sub, email: info.email, name: info.name || info.email, picture: info.picture };
}
