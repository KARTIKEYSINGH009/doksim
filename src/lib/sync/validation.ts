import crypto from "node:crypto";
import { z } from "zod";

export const MAX_CASES_PER_USER = 50;
export const MAX_TITLE_CHARS = 200;
export const MAX_REDACTED_TEXT_CHARS = 50_000;
export const MAX_DOSSIER_BYTES = 32_768;
export const MAX_DRAWER_BYTES = 10_240;
export const MAX_IMPORT_BATCH = 50;

const DATA_URI_REGEX = /data:(?:image|application\/pdf|application\/vnd|audio|video)\//i;
const LARGE_BASE64_REGEX = /[A-Za-z0-9+/]{500,}={0,2}/;

/**
 * Rejects accidental raw file data URIs or large base64 blobs inside text fields.
 * Enforces the non-negotiable P0.3 rule: raw screenshots/PDFs/DOCX NEVER sync to the server.
 */
export function containsRawFileOrBase64(value: string): boolean {
  return DATA_URI_REGEX.test(value) || LARGE_BASE64_REGEX.test(value);
}

const safeText = (maxLen: number, label: string) =>
  z
    .string()
    .max(maxLen, `${label} exceeds maximum length of ${maxLen} characters`)
    .refine(
      (v) => !containsRawFileOrBase64(v),
      `${label} must contain redacted plain text only (raw files or base64 blobs are forbidden)`
    );

export const dossierFindingSchema = z
  .object({
    id: z.string().min(1).max(100),
    claim: safeText(1_000, "finding.claim"),
    honestyLabel: z.enum([
      "Observed",
      "Plausible read",
      "Speculative",
      "Insufficient evidence",
    ]),
    exactQuote: safeText(2_000, "finding.exactQuote"),
    charStart: z.number().int().min(0).optional(),
    charEnd: z.number().int().min(0).optional(),
  })
  .strict();

export const caseDossierSchema = z
  .object({
    summary: safeText(4_000, "dossier.summary"),
    findings: z.array(dossierFindingSchema).max(50),
    updatedAt: z.string().max(64).optional(),
  })
  .strict()
  .refine(
    (d) => Buffer.byteLength(JSON.stringify(d), "utf8") <= MAX_DOSSIER_BYTES,
    `dossier exceeds ${MAX_DOSSIER_BYTES} byte limit`
  );

export const deskDrawerSchema = z
  .object({
    folder: safeText(80, "deskDrawer.folder").optional(),
    tags: z.array(safeText(40, "deskDrawer.tag")).max(20).optional(),
    pinned: z.boolean().optional(),
    notes: safeText(4_000, "deskDrawer.notes").optional(),
  })
  .strict()
  .refine(
    (d) => Buffer.byteLength(JSON.stringify(d), "utf8") <= MAX_DRAWER_BYTES,
    `deskDrawer exceeds ${MAX_DRAWER_BYTES} byte limit`
  );

export const upsertCasePayloadSchema = z
  .object({
    clientCaseId: z.string().min(1).max(128),
    title: safeText(MAX_TITLE_CHARS, "title").refine(
      (s) => s.trim().length > 0,
      "title cannot be empty"
    ),
    redactedText: safeText(MAX_REDACTED_TEXT_CHARS, "redactedText").refine(
      (s) => s.trim().length > 0,
      "redactedText cannot be empty"
    ),
    redactionConfirmed: z.literal(true, {
      error: "redactionConfirmed must be true — only user-reviewed redacted text may sync",
    }),
    dossier: caseDossierSchema,
    deskDrawer: deskDrawerSchema.default({}),
  })
  .strict();

export const updateCasePayloadSchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    title: safeText(MAX_TITLE_CHARS, "title").optional(),
    redactedText: safeText(MAX_REDACTED_TEXT_CHARS, "redactedText").optional(),
    redactionConfirmed: z.literal(true),
    dossier: caseDossierSchema.optional(),
    deskDrawer: deskDrawerSchema.optional(),
  })
  .strict();

export const bulkImportPayloadSchema = z
  .object({
    cases: z.array(z.unknown()).min(1).max(MAX_IMPORT_BATCH),
  })
  .strict();

export const optInPayloadSchema = z
  .object({
    consentVersion: z.string().min(1).max(40),
    acceptedRedactedOnlyRule: z.literal(true),
  })
  .strict();

export const optOutPayloadSchema = z
  .object({
    deleteSyncedData: z.boolean().optional().default(false),
  })
  .strict();

export function computeContentHash(redactedText: string): string {
  const normalized = redactedText.trim().replace(/\s+/g, " ");
  return crypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

export type UpsertCaseInput = z.infer<typeof upsertCasePayloadSchema>;
export type UpdateCaseInput = z.infer<typeof updateCasePayloadSchema>;
