-- =============================================================================
-- Doksim P0.7 Rollback Migration
-- Prefer setting BETA_GATE_ENABLED=false first (instant, zero data loss).
-- Only run this SQL if you intentionally want to drop beta tables on staging.
-- =============================================================================

DROP FUNCTION IF EXISTS redeem_beta_invite(text, text, integer);
DROP TABLE IF EXISTS beta_waitlist;
DROP TABLE IF EXISTS beta_feedback;
DROP TABLE IF EXISTS beta_members;
DROP TABLE IF EXISTS beta_invites;
