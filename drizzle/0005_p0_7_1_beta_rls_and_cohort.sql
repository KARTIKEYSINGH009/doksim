-- =============================================================================
-- Doksim P0.7.1 Migration: Hardened Beta RLS, Advisory-Locked Cohort Cap,
-- DB Allowlist & Admin Audit Log
--
-- Idempotent: safe to run on top of 0004_p0_7_beta_gate.sql OR on a fresh DB.
-- Run as Neon table owner (DATABASE_URL_ADMIN) on STAGING branch first.
-- =============================================================================

BEGIN;

-- 1. Ensure core beta tables exist (idempotent with 0004)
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

CREATE INDEX IF NOT EXISTS beta_feedback_user_idx ON beta_feedback (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS beta_feedback_triage_idx ON beta_feedback (triage_status, created_at DESC);

CREATE TABLE IF NOT EXISTS beta_waitlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_hash text NOT NULL UNIQUE,
  email_masked text NOT NULL,
  note text CHECK (note IS NULL OR char_length(note) <= 300),
  consent_granted boolean NOT NULL DEFAULT false CHECK (consent_granted = true),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 1b. Migrate 0004 waitlist shape (email + consent_version) to masked-only.
-- Existing rows consented under 0004, so consent_granted=true; plaintext email
-- is masked then dropped so only hash + masked form remain.
ALTER TABLE beta_waitlist ADD COLUMN IF NOT EXISTS email_masked text;
ALTER TABLE beta_waitlist ADD COLUMN IF NOT EXISTS consent_granted boolean;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'beta_waitlist' AND column_name = 'email'
  ) THEN
    UPDATE beta_waitlist
    SET email_masked = COALESCE(
          email_masked,
          left(split_part(email, '@', 1), 2) || '***@' || split_part(email, '@', 2)
        ),
        consent_granted = COALESCE(consent_granted, true)
    WHERE email_masked IS NULL OR consent_granted IS NULL;
    ALTER TABLE beta_waitlist DROP COLUMN email;
  END IF;
END $$;
UPDATE beta_waitlist SET email_masked = '***' WHERE email_masked IS NULL;
UPDATE beta_waitlist SET consent_granted = true WHERE consent_granted IS NULL;
ALTER TABLE beta_waitlist ALTER COLUMN email_masked SET NOT NULL;
ALTER TABLE beta_waitlist ALTER COLUMN consent_granted SET DEFAULT false;
ALTER TABLE beta_waitlist ALTER COLUMN consent_granted SET NOT NULL;
ALTER TABLE beta_waitlist DROP COLUMN IF EXISTS consent_version;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'beta_waitlist_consent_granted_check'
  ) THEN
    ALTER TABLE beta_waitlist
      ADD CONSTRAINT beta_waitlist_consent_granted_check CHECK (consent_granted = true);
  END IF;
END $$;

-- 2. New in P0.7.1: DB-backed personal email allowlist (hashed with BETA_INVITE_PEPPER)
CREATE TABLE IF NOT EXISTS beta_allowlist (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_hash text NOT NULL UNIQUE,
  email_masked text NOT NULL,
  added_by text NOT NULL DEFAULT 'admin',
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. New in P0.7.1: Immutable beta & admin audit log (no plaintext secrets/emails)
CREATE TABLE IF NOT EXISTS beta_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor text NOT NULL,
  action text NOT NULL,
  target_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS beta_audit_log_created_idx ON beta_audit_log (created_at DESC);

-- =============================================================================
-- 4. ENABLE + FORCE ROW LEVEL SECURITY on ALL 6 beta tables
-- =============================================================================
ALTER TABLE beta_invites   ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_invites   FORCE  ROW LEVEL SECURITY;

ALTER TABLE beta_members   ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_members   FORCE  ROW LEVEL SECURITY;

ALTER TABLE beta_feedback  ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_feedback  FORCE  ROW LEVEL SECURITY;

ALTER TABLE beta_waitlist  ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_waitlist  FORCE  ROW LEVEL SECURITY;

ALTER TABLE beta_allowlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_allowlist FORCE  ROW LEVEL SECURITY;

ALTER TABLE beta_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE beta_audit_log FORCE  ROW LEVEL SECURITY;

-- Drop & recreate policies idempotently
DROP POLICY IF EXISTS beta_members_owner_isolation ON beta_members;
DROP POLICY IF EXISTS beta_feedback_owner_isolation ON beta_feedback;
DROP POLICY IF EXISTS beta_waitlist_insert_any ON beta_waitlist;
DROP POLICY IF EXISTS beta_waitlist_delete_by_hash ON beta_waitlist;
DROP POLICY IF EXISTS beta_members_self_select ON beta_members;
DROP POLICY IF EXISTS beta_members_self_update_onboarding ON beta_members;
CREATE POLICY beta_members_self_select ON beta_members
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id', true), ''));

CREATE POLICY beta_members_self_update_onboarding ON beta_members
  FOR UPDATE
  USING (user_id = NULLIF(current_setting('app.user_id', true), ''))
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS beta_feedback_self_select ON beta_feedback;
DROP POLICY IF EXISTS beta_feedback_self_insert ON beta_feedback;
CREATE POLICY beta_feedback_self_select ON beta_feedback
  FOR SELECT
  USING (user_id = NULLIF(current_setting('app.user_id', true), ''));

CREATE POLICY beta_feedback_self_insert ON beta_feedback
  FOR INSERT
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), ''));

-- beta_waitlist: no SELECT for doksim_app (prevents waitlist email scraping).
-- Insert & self-delete go through SECURITY DEFINER functions below.
DROP POLICY IF EXISTS beta_waitlist_no_direct_access ON beta_waitlist;

-- beta_invites, beta_allowlist, beta_audit_log: ZERO permissive policies for doksim_app.
-- With FORCE RLS enabled and no policies, doksim_app sees 0 rows on direct SELECT
-- and cannot enumerate invites, allowlist entries, or audit records.

-- =============================================================================
-- 5. Atomic SECURITY DEFINER functions (pre-membership & cohort-safe)
-- =============================================================================

-- 5a. Count active members & check cohort fullness without exposing member rows
CREATE OR REPLACE FUNCTION get_beta_cohort_status(p_cohort_cap integer DEFAULT 20)
RETURNS TABLE (active_count integer, cohort_full boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  SELECT COUNT(*)::integer INTO v_count
  FROM beta_members
  WHERE status = 'active';

  RETURN QUERY SELECT v_count, (v_count >= GREATEST(1, p_cohort_cap));
END;
$$;

-- 5b. Atomic invite redemption with advisory lock + FOR UPDATE row lock
-- Prevents: (1) same-code double-redeem race, (2) last-seat cohort cap race,
-- (3) invite code enumeration (generic INVALID_OR_UNAVAILABLE error).
DROP FUNCTION IF EXISTS redeem_beta_invite(text, text, integer);
CREATE OR REPLACE FUNCTION redeem_beta_invite(
  p_user_sub text,
  p_code_hash text,
  p_cohort_cap integer DEFAULT 20,
  p_email text DEFAULT '',
  p_name text DEFAULT ''
)
RETURNS TABLE (ok boolean, reason text, invite_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_status text;
  v_invite RECORD;
  v_active_count integer;
  v_cap integer := GREATEST(1, p_cohort_cap);
BEGIN
  -- Serialize cohort cap & invite consumption across concurrent transactions
  PERFORM pg_advisory_xact_lock(hashtext('doksim_beta_cohort_lock'));

  -- Ensure user row exists (FK safety for fresh OAuth sessions before sync)
  INSERT INTO users (google_sub, email, name)
  VALUES (p_user_sub, COALESCE(NULLIF(p_email, ''), p_user_sub), COALESCE(NULLIF(p_name, ''), p_user_sub))
  ON CONFLICT (google_sub) DO NOTHING;

  -- Check existing membership first
  SELECT status INTO v_existing_status
  FROM beta_members
  WHERE user_id = p_user_sub
  FOR UPDATE;

  IF v_existing_status = 'revoked' THEN
    RETURN QUERY SELECT false, 'ALREADY_REVOKED'::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_existing_status = 'active' THEN
    RETURN QUERY SELECT true, 'ALREADY_MEMBER'::text, NULL::uuid;
    RETURN;
  END IF;

  -- Lock the matching invite row by exact hash equality (no enumeration)
  SELECT id, max_uses, uses, expires_at, revoked_at
  INTO v_invite
  FROM beta_invites
  WHERE code_hash = p_code_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'INVALID_OR_UNAVAILABLE'::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_invite.revoked_at IS NOT NULL
     OR (v_invite.expires_at IS NOT NULL AND v_invite.expires_at <= now())
     OR v_invite.uses >= v_invite.max_uses THEN
    RETURN QUERY SELECT false, 'INVALID_OR_UNAVAILABLE'::text, NULL::uuid;
    RETURN;
  END IF;

  -- Enforce hard cohort cap under advisory lock
  SELECT COUNT(*)::integer INTO v_active_count
  FROM beta_members
  WHERE status = 'active';

  IF v_active_count >= v_cap THEN
    RETURN QUERY SELECT false, 'COHORT_FULL'::text, NULL::uuid;
    RETURN;
  END IF;

  -- Consume invite + create active member + audit in one atomic transaction
  UPDATE beta_invites
  SET uses = uses + 1
  WHERE id = v_invite.id;

  INSERT INTO beta_members (user_id, source, invite_id, status)
  VALUES (p_user_sub, 'invite', v_invite.id, 'active');

  INSERT INTO beta_audit_log (actor, action, target_id, metadata)
  VALUES (
    p_user_sub,
    'invite.redeemed',
    v_invite.id::text,
    jsonb_build_object('active_count', v_active_count + 1, 'cohort_cap', v_cap)
  );

  RETURN QUERY SELECT true, 'REDEEMED'::text, v_invite.id;
END;
$$;

-- 5c. Atomic allowlist check + enrollment (checks DB beta_allowlist OR env flag)
DROP FUNCTION IF EXISTS enroll_allowlist_member(text, text, boolean, integer);
CREATE OR REPLACE FUNCTION enroll_allowlist_member(
  p_user_sub text,
  p_email_hash text,
  p_env_allowlisted boolean,
  p_cohort_cap integer DEFAULT 20,
  p_email text DEFAULT '',
  p_name text DEFAULT ''
)
RETURNS TABLE (enrolled boolean, reason text, onboarded_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing RECORD;
  v_db_allowlisted boolean := false;
  v_active_count integer;
  v_cap integer := GREATEST(1, p_cohort_cap);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('doksim_beta_cohort_lock'));

  SELECT status, beta_members.onboarded_at INTO v_existing
  FROM beta_members
  WHERE user_id = p_user_sub
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status = 'active' THEN
      RETURN QUERY SELECT true, 'ALREADY_MEMBER'::text, v_existing.onboarded_at;
    ELSE
      RETURN QUERY SELECT false, 'ALREADY_REVOKED'::text, NULL::timestamptz;
    END IF;
    RETURN;
  END IF;

  IF NOT p_env_allowlisted AND p_email_hash IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM beta_allowlist
      WHERE email_hash = p_email_hash AND revoked_at IS NULL
    ) INTO v_db_allowlisted;
  END IF;

  IF NOT (p_env_allowlisted OR v_db_allowlisted) THEN
    RETURN QUERY SELECT false, 'NOT_ALLOWLISTED'::text, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT COUNT(*)::integer INTO v_active_count
  FROM beta_members
  WHERE status = 'active';

  IF v_active_count >= v_cap THEN
    RETURN QUERY SELECT false, 'COHORT_FULL'::text, NULL::timestamptz;
    RETURN;
  END IF;

  INSERT INTO users (google_sub, email, name)
  VALUES (p_user_sub, COALESCE(NULLIF(p_email, ''), p_user_sub), COALESCE(NULLIF(p_name, ''), p_user_sub))
  ON CONFLICT (google_sub) DO NOTHING;

  INSERT INTO beta_members (user_id, source, status)
  VALUES (p_user_sub, 'allowlist', 'active');

  INSERT INTO beta_audit_log (actor, action, target_id, metadata)
  VALUES (
    p_user_sub,
    'allowlist.enrolled',
    p_user_sub,
    jsonb_build_object('via', CASE WHEN p_env_allowlisted THEN 'env' ELSE 'db' END)
  );

  RETURN QUERY SELECT true, 'ENROLLED'::text, NULL::timestamptz;
END;
$$;

-- 5d. Waitlist upsert & self-delete (no direct table SELECT for doksim_app)
CREATE OR REPLACE FUNCTION upsert_beta_waitlist(
  p_email_hash text,
  p_email_masked text,
  p_note text
)
RETURNS TABLE (id uuid, created boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_created boolean := false;
BEGIN
  SELECT w.id INTO v_id FROM beta_waitlist w WHERE w.email_hash = p_email_hash;
  IF FOUND THEN
    RETURN QUERY SELECT v_id, false;
    RETURN;
  END IF;

  INSERT INTO beta_waitlist (email_hash, email_masked, note, consent_granted)
  VALUES (p_email_hash, p_email_masked, p_note, true)
  RETURNING beta_waitlist.id INTO v_id;

  v_created := true;
  RETURN QUERY SELECT v_id, v_created;
END;
$$;

CREATE OR REPLACE FUNCTION delete_beta_waitlist_by_hash(p_email_hash text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM beta_waitlist WHERE email_hash = p_email_hash;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- =============================================================================
-- 6. Least-Privilege Grants to non-owner role `doksim_app`
-- =============================================================================
REVOKE ALL ON FUNCTION get_beta_cohort_status(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION redeem_beta_invite(text, text, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION enroll_allowlist_member(text, text, boolean, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION upsert_beta_waitlist(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION delete_beta_waitlist_by_hash(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doksim_app') THEN
    -- Self-scoped table access only (enforced by FORCE RLS)
    GRANT SELECT, UPDATE (onboarded_at, updated_at) ON beta_members TO doksim_app;
    GRANT SELECT, INSERT ON beta_feedback TO doksim_app;

    -- Explicitly revoke any direct table access on sensitive beta tables
    REVOKE INSERT, DELETE ON beta_members FROM doksim_app;
    REVOKE UPDATE, DELETE ON beta_feedback FROM doksim_app;
    REVOKE ALL ON beta_invites   FROM doksim_app;
    REVOKE ALL ON beta_allowlist FROM doksim_app;
    REVOKE ALL ON beta_waitlist  FROM doksim_app;
    REVOKE ALL ON beta_audit_log FROM doksim_app;

    -- Grant execute ONLY on the controlled SECURITY DEFINER functions
    GRANT EXECUTE ON FUNCTION get_beta_cohort_status(integer) TO doksim_app;
    GRANT EXECUTE ON FUNCTION redeem_beta_invite(text, text, integer, text, text) TO doksim_app;
    GRANT EXECUTE ON FUNCTION enroll_allowlist_member(text, text, boolean, integer, text, text) TO doksim_app;
    GRANT EXECUTE ON FUNCTION upsert_beta_waitlist(text, text, text) TO doksim_app;
    GRANT EXECUTE ON FUNCTION delete_beta_waitlist_by_hash(text) TO doksim_app;
  END IF;
END $$;

COMMIT;
