-- =============================================================================
-- Doksim P0.4 Migration: Granular Consent Records + Privacy/Grievance Requests
-- Run as Neon table owner (DATABASE_URL_ADMIN) on STAGING branch first.
-- Fully idempotent and aligned with P0.3.1 non-owner `doksim_app` + FORCE RLS.
-- =============================================================================

-- 1. Granular, versioned, withdrawable consent_records table
CREATE TABLE IF NOT EXISTS consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(google_sub) ON DELETE CASCADE,
  consent_type text NOT NULL,
  version text NOT NULL,
  status text NOT NULL,
  source text NOT NULL,
  granted_at timestamptz,
  withdrawn_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT consent_records_type_chk CHECK (
    consent_type IN ('account_terms', 'ai_processing', 'cloud_sync', 'voice_live')
  ),
  CONSTRAINT consent_records_status_chk CHECK (
    status IN ('granted', 'withdrawn')
  ),
  CONSTRAINT consent_records_version_len_chk CHECK (
    char_length(version) BETWEEN 1 AND 32
  ),
  CONSTRAINT consent_records_source_len_chk CHECK (
    char_length(source) BETWEEN 1 AND 64
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS consent_records_user_type_uidx
  ON consent_records (user_id, consent_type);

CREATE INDEX IF NOT EXISTS consent_records_user_updated_idx
  ON consent_records (user_id, updated_at);

-- 2. Grievance & DPDP/GDPR privacy request intake table (ZERO conversation content)
CREATE TABLE IF NOT EXISTS privacy_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_code text NOT NULL,
  user_id text NOT NULL REFERENCES users(google_sub) ON DELETE CASCADE,
  request_type text NOT NULL,
  summary text NOT NULL,
  status text NOT NULL DEFAULT 'received',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT privacy_requests_ref_uidx UNIQUE (reference_code),
  CONSTRAINT privacy_requests_type_chk CHECK (
    request_type IN ('grievance', 'access', 'correction', 'erasure', 'withdrawal_help', 'other')
  ),
  CONSTRAINT privacy_requests_status_chk CHECK (
    status IN ('received', 'in_review', 'resolved')
  ),
  CONSTRAINT privacy_requests_summary_len_chk CHECK (
    char_length(summary) BETWEEN 5 AND 1000
  )
);

CREATE INDEX IF NOT EXISTS privacy_requests_user_created_idx
  ON privacy_requests (user_id, created_at);

-- 3. Enable & FORCE Row-Level Security (consistent with P0.3.1)
ALTER TABLE consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE consent_records FORCE ROW LEVEL SECURITY;

ALTER TABLE privacy_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE privacy_requests FORCE ROW LEVEL SECURITY;

-- Fail-closed policies using transaction-local app.user_id set via withUserContext()
DROP POLICY IF EXISTS consent_records_owner_isolation ON consent_records;
CREATE POLICY consent_records_owner_isolation ON consent_records
  USING (user_id = NULLIF(current_setting('app.user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS privacy_requests_owner_isolation ON privacy_requests;
CREATE POLICY privacy_requests_owner_isolation ON privacy_requests
  USING (user_id = NULLIF(current_setting('app.user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), ''));

-- 4. Minimal grants to non-owner runtime role `doksim_app` (NOBYPASSRLS)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doksim_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE consent_records TO doksim_app;
    GRANT SELECT, INSERT, DELETE ON TABLE privacy_requests TO doksim_app;
  END IF;
END
$$;
