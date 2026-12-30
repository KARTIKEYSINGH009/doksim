import { NextRequest, NextResponse } from "next/server";
import { guardAccountRoute } from "@/lib/security/sync-guard";
import { scanIncomingTextForPii } from "@/lib/privacy/pii-check";
import { checkFeedbackRateLimit, feedbackSchema } from "@/lib/beta/validation";
import { enforceBetaGate } from "@/lib/beta/gate";
import { BetaStoreUnavailableError, getDefaultBetaRepository } from "@/lib/beta/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/beta/feedback — persists scrubbed feedback via NeonBetaRepository (RLS self-scoped).
 */
export async function POST(req: NextRequest) {
  const guard = await guardAccountRoute(req, { requireMutationChecks: true });
  if (!guard.ok) return guard.errorResponse;
  const session = guard.session;

  let gate;
  try {
    gate = await enforceBetaGate({
    userSub: session.sub,
    email: session.user.email,
    name: session.user.name,
      emailVerified: true,
    });
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError) {
      return NextResponse.json({ error: "beta_store_unavailable", message: err.message }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    throw err;
  }
  if (!gate.allowed) return gate.errorResponse;

  if (!(await checkFeedbackRateLimit(session.sub))) {
    return NextResponse.json(
      { error: "rate_limited", message: "Feedback limit reached for today (10/day)." },
      { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "3600" } }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  const parsed = feedbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", issues: parsed.error.issues.map((i) => i.message) },
      { status: 400 }
    );
  }
  const excerpt = parsed.data.attachRedactedExcerpt ? parsed.data.redactedExcerpt ?? null : null;
  const piiScan = scanIncomingTextForPii(`${parsed.data.message}\n${excerpt ?? ""}`);
  if (piiScan.hasPii) {
    return NextResponse.json(
      { error: "PII_DETECTED", categories: piiScan.categories, message: "Please remove personal details before submitting feedback." },
      { status: 422, headers: { "Cache-Control": "no-store" } }
    );
  }

  let saved;
  try {
    saved = await getDefaultBetaRepository().insertFeedback({
      userSub: session.sub,
      profile: { email: session.user.email, name: session.user.name },
      category: parsed.data.category,
      rating: parsed.data.rating ?? null,
      message: parsed.data.message,
      redactedExcerpt: excerpt,
    });
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError) {
      return NextResponse.json({ error: "beta_store_unavailable", message: "Feedback storage is not available yet." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    throw err;
  }

  return NextResponse.json(
    { ok: true, received: true, id: saved.id, createdAt: saved.createdAt, message: "Thanks — Kartikey reviews every beta note directly." },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * GET /api/beta/feedback — lists the signed-in user's own feedback entries (FORCE RLS).
 */
export async function GET(req: NextRequest) {
  const guard = await guardAccountRoute(req, { requireMutationChecks: false });
  if (!guard.ok) return guard.errorResponse;
  let items;
  try {
    items = await getDefaultBetaRepository().listMyFeedback(guard.session.sub, 20);
  } catch (err) {
    if (err instanceof BetaStoreUnavailableError) {
      return NextResponse.json({ error: "beta_store_unavailable", message: err.message }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    throw err;
  }
  return NextResponse.json(
    { ok: true, items },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
