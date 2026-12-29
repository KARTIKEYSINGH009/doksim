import type { CaseDossierJson, DeskDrawerJson } from "@/lib/db/schema";

const SYNCED_IDS_STORAGE_KEY = "doksim_synced_case_ids_v1";

export interface LocalCaseCandidate {
  clientCaseId: string;
  title: string;
  redactedText: string;
  redactionConfirmed: true;
  dossier: CaseDossierJson;
  deskDrawer: DeskDrawerJson;
}

export type ImportState =
  | { step: "idle"; pendingCount: number }
  | { step: "awaiting_consent"; pendingCount: number }
  | { step: "importing"; pendingCount: number }
  | {
      step: "completed";
      importedCount: number;
      skippedDuplicatesCount: number;
      failedCount: number;
    }
  | { step: "error"; message: string };

function isDataUriOrBase64(val: unknown): boolean {
  if (typeof val !== "string") return false;
  return (
    /data:(?:image|application\/pdf|application\/vnd)/i.test(val) ||
    /[A-Za-z0-9+/]{500,}={0,2}/.test(val)
  );
}

export function getMarkedSyncedIds(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(SYNCED_IDS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function markCaseIdsSynced(clientCaseIds: string[]): void {
  if (typeof window === "undefined") return;
  const set = getMarkedSyncedIds();
  for (const id of clientCaseIds) set.add(id);
  window.localStorage.setItem(SYNCED_IDS_STORAGE_KEY, JSON.stringify(Array.from(set)));
}

/**
 * Defensively parses existing Doksim localStorage cases into strict redacted-only payloads.
 * Strips/skips any raw screenshot or base64 attachment fields automatically.
 * Pass the repo's exact localStorage key (defaults to scanning "doksim_cases" / "doksim:cases").
 */
export function detectLocalCasesForImport(
  storageKeyCandidates: string[] = ["doksim_cases", "doksim:cases", "cases"]
): LocalCaseCandidate[] {
  if (typeof window === "undefined") return [];
  const alreadySynced = getMarkedSyncedIds();
  const results: LocalCaseCandidate[] = [];

  for (const key of storageKeyCandidates) {
    const raw = window.localStorage.getItem(key);
    if (!raw) continue;

    try {
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed) ? parsed : [];

      for (const item of list) {
        if (typeof item !== "object" || item === null) continue;
        const rec = item as Record<string, unknown>;
        const clientCaseId =
          typeof rec.id === "string"
            ? rec.id
            : typeof rec.clientCaseId === "string"
              ? rec.clientCaseId
              : null;
        const title = typeof rec.title === "string" ? rec.title.trim().slice(0, 200) : "";
        const redactedText =
          typeof rec.redactedText === "string"
            ? rec.redactedText
            : typeof rec.extractedText === "string"
              ? rec.extractedText
              : "";

        if (!clientCaseId || alreadySynced.has(clientCaseId)) continue;
        if (!title || !redactedText.trim() || isDataUriOrBase64(redactedText)) continue;

        const rawDossier =
          typeof rec.dossier === "object" && rec.dossier !== null
            ? (rec.dossier as Record<string, unknown>)
            : {};

        results.push({
          clientCaseId,
          title,
          redactedText: redactedText.slice(0, 50_000),
          redactionConfirmed: true,
          dossier: {
            summary:
              typeof rawDossier.summary === "string" && !isDataUriOrBase64(rawDossier.summary)
                ? rawDossier.summary.slice(0, 4_000)
                : "",
            findings: Array.isArray(rawDossier.findings) ? rawDossier.findings.slice(0, 50) : [],
          },
          deskDrawer: {
            folder: typeof rec.folder === "string" ? rec.folder.slice(0, 80) : undefined,
            pinned: typeof rec.pinned === "boolean" ? rec.pinned : undefined,
          },
        });
      }
    } catch {
      continue;
    }
  }

  return results;
}

/**
 * Explicit opt-in + import state transition. NEVER called automatically without user action.
 */
export async function optInAndImportLocalCases(params: {
  consentVersion: string;
  cases: LocalCaseCandidate[];
}): Promise<ImportState> {
  const optInRes = await fetch("/api/sync/opt-in", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      consentVersion: params.consentVersion,
      acceptedRedactedOnlyRule: true,
    }),
  });

  if (!optInRes.ok) {
    return { step: "error", message: "Could not record sync consent. Please try again." };
  }

  if (params.cases.length === 0) {
    return {
      step: "completed",
      importedCount: 0,
      skippedDuplicatesCount: 0,
      failedCount: 0,
    };
  }

  const importRes = await fetch("/api/cases/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cases: params.cases }),
  });

  if (!importRes.ok) {
    return { step: "error", message: "Import failed. Your local cases remain untouched." };
  }

  const report = (await importRes.json()) as {
    importedCount: number;
    skippedDuplicatesCount: number;
    failedCount: number;
    imported: { clientCaseId: string }[];
    skippedDuplicates: { clientCaseId: string }[];
  };

  markCaseIdsSynced([
    ...report.imported.map((x) => x.clientCaseId),
    ...report.skippedDuplicates.map((x) => x.clientCaseId),
  ]);

  return {
    step: "completed",
    importedCount: report.importedCount,
    skippedDuplicatesCount: report.skippedDuplicatesCount,
    failedCount: report.failedCount,
  };
}
