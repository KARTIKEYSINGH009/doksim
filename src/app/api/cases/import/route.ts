import { NextRequest, NextResponse } from "next/server";
import { guardSyncRoute } from "@/lib/security/sync-guard";
import {
  CaseLimitExceededError,
  SyncOptInRequiredError,
} from "@/lib/db/repository";
import {
  bulkImportPayloadSchema,
  upsertCasePayloadSchema,
} from "@/lib/sync/validation";
import { FEATURE_REQUIRED_CONSENTS } from "@/lib/privacy/consent";
import { enforceConsentGate, enforceRedactionGate } from "@/lib/privacy/gate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Idempotent bulk import for existing localStorage cases after user opts in to sync.
 * Deduplicates by clientCaseId AND normalized redacted contentHash; returns partial-failure report.
 */
export async function POST(req: NextRequest) {
  const guard = await guardSyncRoute(req, { requireMutationChecks: true, requireBetaGate: true });
  if (!guard.ok) return guard.errorResponse;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const batch = bulkImportPayloadSchema.safeParse(body);
  if (!batch.success) {
    return NextResponse.json(
      { error: "validation_error", issues: batch.error.issues },
      { status: 400 }
    );
  }

  const consentGate = await enforceConsentGate(guard.session.sub, FEATURE_REQUIRED_CONSENTS.sync);
  if (!consentGate.ok) return consentGate.errorResponse;

  const imported: { id: string; clientCaseId: string }[] = [];
  const skippedDuplicates: { id: string; clientCaseId: string }[] = [];
  const failed: { index: number; clientCaseId?: string; reason: string }[] = [];

  for (let i = 0; i < batch.data.cases.length; i++) {
    const rawItem = batch.data.cases[i];
    const parsedItem = upsertCasePayloadSchema.safeParse(rawItem);

    if (!parsedItem.success) {
      const maybeId =
        typeof rawItem === "object" &&
        rawItem !== null &&
        "clientCaseId" in rawItem &&
        typeof (rawItem as { clientCaseId?: unknown }).clientCaseId === "string"
          ? (rawItem as { clientCaseId: string }).clientCaseId
          : undefined;
      failed.push({
        index: i,
        clientCaseId: maybeId,
        reason: parsedItem.error.issues.map((x) => x.message).join("; "),
      });
      continue;
    }

    const rawRecord = rawItem as Record<string, unknown>;
    const redactionGate = await enforceRedactionGate({
      text: parsedItem.data.redactedText,
      redaction_confirmed: rawRecord.redaction_confirmed ?? parsedItem.data.redactionConfirmed,
      redaction_version: rawRecord.redaction_version,
      redaction_overrides: rawRecord.redaction_overrides,
    }, { userSub: guard.session.sub, routeName: "/api/cases/import" });
    if (!redactionGate.ok) {
      failed.push({ index: i, clientCaseId: parsedItem.data.clientCaseId, reason: "redaction_gate_rejected" });
      continue;
    }

    try {
      const res = await guard.repo.upsertCase(guard.session.sub, parsedItem.data);
      if (res.created) {
        imported.push({
          id: res.caseRow.id,
          clientCaseId: res.caseRow.clientCaseId,
        });
      } else {
        skippedDuplicates.push({
          id: res.caseRow.id,
          clientCaseId: res.caseRow.clientCaseId,
        });
      }
    } catch (err) {
      if (err instanceof SyncOptInRequiredError) {
        return NextResponse.json(
          { error: "sync_opt_in_required", message: err.message },
          { status: 403 }
        );
      }
      if (err instanceof CaseLimitExceededError) {
        failed.push({
          index: i,
          clientCaseId: parsedItem.data.clientCaseId,
          reason: err.message,
        });
        continue;
      }
      failed.push({
        index: i,
        clientCaseId: parsedItem.data.clientCaseId,
        reason: "unexpected_import_error",
      });
    }
  }

  return NextResponse.json(
    {
      importedCount: imported.length,
      skippedDuplicatesCount: skippedDuplicates.length,
      failedCount: failed.length,
      imported,
      skippedDuplicates,
      failed,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
