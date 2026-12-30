-- =============================================================================
-- Doksim P0.7 Migration: Closed Beta Invites, Members, Feedback & Waitlist
-- Run as Neon table owner (DATABASE_URL_ADMIN) on STAGING branch first.
-- Aligned with P0.3.1 non-owner `doksim_app` + FORCE ROW LEVEL SECURITY.
-- =============================================================================

-- 1. Hashed invite codes (NEVER store plaintext invite codes)
CREATE TABLE IF NOT EXISTS beta_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash text NOT NULL UNIQUE,
  label text NOT NULL DEFAULT 'beta-wave',
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 20),
  uses integer NOT NULL DEFAULT 0 CHECK (uses >= 0 AND uses <= max_uses),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by text NOT NULL DEFAULT 'admin',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Beta membership records
CREATE TABLE IF NOT EXISTS beta_members (
  user_id text PRIMARY KEY REFERENCES users(google_sub) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('invite', 'allowlist', 'admin')),
  invite_id uuid REFERENCES beta_invites(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  invited_at timestamptz NOT NULL DEFAULT now(),
  onboarded_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS beta_members_status_idx ON beta_members (status);

-- 3. In-app beta feedback (NO conversation content unless user explicitly opts in with redacted excerpt)
CREATE TABLE IF NOT EXISTS beta_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users(google_sub) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('bug', 'confusing', 'wrong_read', 'feature')),
  rating integer CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  message text NOT NULL CHECK (char_length(message) BETWEEN 5 AND 1000),
  redacted_excerpt text CHECK (redacted_excerpt IS NULL OR char_length(redacted_excerpt) <= 1000),
  triage_status text NOT NULL DEFAULT 'new' CHECK (triage_status IN ('new', 'triaged', 'added_to_eval', 'resolved')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS beta_feedback_status_created_idx ON beta_feedback (triage_status, created_at);

-- 4. Public waitlist (explicit unchecked consent required; email_hash enables dedup & self-delete)
CREATE TABLE IF NOT EXISTS beta_waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_hash text NOT NULL UNIQUE,
  email text NOT NULL,
  note text CHECK (note IS NULL OR char_length(note) <= 300),
  consent_version text NOT NULL DEFAULT '2026-12-v1',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Enable & FORCE Row-Level Security on all 4 tables
ALTER TABLE beta_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_invites FORCE ROW LEVEL SECURITY;

ALTER TABLE beta_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_members FORCE ROW LEVEL SECURITY;

ALTER TABLE beta_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_feedback FORCE ROW LEVEL SECURITY;

ALTER TABLE beta_waitlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_waitlist FORCE ROW LEVEL SECURITY;

-- Policies for beta_members & beta_feedback (user-scoped via P0.3.1 withUserContext)
DROP POLICY IF EXISTS beta_members_owner_isolation ON beta_members;
CREATE POLICY beta_members_owner_isolation ON beta_members
  USING (user_id = NULLIF(current_setting('app.user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS beta_feedback_owner_isolation ON beta_feedback;
CREATE POLICY beta_feedback_owner_isolation ON beta_feedback
  USING (user_id = NULLIF(current_setting('app.user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), ''));

-- Waitlist: insert & self-delete by email_hash; SELECT is owner/admin-only (never exposed to runtime users)
DROP POLICY IF EXISTS beta_waitlist_insert_any ON beta_waitlist;
CREATE POLICY beta_waitlist_insert_any ON beta_waitlist
  FOR INSERT WITH CHECK (true);

DROP POLICY IF EXISTS beta_waitlist_delete_by_hash ON beta_waitlist;
CREATE POLICY beta_waitlist_delete_by_hash ON beta_waitlist
  FOR DELETE USING (email_hash = NULLIF(current_setting('app.waitlist_email_hash', true), ''));

-- 6. Safe atomic pre-membership invite redemption function (SECURITY DEFINER)
-- Solves pre-membership RLS cleanly: `doksim_app` cannot SELECT beta_invites directly,
-- but can execute this atomic function which locks the invite row, enforces cohort cap,
-- increments `uses`, and inserts the `beta_members` row in one transaction.
CREATE OR REPLACE FUNCTION redeem_beta_invite(
  p_user_sub text,
  p_code_hash text,
  p_cohort_cap integer
)
RETURNS TABLE(ok boolean, reason text, invite_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite beta_invites%ROWTYPE;
  v_active_count integer;
  v_existing beta_members%ROWTYPE;
BEGIN
  IF p_user_sub IS NULL OR btrim(p_user_sub) = '' THEN
    RETURN QUERY SELECT false, 'invalid_user', NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO v_existing FROM beta_members WHERE user_id = p_user_sub;
  IF FOUND THEN
    IF v_existing.status = 'active' THEN
      RETURN QUERY SELECT true, 'already_member', v_existing.invite_id;
    ELSE
      RETURN QUERY SELECT false, 'member_revoked', NULL::uuid;
    END IF;
    RETURN;
  END IF;

  SELECT count(*)::int INTO v_active_count FROM beta_members WHERE status = 'active';
  IF v_active_count >= p_cohort_cap THEN
    RETURN QUERY SELECT false, 'cohort_full', NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO v_invite FROM beta_invites WHERE code_hash = p_code_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'invalid_code', NULL::uuid;
    RETURN;
  END IF;

  IF v_invite.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'invalid_code', NULL::uuid;
    RETURN;
  END IF;

  IF v_invite.expires_at IS NOT NULL AND v_invite.expires_at < now() THEN
    RETURN QUERY SELECT false, 'invalid_code', NULL::uuid;
    RETURN;
  END IF;

  IF v_invite.uses >= v_invite.max_uses THEN
    RETURN QUERY SELECT false, 'invalid_code', NULL::uuid;
    RETURN;
  END IF;

  UPDATE beta_invites SET uses = uses + 1 WHERE id = v_invite.id;

  INSERT INTO beta_members (user_id, source, invite_id, status)
  VALUES (p_user_sub, 'invite', v_invite.id, 'active');

  RETURN QUERY SELECT true, 'redeemed', v_invite.id;
END;
$$;

-- 7. Minimal grants to non-owner runtime role `doksim_app` (NOBYPASSRLS)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doksim_app') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE beta_members TO doksim_app;
    GRANT SELECT, INSERT ON TABLE beta_feedback TO doksim_app;
    GRANT INSERT, DELETE ON TABLE beta_waitlist TO doksim_app;
    GRANT EXECUTE ON FUNCTION redeem_beta_invite(text, text, integer) TO doksim_app;
  END IF;
END
$$;
