-- ==============================================================================
-- Doksim P0.3.1 Rollback SQL (ONLY use while SYNC_ENABLED=false!)
-- NEVER roll back to owner-bypass as a "working" production sync state.
-- ==============================================================================

DROP POLICY IF EXISTS "users_self_isolation" ON public.users;
DROP POLICY IF EXISTS "cases_owner_isolation" ON public.cases;
DROP POLICY IF EXISTS "audit_logs_insert_only" ON public.audit_logs;

REVOKE ALL ON TABLE public.users, public.cases, public.audit_logs FROM doksim_app;
REVOKE USAGE ON SCHEMA public FROM doksim_app;
