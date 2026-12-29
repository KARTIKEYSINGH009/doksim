import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getEnv, type ServerEnv } from "@/lib/env";
import { isSessionRevoked } from "@/lib/auth/revocation";

export const SESSION_ROLLING_TTL_SEC = 7 * 24 * 60 * 60; // 7 days (604800s)
export const SESSION_REFRESH_THRESHOLD_SEC = Math.floor(SESSION_ROLLING_TTL_SEC / 2); // 3.5 days
export const SESSION_ABSOLUTE_TTL_SEC = 30 * 24 * 60 * 60; // 30 days (2592000s)

const JWT_ALG = "HS256";
const JWT_ISSUER = "doksim";
const JWT_AUDIENCE = "doksim-web";

/**
 * P0.1 temporary pre-DB profile fields live inside the HttpOnly signed cookie so
 * /api/auth/me works without a database. In P0.3 (Neon Postgres), move profile fields
 * to the `users` table and keep only { sub, ver, iat, exp, abs_exp } in the cookie.
 */
export interface SessionUser {
  sub: string;
  email: string;
  name: string;
  picture?: string;
}

export interface SessionData {
  sub: string;
  ver: number;
  iat: number;
  exp: number;
  abs_exp: number;
  user: SessionUser;
}

interface SessionJwtPayload extends JWTPayload {
  sub: string;
  ver: number;
  abs_exp: number;
  email: string;
  name: string;
  picture?: string;
}

export function getSessionCookieName(env: ServerEnv = getEnv()): string {
  // __Host- prefix requires Secure + Path=/ + no Domain attribute (invalid on http://localhost)
  return env.APP_ORIGIN.startsWith("https://")
    ? "__Host-doksim_session"
    : "doksim_session";
}

function encodeSecret(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

export async function createSessionToken(
  user: SessionUser,
  options?: {
    version?: number;
    absExp?: number;
    nowSec?: number;
    env?: ServerEnv;
  }
): Promise<{ token: string; maxAge: number; data: SessionData }> {
  const env = options?.env ?? getEnv();
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const ver = options?.version ?? env.SESSION_MIN_VERSION;
  const absExp = options?.absExp ?? nowSec + SESSION_ABSOLUTE_TTL_SEC;

  if (absExp <= nowSec) {
    throw new Error("Cannot issue session token past absolute expiry");
  }

  const exp = Math.min(nowSec + SESSION_ROLLING_TTL_SEC, absExp);
  const maxAge = Math.max(0, exp - nowSec);

  const payload: SessionJwtPayload = {
    sub: user.sub,
    ver,
    abs_exp: absExp,
    email: user.email,
    name: user.name,
    ...(user.picture ? { picture: user.picture } : {}),
  };

  const token = await new SignJWT(payload)
    .setProtectedHeader({ alg: JWT_ALG, typ: "JWT" })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt(nowSec)
    .setExpirationTime(exp)
    .sign(encodeSecret(env.SESSION_SIGNING_SECRET));

  return {
    token,
    maxAge,
    data: {
      sub: user.sub,
      ver,
      iat: nowSec,
      exp,
      abs_exp: absExp,
      user,
    },
  };
}

export async function verifySessionToken(
  token: string,
  options?: { nowSec?: number; env?: ServerEnv }
): Promise<SessionData | null> {
  const env = options?.env ?? getEnv();
  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);

  const secrets = [env.SESSION_SIGNING_SECRET];
  if (env.SESSION_SIGNING_SECRET_PREVIOUS) {
    secrets.push(env.SESSION_SIGNING_SECRET_PREVIOUS);
  }

  for (const secret of secrets) {
    try {
      const { payload } = await jwtVerify(token, encodeSecret(secret), {
        algorithms: [JWT_ALG],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
        currentDate: new Date(nowSec * 1000),
        clockTolerance: 5,
      });

      const sub = typeof payload.sub === "string" ? payload.sub : "";
      const ver = typeof payload.ver === "number" ? payload.ver : 0;
      const iat = typeof payload.iat === "number" ? payload.iat : 0;
      const exp = typeof payload.exp === "number" ? payload.exp : 0;
      const absExp = typeof payload.abs_exp === "number" ? payload.abs_exp : 0;
      const email = typeof payload.email === "string" ? payload.email : "";
      const name = typeof payload.name === "string" ? payload.name : "";
      const picture = typeof payload.picture === "string" ? payload.picture : undefined;

      if (!sub || !email || !iat || !exp || !absExp) {
        return null;
      }

      // Enforce hard absolute expiry
      if (nowSec >= absExp) {
        return null;
      }

      // Enforce global minimum session version floor (P0.1).
      // P0.2 adds Redis per-user `revoked_ver:{sub}` check right here.
      if (ver < env.SESSION_MIN_VERSION) {
        return null;
      }

      return {
        sub,
        ver,
        iat,
        exp,
        abs_exp: absExp,
        user: { sub, email, name, ...(picture ? { picture } : {}) },
      };
    } catch {
      // Try next secret if dual-secret rotation is active
      continue;
    }
  }

  return null;
}

export function shouldRefreshSession(
  session: SessionData,
  nowSec: number = Math.floor(Date.now() / 1000)
): boolean {
  const remaining = session.exp - nowSec;
  return remaining > 0 && remaining < SESSION_REFRESH_THRESHOLD_SEC && session.exp < session.abs_exp;
}

export function buildSessionCookieOptions(
  maxAge: number,
  env: ServerEnv = getEnv()
) {
  const isHttps = env.APP_ORIGIN.startsWith("https://");
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax" as const,
    path: "/",
    maxAge,
    // Intentionally omit `domain` so cookie is strictly host-locked (__Host- compliant)
  };
}

export function attachSessionCookie(
  response: NextResponse,
  token: string,
  maxAge: number,
  env: ServerEnv = getEnv()
): void {
  response.cookies.set(
    getSessionCookieName(env),
    token,
    buildSessionCookieOptions(maxAge, env)
  );
}

export function clearSessionCookie(
  response: NextResponse,
  env: ServerEnv = getEnv()
): void {
  response.cookies.set(
    getSessionCookieName(env),
    "",
    buildSessionCookieOptions(0, env)
  );
}

/**
 * Reads and verifies the current session from Next.js request cookies.
 * Returns null if unauthenticated, tampered, expired, or below SESSION_MIN_VERSION.
 */
export async function getSession(env: ServerEnv = getEnv()): Promise<SessionData | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(getSessionCookieName(env))?.value;
  if (!raw) return null;
  const session = await verifySessionToken(raw, { env });
  if (!session) return null;
  // P0.2 per-user revocation (Redis revoked_ver, 60s isolate cache).
  // Fail-open inside isSessionRevoked if Redis is unreachable; AI routes
  // still fail closed on quota, so spend stays protected.
  if (await isSessionRevoked(session.sub, session.ver, { env })) return null;
  return session;
}

export class UnauthorizedError extends Error {
  readonly status = 401;
  constructor(message = "Authentication required") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/**
 * Enforces an authenticated session inside API route handlers.
 * Throws UnauthorizedError (HTTP 401) if no valid session exists.
 */
export async function requireSession(env: ServerEnv = getEnv()): Promise<SessionData> {
  const session = await getSession(env);
  if (!session) {
    throw new UnauthorizedError();
  }
  return session;
}
