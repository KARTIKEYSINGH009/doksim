import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { getPrivacyRepository } from "@/lib/privacy/consent-repository";
import { scanIncomingTextForPii } from "@/lib/privacy/pii-check";
import { getPrivacyContactConfig } from "@/lib/privacy/content";
import { getRedisClient, type RedisLike } from "@/lib/redis";
import { hashIdentifier } from "@/lib/security/identifiers";
import { getEnv } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const privacyRequestSchema = z.object({
  requestType: z.enum([
    "grievance",
    "access",
    "correction",
    "erasure",
    "withdrawal_help",
    "other",
  ]),
  summary: z
    .string()
    .trim()
    .min(5, "Please describe your request in at least 5 characters.")
    .max(1000, "Please keep your request under 1,000 characters and do not paste conversations."),
});

const REQUEST_LIMIT_PER_DAY = 5;

async function checkPrivacyRequestRateLimit(
  userSub: string,
  redisOverride?: RedisLike | null
): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  const env = getEnv();
  const redis = redisOverride !== undefined ? redisOverride : getRedisClient(env);
  if (!redis) {
    // Fail-closed in production (consistent with P0.2)
    return env.APP_ENV === "production"
      ? { allowed: false, retryAfterSec: 60 }
      : { allowed: true };
  }

  const day = new Date().toISOString().slice(0, 10);
  const subHash = hashIdentifier("user", userSub, env);
  const key = `doksim:rl:privacy_req:${day}:${subHash}`;
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, 86_400);
  }
  if (count > REQUEST_LIMIT_PER_DAY) {
    return { allowed: false, retryAfterSec: 3600 };
  }
  return { allowed: true };
}

/**
 * POST /api/privacy/request
 * DPDP/GDPR grievance and privacy-rights intake endpoint.
 * - Authenticated + same-origin + Redis rate-limited (5/day/user).
 * - Rejects raw PII / conversation pastes (422 PII_DETECTED, never echoes PII).
 * - Stores request without conversation content and returns reference code + SLA.
 */
export async function POST(req: NextRequest) {
  const guard = await guardAccountRoute(req, { requireMutationChecks: true });
  if (!guard.ok) return guard.errorResponse;

  const rl = await checkPrivacyRequestRateLimit(guard.session.sub);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "rate_limited",
        message: "Too many privacy requests today. Please email our Grievance Officer directly.",
      },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rl.retryAfterSec ?? 3600),
        },
      }
    );
  }

  const privacyRepo = getPrivacyRepository();
  if (!privacyRepo) {
    return NextResponse.json(
      { error: "privacy_store_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = privacyRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", issues: parsed.error.issues.map((i) => i.message) },
      { status: 400 }
    );
  }

  // Ensure user did not paste raw PII or conversation transcripts into the grievance box
  const piiScan = scanIncomingTextForPii(parsed.data.summary);
  if (piiScan.hasPii) {
    return NextResponse.json(
      {
        error: "PII_DETECTED",
        categories: piiScan.categories,
        count: piiScan.count,
        message:
          "Please remove personal details (emails, phone numbers, IDs) from your summary before submitting.",
      },
      { status: 422, headers: { "Cache-Control": "no-store" } }
    );
  }

  const created = await privacyRepo.createPrivacyRequest(guard.session.sub, {
    requestType: parsed.data.requestType,
    summary: parsed.data.summary,
    userProfile: { email: guard.session.user.email, name: guard.session.user.name, picture: guard.session.user.picture ?? null },
  });

  const contact = getPrivacyContactConfig();

  return NextResponse.json(
    {
      referenceCode: created.referenceCode,
      status: created.status,
      createdAt: created.createdAt,
      acknowledgement:
        "Your privacy request has been received. We acknowledge within 48 hours and aim to resolve within 30 days under India's DPDP Act and GDPR timelines.",
      grievanceContact: contact.grievanceOfficerEmail,
    },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}
