import { NextRequest, NextResponse } from "next/server";
import { guardSyncRoute } from "@/lib/security/sync-guard";
import {
  CaseLimitExceededError,
  SyncOptInRequiredError,
} from "@/lib/db/repository";
import { upsertCasePayloadSchema } from "@/lib/sync/validation";
import { FEATURE_REQUIRED_CONSENTS } from "@/lib/privacy/consent";
import { enforceConsentGate, enforceRedactionGate } from "@/lib/privacy/gate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const guard = await guardSyncRoute(req, { requireMutationChecks: false, requireBetaGate: true });
  if (!guard.ok) return guard.errorResponse;

  const limitParam = Number(req.nextUrl.searchParams.get("limit") ?? "20");
  const cursorParam = req.nextUrl.searchParams.get("cursor");
  const includeDeleted = req.nextUrl.searchParams.get("includeDeleted") === "true";

  const cursorDate = cursorParam ? new Date(cursorParam) : undefined;
  if (cursorDate && Number.isNaN(cursorDate.getTime())) {
    return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
  }

  try {
    const result = await guard.repo.listCases(guard.session.sub, {
      limit: Number.isFinite(limitParam) ? limitParam : 20,
      cursorUpdatedAt: cursorDate,
      includeDeleted,
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof SyncOptInRequiredError) {
      return NextResponse.json(
        { error: "sync_opt_in_required", message: err.message },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }
}

export async function POST(req: NextRequest) {
  const guard = await guardSyncRoute(req, { requireMutationChecks: true, requireBetaGate: true });
  if (!guard.ok) return guard.errorResponse;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = upsertCasePayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "validation_error", issues: parsed.error.issues },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const consentGate = await enforceConsentGate(guard.session.sub, FEATURE_REQUIRED_CONSENTS.sync);
  if (!consentGate.ok) return consentGate.errorResponse;
  const rawBody = body as Record<string, unknown>;
  const redactionGate = await enforceRedactionGate({
    text: parsed.data.redactedText,
    redaction_confirmed: rawBody.redaction_confirmed ?? parsed.data.redactionConfirmed,
    redaction_version: rawBody.redaction_version,
    redaction_overrides: rawBody.redaction_overrides,
  }, { userSub: guard.session.sub, routeName: "/api/cases" });
  if (!redactionGate.ok) return redactionGate.errorResponse;

  try {
    const { caseRow, created, duplicateContent } = await guard.repo.upsertCase(
      guard.session.sub,
      parsed.data
    );
    return NextResponse.json(
      { case: caseRow, created, duplicateContent },
      {
        status: created ? 201 : 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    if (err instanceof SyncOptInRequiredError) {
      return NextResponse.json(
        { error: "sync_opt_in_required", message: err.message },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (err instanceof CaseLimitExceededError) {
      return NextResponse.json(
        { error: "case_limit_exceeded", message: err.message },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }
}
