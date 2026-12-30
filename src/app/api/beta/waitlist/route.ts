import { NextRequest, NextResponse } from "next/server";
import { assertJsonContentType, assertSameOrigin } from "@/lib/security/origin";
import { extractClientIp, hashIdentifier } from "@/lib/security/identifiers";
import { getRedisClient } from "@/lib/redis";
import { getEnv } from "@/lib/env";
import { waitlistSchema } from "@/lib/beta/validation";
import {
  BetaPepperConfigError,
  hashWaitlistEmail,
  maskEmailForStorage,
} from "@/lib/beta/invite";
import { BetaStoreUnavailableError, getDefaultBetaRepository } from "@/lib/beta/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/beta/waitlist
 * Persists hashed waitlist entry via NeonBetaRepository (explicit unchecked consent required).
 */
export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req, getEnv());
    assertJsonContentType(req);
  } catch {
    return NextResponse.json({ error: "forbidden_origin" }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const raw = body as Record<string, unknown>;
  const parsed = waitlistSchema.safeParse({ ...raw, consent: raw.consent ?? raw.consentGranted });
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", issues: parsed.error.issues.map((i) => i.message) },
      { status: 400 }
    );
  }
  if (parsed.data.website && parsed.data.website.trim().length > 0) {
    return NextResponse.json(
      { ok: true, joined: true, message: "You're on the beta waitlist. No spam — invite only." },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
  const env = getEnv();
  const redis = getRedisClient(env);
  if (!redis && env.APP_ENV === "production") {
    return NextResponse.json({ error: "waitlist_unavailable" }, { status: 503 });
  }
  if (redis) {
    const day = new Date().toISOString().slice(0, 10);
    const ipKey = `doksim:beta:wl:${day}:${hashIdentifier("ip", extractClientIp(req), env)}`;
    const count = await redis.incr(ipKey);
    if (count === 1) await redis.expire(ipKey, 86_400);
    if (count > 5) {
      return NextResponse.json(
        { error: "rate_limited", message: "Too many waitlist attempts today." },
        { status: 429, headers: { "Retry-After": "3600" } }
      );
    }
  }
  const emailNorm = parsed.data.email.toLowerCase();
  try {
    const saved = await getDefaultBetaRepository().insertWaitlist({
      emailHash: hashWaitlistEmail(emailNorm),
      emailMasked: maskEmailForStorage(emailNorm),
      note: parsed.data.note ?? null,
    });
    return NextResponse.json(
      {
        ok: true,
        joined: true,
        id: saved.id,
        created: saved.created,
        message: "You're on the beta waitlist. We'll email only if an invite opens — zero marketing spam.",
      },
      { status: saved.created ? 201 : 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError || err instanceof BetaPepperConfigError) {
      return NextResponse.json(
        { error: "waitlist_unavailable", message: "Waitlist storage is not available yet." },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }
}

/**
 * DELETE /api/beta/waitlist
 * Allows self-removal from waitlist by email (hashed lookup, no enumeration).
 */
export async function DELETE(req: NextRequest) {
  try {
    assertSameOrigin(req, getEnv());
    assertJsonContentType(req);
  } catch {
    return NextResponse.json({ error: "forbidden_origin" }, { status: 403 });
  }
  let body: { email?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email.includes("@")) {
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }

  try {
    await getDefaultBetaRepository().deleteWaitlist(hashWaitlistEmail(email));
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError || err instanceof BetaPepperConfigError) {
      return NextResponse.json({ error: "waitlist_unavailable" }, { status: 503 });
    }
    throw err;
  }

  return NextResponse.json(
    { ok: true, deleted: true, removed: true },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
