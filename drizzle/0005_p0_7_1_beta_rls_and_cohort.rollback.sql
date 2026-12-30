-- =============================================================================
-- Doksim P0.7.1 Rollback SQL (Safe: retains beta_members & beta_invites data)
-- Run as DATABASE_URL_ADMIN only if reverting P0.7.1 schema additions.
-- =============================================================================
BEGIN;

DROP FUNCTION IF EXISTS delete_beta_waitlist_by_hash(text);
DROP FUNCTION IF EXISTS upsert_beta_waitlist(text, text, text);
DROP FUNCTION IF EXISTS enroll_allowlist_member(text, text, boolean, integer, text, text);
DROP FUNCTION IF EXISTS get_beta_cohort_status(integer);

-- Note: redeem_beta_invite(text,text,integer,text,text), beta_members, beta_invites, beta_feedback, beta_waitlist
-- are intentionally retained so no member or waitlist records are lost on rollback.
-- To drop the new P0.7.1 auxiliary tables on staging ONLY, uncomment below:
-- DROP TABLE IF EXISTS beta_audit_log;
-- DROP TABLE IF EXISTS beta_allowlist;

COMMIT;
