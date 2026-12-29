-- ==============================================================================
-- Doksim P0.3.1 Migration: Non-Owner `doksim_app` Role + Strict Fail-Closed RLS
-- Run as table owner (`neondb_owner`) against DATABASE_URL_UNPOOLED.
-- Safe to re-run (idempotent).
--
-- IMPORTANT: Set the `doksim_app` password in Neon Console (or via psql BEFORE
-- connecting with DATABASE_URL) — NEVER hardcode passwords in SQL or git:
--   ALTER ROLE doksim_app WITH LOGIN PASSWORD '<generate-strong-password-in-neon>';
-- ==============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doksim_app') THEN
    CREATE ROLE doksim_app
      NOLOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  ELSE
    ALTER ROLE doksim_app
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  END IF;
END
$$;

-- Minimal privileges only: schema USAGE + DML on app tables (NO DDL, NO TRUNCATE)
REVOKE ALL ON SCHEMA public FROM doksim_app;
GRANT USAGE ON SCHEMA public TO doksim_app;

REVOKE ALL ON TABLE public.users, public.cases, public.audit_logs FROM doksim_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.users, public.cases TO doksim_app;
-- audit_logs is append-only for the app role (INSERT only; no read/update/delete tampering)
GRANT INSERT ON TABLE public.audit_logs TO doksim_app;

-- Default privileges for future tables created by the owner role
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO doksim_app;

-- Enable AND FORCE Row-Level Security on all user tables
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users FORCE ROW LEVEL SECURITY;

ALTER TABLE public.cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cases FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

-- Strict fail-closed policies:
-- NULLIF(current_setting('app.user_id', true), '') returns NULL when unset or empty,
-- and `col = NULL` is ALWAYS FALSE -> 0 rows visible / all writes denied.

DROP POLICY IF EXISTS "users_self_isolation" ON public.users;
CREATE POLICY "users_self_isolation" ON public.users
  FOR ALL
  TO doksim_app
  USING ("google_sub" = NULLIF(current_setting('app.user_id', true), ''))
  WITH CHECK ("google_sub" = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS "cases_owner_isolation" ON public.cases;
CREATE POLICY "cases_owner_isolation" ON public.cases
  FOR ALL
  TO doksim_app
  USING ("user_id" = NULLIF(current_setting('app.user_id', true), ''))
  WITH CHECK ("user_id" = NULLIF(current_setting('app.user_id', true), ''));

DROP POLICY IF EXISTS "audit_logs_insert_only" ON public.audit_logs;
CREATE POLICY "audit_logs_insert_only" ON public.audit_logs
  FOR INSERT
  TO doksim_app
  WITH CHECK (NULLIF(current_setting('app.user_id', true), '') IS NOT NULL);
