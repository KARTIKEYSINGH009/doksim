import { NextRequest, NextResponse } from "next/server";
import { guardSyncRoute } from "@/lib/security/sync-guard";
import {
  SyncOptInRequiredError,
  VersionConflictError,
} from "@/lib/db/repository";
import { updateCasePayloadSchema } from "@/lib/sync/validation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: { id: string } };

export async function GET(req: NextRequest, ctx: RouteContext) {
  const guard = await guardSyncRoute(req, { requireMutationChecks: false, requireBetaGate: true });
  if (!guard.ok) return guard.errorResponse;

  try {
    const row = await guard.repo.getCaseById(guard.session.sub, ctx.params.id);
    if (!row) {
      return NextResponse.json(
        { error: "not_found" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { case: row },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof SyncOptInRequiredError) {
      return NextResponse.json(
        { error: "sync_opt_in_required", message: err.message },
        { status: 403 }
      );
    }
    throw err;
  }
}

export async function PUT(req: NextRequest, ctx: RouteContext) {
  const guard = await guardSyncRoute(req, { requireMutationChecks: true, requireBetaGate: true });
  if (!guard.ok) return guard.errorResponse;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const parsed = updateCasePayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "validation_error", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  try {
    const updated = await guard.repo.updateCaseWithVersion(
      guard.session.sub,
      ctx.params.id,
      parsed.data
    );
    if (!updated) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json(
      { case: updated },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof SyncOptInRequiredError) {
      return NextResponse.json(
        { error: "sync_opt_in_required", message: err.message },
        { status: 403 }
      );
    }
    if (err instanceof VersionConflictError) {
      return NextResponse.json(
        {
          error: "version_conflict",
          message: err.message,
          serverCase: err.serverCase,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }
}

export async function DELETE(req: NextRequest, ctx: RouteContext) {
  const guard = await guardSyncRoute(req, {
    requireMutationChecks: true,
    requireJson: false,
    requireBetaGate: true,
  });
  if (!guard.ok) return guard.errorResponse;

  try {
    const deleted = await guard.repo.tombstoneDeleteCase(
      guard.session.sub,
      ctx.params.id
    );
    if (!deleted) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json(
      { case: deleted, deleted: true },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof SyncOptInRequiredError) {
      return NextResponse.json(
        { error: "sync_opt_in_required", message: err.message },
        { status: 403 }
      );
    }
    throw err;
  }
}
