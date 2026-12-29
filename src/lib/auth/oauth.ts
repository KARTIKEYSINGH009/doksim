import crypto from "node:crypto";
import { createRemoteJWKSet, jwtVerify, SignJWT, type JWTPayload } from "jose";
import { NextResponse } from "next/server";
import { getEnv, type ServerEnv } from "@/lib/env";
import type { SessionUser } from "@/lib/auth/session";

const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS_URI = new URL("https://www.googleapis.com/oauth2/v3/certs");
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

const OAUTH_TX_TTL_SEC = 10 * 60; // 10 minutes
const ALLOWED_NEXT_PREFIXES = ["/", "/desk", "/case", "/chat", "/settings"];

let cachedGoogleJwks: ReturnType<typeof createRemoteJWKSet> | null = null;

function getGoogleJwks() {
  if (!cachedGoogleJwks) {
    cachedGoogleJwks = createRemoteJWKSet(GOOGLE_JWKS_URI);
  }
  return cachedGoogleJwks;
}

export interface OAuthTransaction {
  state: string;
  code_verifier: string;
  nonce: string;
  next: string;
}

export function getOAuthTxCookieName(env: ServerEnv = getEnv()): string {
  return env.APP_ORIGIN.startsWith("https://")
    ? "__Host-doksim_oauth_tx"
    : "doksim_oauth_tx";
}

function encodeSecret(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/**
 * Always derives redirect_uri from validated APP_ORIGIN (never from Host / X-Forwarded-Host).
 */
export function buildGoogleRedirectUri(env: ServerEnv = getEnv()): string {
  return new URL("/api/auth/callback/google", env.APP_ORIGIN).toString();
}

/**
 * Strictly sanitizes post-login `next` path to block open redirects.
 * Only relative app paths matching ALLOWED_NEXT_PREFIXES are permitted; everything else -> "/".
 */
export function sanitizeNextPath(rawNext: string | null | undefined): string {
  if (!rawNext || typeof rawNext !== "string") return "/";

  const trimmed = rawNext.trim();

  // Must start with single "/" and never "//", "/", protocol schemes, control chars, or "@"
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("://") ||
    trimmed.includes("\\") ||
    trimmed.includes("@") ||
    /[\r\n\0]/.test(trimmed)
  ) {
    return "/";
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, "https://doksim.invalid");
  } catch {
    return "/";
  }

  // Ensure URL parser didn't escape to another host
  if (parsed.origin !== "https://doksim.invalid") {
    return "/";
  }

  const pathname = parsed.pathname;
  const allowed = ALLOWED_NEXT_PREFIXES.some((prefix) =>
    prefix === "/"
      ? pathname === "/"
      : pathname === prefix || pathname.startsWith(`${prefix}/`)
  );

  if (!allowed) return "/";

  return `${pathname}${parsed.search}`;
}

export function generateRandomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function computePkceChallenge(codeVerifier: string): string {
  return crypto.createHash("sha256").update(codeVerifier).digest("base64url");
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Still execute constant-time compare against self to avoid length-timing hints
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function createOAuthTransaction(
  nextPath: string | null | undefined,
  env: ServerEnv = getEnv()
): Promise<{
  tx: OAuthTransaction;
  signedCookieValue: string;
  authorizeUrl: string;
}> {
  const state = generateRandomToken(32);
  const codeVerifier = generateRandomToken(48);
  const nonce = generateRandomToken(32);
  const next = sanitizeNextPath(nextPath);

  const tx: OAuthTransaction = {
    state,
    code_verifier: codeVerifier,
    nonce,
    next,
  };

  const signedCookieValue = await new SignJWT(tx as unknown as JWTPayload)
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer("doksim-oauth-tx")
    .setIssuedAt()
    .setExpirationTime(`${OAUTH_TX_TTL_SEC}s`)
    .sign(encodeSecret(env.SESSION_SIGNING_SECRET));

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: buildGoogleRedirectUri(env),
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: computePkceChallenge(codeVerifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });

  return {
    tx,
    signedCookieValue,
    authorizeUrl: `${GOOGLE_AUTH_ENDPOINT}?${params.toString()}`,
  };
}

export async function verifyOAuthTransactionCookie(
  rawCookie: string | undefined,
  env: ServerEnv = getEnv()
): Promise<OAuthTransaction | null> {
  if (!rawCookie) return null;

  try {
    const { payload } = await jwtVerify(
      rawCookie,
      encodeSecret(env.SESSION_SIGNING_SECRET),
      {
        algorithms: ["HS256"],
        issuer: "doksim-oauth-tx",
      }
    );

    if (
      typeof payload.state !== "string" ||
      typeof payload.code_verifier !== "string" ||
      typeof payload.nonce !== "string" ||
      typeof payload.next !== "string"
    ) {
      return null;
    }

    return {
      state: payload.state,
      code_verifier: payload.code_verifier,
      nonce: payload.nonce,
      next: sanitizeNextPath(payload.next),
    };
  } catch {
    return null;
  }
}

export function attachOAuthTxCookie(
  response: NextResponse,
  signedValue: string,
  env: ServerEnv = getEnv()
): void {
  const isHttps = env.APP_ORIGIN.startsWith("https://");
  response.cookies.set(getOAuthTxCookieName(env), signedValue, {
    httpOnly: true,
    secure: isHttps,
    // SameSite=Lax is REQUIRED so the cookie survives Google's top-level GET callback redirect
    sameSite: "lax",
    path: "/",
    maxAge: OAUTH_TX_TTL_SEC,
  });
}

export function clearOAuthTxCookie(
  response: NextResponse,
  env: ServerEnv = getEnv()
): void {
  const isHttps = env.APP_ORIGIN.startsWith("https://");
  response.cookies.set(getOAuthTxCookieName(env), "", {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

export async function exchangeGoogleCodeForIdToken(
  code: string,
  codeVerifier: string,
  env: ServerEnv = getEnv()
): Promise<string> {
  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    redirect_uri: buildGoogleRedirectUri(env),
    grant_type: "authorization_code",
    code_verifier: codeVerifier,
  });

  const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(`Google token exchange failed with status ${res.status}`);
  }

  const json = (await res.json()) as { id_token?: unknown };
  if (typeof json.id_token !== "string" || json.id_token.length === 0) {
    throw new Error("Google token response missing id_token");
  }

  return json.id_token;
}

/**
 * Cryptographically verifies Google's ID token via Google's JWKS endpoint,
 * checking iss, aud, exp, nonce (timing-safe), email_verified, and sub.
 */
export async function verifyGoogleIdToken(
  idToken: string,
  expectedNonce: string,
  env: ServerEnv = getEnv()
): Promise<SessionUser> {
  const { payload } = await jwtVerify(idToken, getGoogleJwks(), {
    issuer: GOOGLE_ISSUERS,
    audience: env.GOOGLE_CLIENT_ID,
    clockTolerance: 60,
  });

  const tokenNonce = typeof payload.nonce === "string" ? payload.nonce : "";
  if (!tokenNonce || !timingSafeEqualStr(tokenNonce, expectedNonce)) {
    throw new Error("Google ID token nonce mismatch");
  }

  if (payload.email_verified !== true) {
    throw new Error("Google account email is not verified");
  }

  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const email = typeof payload.email === "string" ? payload.email : "";
  const name =
    typeof payload.name === "string" && payload.name.trim().length > 0
      ? payload.name.trim()
      : email.split("@")[0] ?? "User";
  const picture = typeof payload.picture === "string" ? payload.picture : undefined;

  if (!sub || !email) {
    throw new Error("Google ID token missing required sub or email claims");
  }

  return {
    sub,
    email,
    name,
    ...(picture ? { picture } : {}),
  };
}
