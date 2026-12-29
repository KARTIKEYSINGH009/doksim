import type { ConsentStatus, ConsentType } from "@/lib/db/privacy-schema";

export type { ConsentStatus, ConsentType };

/**
 * Authoritative version constants for each granular consent type.
 * Bumping any version automatically triggers re-consent (403 CONSENT_REQUIRED)
 * on routes requiring that consent type.
 */
export const CURRENT_CONSENT_VERSIONS: Record<ConsentType, string> = {
  account_terms: "2026-12-v1",
  ai_processing: "2026-12-v1",
  cloud_sync: "2026-12-v1",
  voice_live: "2026-12-v1",
};

export const ALL_CONSENT_TYPES: readonly ConsentType[] = [
  "account_terms",
  "ai_processing",
  "cloud_sync",
  "voice_live",
] as const;

export interface ConsentDescriptor {
  type: ConsentType;
  version: string;
  title: string;
  summary: string;
  crossBorderDisclosure?: string;
  defaultChecked: false; // Enforced at type level: NEVER pre-ticked
  requiredFor: string[];
  withdrawalEffect: string;
}

export const CONSENT_DESCRIPTORS: Record<ConsentType, ConsentDescriptor> = {
  account_terms: {
    type: "account_terms",
    version: CURRENT_CONSENT_VERSIONS.account_terms,
    title: "Account, Terms of Use & Privacy Policy (18+)",
    summary:
      "Confirm you are at least 18 years old and accept Doksim's Terms of Use and Privacy Policy. Doksim is an analysis companion using honesty labels, not a lie detector.",
    defaultChecked: false,
    requiredFor: ["Sign-in and account access"],
    withdrawalEffect:
      "Withdrawing account consent starts the full account deletion and sign-out flow.",
  },
  ai_processing: {
    type: "ai_processing",
    version: CURRENT_CONSENT_VERSIONS.ai_processing,
    title: "AI Processing of Redacted Conversation Text",
    summary:
      "Allow Doksim to send your confirmed, redacted conversation text to AI inference providers (Groq primary, Google Gemini fallback) to generate Sam's replies and quote-backed dossiers.",
    crossBorderDisclosure:
      "Redacted text may be processed on servers outside India (including the United States and EU) by Groq and Google under their API terms.",
    defaultChecked: false,
    requiredFor: ["Chat with Sam", "Conversation reading & dossier generation"],
    withdrawalEffect:
      "Chat, conversation reading, and voice are paused immediately until you grant consent again. Local cases remain on your device.",
  },
  cloud_sync: {
    type: "cloud_sync",
    version: CURRENT_CONSENT_VERSIONS.cloud_sync,
    title: "Opt-In Cloud Sync of Redacted Cases",
    summary:
      "Optionally store your confirmed, redacted cases in Doksim's cloud database (Neon Postgres) so you can access them across devices. Raw screenshots, PDFs, and DOCX files are never uploaded.",
    crossBorderDisclosure:
      "Synced redacted text may be hosted on Neon cloud infrastructure outside India.",
    defaultChecked: false,
    requiredFor: ["Cross-device case sync", "Importing local cases to cloud"],
    withdrawalEffect:
      "Cloud sync turns off immediately and we offer one-click permanent deletion of all synced cloud copies.",
  },
  voice_live: {
    type: "voice_live",
    version: CURRENT_CONSENT_VERSIONS.voice_live,
    title: "Live Voice Conversation (Google Gemini Live)",
    summary:
      "Allow real-time audio streaming to Google Gemini Live for spoken conversations with Sam. Please avoid speaking sensitive IDs, card numbers, or private details of others. Voice transcripts are NOT stored unless you explicitly save a redacted copy.",
    crossBorderDisclosure:
      "Live audio is streamed directly to Google Gemini Live infrastructure outside India.",
    defaultChecked: false,
    requiredFor: ["Gemini Live voice sessions"],
    withdrawalEffect:
      "Live voice sessions are blocked immediately until you grant voice consent again.",
  },
};

export interface StoredConsentState {
  consentType: ConsentType;
  version: string;
  status: ConsentStatus;
  source: string;
  grantedAt: string | null;
  withdrawnAt: string | null;
  updatedAt: string;
}

export interface MissingConsentItem {
  type: ConsentType;
  requiredVersion: string;
  currentVersion: string | null;
  status: "missing" | "withdrawn" | "outdated";
  title: string;
  summary: string;
  crossBorderDisclosure?: string;
}

export interface ConsentCheckResult {
  allowed: boolean;
  missing: MissingConsentItem[];
}

export function isValidConsentType(value: unknown): value is ConsentType {
  return (
    typeof value === "string" &&
    (ALL_CONSENT_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Pure evaluator: verifies every required consent type is `granted` AND matches
 * the current version constant in code. Version bump -> `outdated` -> re-consent.
 */
export function evaluateRequiredConsents(
  records: readonly StoredConsentState[],
  requiredTypes: readonly ConsentType[],
  versions: Record<ConsentType, string> = CURRENT_CONSENT_VERSIONS
): ConsentCheckResult {
  const byType = new Map<ConsentType, StoredConsentState>();
  for (const r of records) {
    byType.set(r.consentType, r);
  }

  const missing: MissingConsentItem[] = [];

  for (const type of requiredTypes) {
    const requiredVersion = versions[type];
    const descriptor = CONSENT_DESCRIPTORS[type];
    const existing = byType.get(type);

    if (!existing) {
      missing.push({
        type,
        requiredVersion,
        currentVersion: null,
        status: "missing",
        title: descriptor.title,
        summary: descriptor.summary,
        crossBorderDisclosure: descriptor.crossBorderDisclosure,
      });
      continue;
    }

    if (existing.status !== "granted") {
      missing.push({
        type,
        requiredVersion,
        currentVersion: existing.version,
        status: "withdrawn",
        title: descriptor.title,
        summary: descriptor.summary,
        crossBorderDisclosure: descriptor.crossBorderDisclosure,
      });
      continue;
    }

    if (existing.version !== requiredVersion) {
      missing.push({
        type,
        requiredVersion,
        currentVersion: existing.version,
        status: "outdated",
        title: descriptor.title,
        summary: descriptor.summary,
        crossBorderDisclosure: descriptor.crossBorderDisclosure,
      });
    }
  }

  return {
    allowed: missing.length === 0,
    missing,
  };
}

/**
 * Feature-to-required-consents mapping.
 * Notice consents are strictly granular: voice requires account + ai_processing + voice_live;
 * chat/read require account + ai_processing; sync requires account + cloud_sync.
 */
export const FEATURE_REQUIRED_CONSENTS = {
  chat: ["account_terms", "ai_processing"] as readonly ConsentType[],
  read: ["account_terms", "ai_processing"] as readonly ConsentType[],
  voice: ["account_terms", "ai_processing", "voice_live"] as readonly ConsentType[],
  sync: ["account_terms", "cloud_sync"] as readonly ConsentType[],
} as const;
