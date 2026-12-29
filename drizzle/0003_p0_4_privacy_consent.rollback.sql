-- =============================================================================
-- Doksim P0.4 Rollback Migration
-- WARNING: Dropping consent_records removes stored consent proofs.
-- Before running in staging/production, export a compliance snapshot if real
-- users have consented, or prefer disabling CONSENT_GATE_ENABLED=false first.
-- =============================================================================

DROP POLICY IF EXISTS privacy_requests_owner_isolation ON privacy_requests;
DROP POLICY IF EXISTS consent_records_owner_isolation ON consent_records;

DROP TABLE IF EXISTS privacy_requests;
DROP TABLE IF EXISTS consent_records;
