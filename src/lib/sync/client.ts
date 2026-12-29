import type { CaseRow } from "@/lib/db/schema";
import type { LocalCaseCandidate } from "@/lib/sync/import-local";
import { markCaseIdsSynced } from "@/lib/sync/import-local";

const SYNC_QUEUE_STORAGE_KEY = "doksim_sync_queue_v1";

export type SyncStatus =
  | "local_only"
  | "syncing"
  | "synced"
  | "conflict"
  | "offline_queued"
  | "error";

interface QueuedOp {
  type: "upsert" | "update";
  caseId?: string;
  expectedVersion?: number;
  payload: LocalCaseCandidate;
  queuedAt: string;
}

function readQueue(): QueuedOp[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SYNC_QUEUE_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as QueuedOp[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(items: QueuedOp[]): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(SYNC_QUEUE_STORAGE_KEY, JSON.stringify(items));
}

export async function pullSyncedCases(cursor?: string): Promise<{
  items: CaseRow[];
  nextCursor: string | null;
}> {
  const url = cursor ? `/api/cases?cursor=${encodeURIComponent(cursor)}` : "/api/cases";
  const res = await fetch(url, { method: "GET", cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Failed to fetch synced cases (${res.status})`);
  }
  return (await res.json()) as { items: CaseRow[]; nextCursor: string | null };
}

export async function pushCaseUpsert(
  payload: LocalCaseCandidate
): Promise<
  | { status: "synced"; caseRow: CaseRow }
  | { status: "offline_queued" }
  | { status: "local_only" }
> {
  try {
    const res = await fetch("/api/cases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (res.status === 403) {
      // User has not opted in to cloud sync — stay local-only
      return { status: "local_only" };
    }

    if (!res.ok) {
      throw new Error(`Sync push failed (${res.status})`);
    }

    const data = (await res.json()) as { case: CaseRow };
    markCaseIdsSynced([payload.clientCaseId]);
    return { status: "synced", caseRow: data.case };
  } catch {
    const q = readQueue().filter((op) => op.payload.clientCaseId !== payload.clientCaseId);
    q.push({ type: "upsert", payload, queuedAt: new Date().toISOString() });
    writeQueue(q);
    return { status: "offline_queued" };
  }
}

export async function pushCaseUpdate(params: {
  caseId: string;
  expectedVersion: number;
  payload: LocalCaseCandidate;
}): Promise<
  | { status: "synced"; caseRow: CaseRow }
  | { status: "conflict"; serverCase: CaseRow }
  | { status: "offline_queued" }
> {
  try {
    const res = await fetch(`/api/cases/${encodeURIComponent(params.caseId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedVersion: params.expectedVersion,
        title: params.payload.title,
        redactedText: params.payload.redactedText,
        redactionConfirmed: true,
        dossier: params.payload.dossier,
        deskDrawer: params.payload.deskDrawer,
      }),
    });

    if (res.status === 409) {
      const body = (await res.json()) as { serverCase: CaseRow };
      return { status: "conflict", serverCase: body.serverCase };
    }

    if (!res.ok) {
      throw new Error(`Update failed (${res.status})`);
    }

    const body = (await res.json()) as { case: CaseRow };
    return { status: "synced", caseRow: body.case };
  } catch {
    const q = readQueue().filter(
      (op) => op.payload.clientCaseId !== params.payload.clientCaseId
    );
    q.push({
      type: "update",
      caseId: params.caseId,
      expectedVersion: params.expectedVersion,
      payload: params.payload,
      queuedAt: new Date().toISOString(),
    });
    writeQueue(q);
    return { status: "offline_queued" };
  }
}

export async function flushSyncQueue(): Promise<{ flushed: number; remaining: number }> {
  const queue = readQueue();
  if (queue.length === 0) return { flushed: 0, remaining: 0 };

  const remaining: QueuedOp[] = [];
  let flushed = 0;

  for (const op of queue) {
    if (op.type === "upsert") {
      const res = await pushCaseUpsert(op.payload);
      if (res.status === "synced") flushed += 1;
      else if (res.status === "offline_queued") remaining.push(op);
    } else if (op.type === "update" && op.caseId && op.expectedVersion) {
      const res = await pushCaseUpdate({
        caseId: op.caseId,
        expectedVersion: op.expectedVersion,
        payload: op.payload,
      });
      if (res.status === "synced") flushed += 1;
      else if (res.status === "offline_queued") remaining.push(op);
    }
  }

  writeQueue(remaining);
  return { flushed, remaining: remaining.length };
}
