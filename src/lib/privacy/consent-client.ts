import {
  ALL_CONSENT_TYPES,
  CONSENT_DESCRIPTORS,
  CURRENT_CONSENT_VERSIONS,
  type ConsentType,
  type MissingConsentItem,
  type StoredConsentState,
} from "@/lib/privacy/consent";

/**
 * Headless client-side consent state machine.
 * Designed so Patrick can wire a minimal modal/banner without touching Sam UI/avatar.
 * Guarantees:
 * - No pre-ticked checkboxes (explicit user selection required per type).
 * - No bundled consent (each type is granted or withdrawn independently).
 * - Handles 403 `CONSENT_REQUIRED` responses automatically (including version bumps).
 */
export interface ConsentClientState {
  loaded: boolean;
  consents: Partial<Record<ConsentType, StoredConsentState>>;
  pendingPrompt: MissingConsentItem[];
  /** Unchecked by default — user must explicitly tick each consent type. */
  draftSelections: Record<ConsentType, boolean>;
  lastWithdrawalNotice: {
    type: ConsentType;
    offerHardDelete: boolean;
    requiresAccountDeletion: boolean;
  } | null;
}

export function createInitialConsentClientState(): ConsentClientState {
  return {
    loaded: false,
    consents: {},
    pendingPrompt: [],
    draftSelections: {
      account_terms: false,
      ai_processing: false,
      cloud_sync: false,
      voice_live: false,
    },
    lastWithdrawalNotice: null,
  };
}

export function applyLoadedConsents(
  state: ConsentClientState,
  records: readonly StoredConsentState[]
): ConsentClientState {
  const map: Partial<Record<ConsentType, StoredConsentState>> = {};
  for (const r of records) {
    map[r.consentType] = r;
  }
  return {
    ...state,
    loaded: true,
    consents: map,
  };
}

/**
 * Call when any API route returns HTTP 403 with `{ error: "CONSENT_REQUIRED", required: [...] }`.
 * Resets draftSelections to `false` (never pre-ticked) and opens the prompt queue.
 */
export function handleConsentRequiredResponse(
  state: ConsentClientState,
  required: readonly MissingConsentItem[]
): ConsentClientState {
  const resetSelections: Record<ConsentType, boolean> = {
    account_terms: false,
    ai_processing: false,
    cloud_sync: false,
    voice_live: false,
  };
  return {
    ...state,
    pendingPrompt: [...required],
    draftSelections: resetSelections,
  };
}

export function toggleConsentDraftCheckbox(
  state: ConsentClientState,
  type: ConsentType,
  checked: boolean
): ConsentClientState {
  return {
    ...state,
    draftSelections: {
      ...state.draftSelections,
      [type]: checked,
    },
  };
}

export function canSubmitPendingConsents(state: ConsentClientState): boolean {
  if (state.pendingPrompt.length === 0) return false;
  return state.pendingPrompt.every((item) => state.draftSelections[item.type] === true);
}

export function getConsentDescriptorsForUi() {
  return ALL_CONSENT_TYPES.map((t) => ({
    ...CONSENT_DESCRIPTORS[t],
    currentVersion: CURRENT_CONSENT_VERSIONS[t],
  }));
}

export async function fetchUserConsents(): Promise<StoredConsentState[]> {
  const res = await fetch("/api/privacy/consents", {
    method: "GET",
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Failed to fetch consents (${res.status})`);
  const data = (await res.json()) as { consents: StoredConsentState[] };
  return data.consents;
}

export async function submitConsentGrant(
  consentType: ConsentType,
  source: string
): Promise<StoredConsentState> {
  const res = await fetch("/api/privacy/consents", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      consentType,
      version: CURRENT_CONSENT_VERSIONS[consentType],
      source,
    }),
  });
  if (!res.ok) throw new Error(`Failed to grant consent (${res.status})`);
  const data = (await res.json()) as { consent: StoredConsentState };
  return data.consent;
}

export async function submitConsentWithdrawal(
  consentType: ConsentType,
  source = "privacy_settings"
): Promise<{
  consent: StoredConsentState;
  offerHardDelete: boolean;
  requiresAccountDeletion: boolean;
}> {
  const res = await fetch("/api/privacy/consents/withdraw", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ consentType, source }),
  });
  if (!res.ok) throw new Error(`Failed to withdraw consent (${res.status})`);
  return res.json();
}
