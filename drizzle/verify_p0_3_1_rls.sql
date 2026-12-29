-- Run against DATABASE_URL_UNPOOLED (owner) to verify P0.3.1 role, RLS & policies

-- 1. Confirm doksim_app exists, has LOGIN, and rolbypassrls = false
SELECT rolname, rolcanlogin, rolsuper, rolbypassrls
FROM pg_roles
WHERE rolname = 'doksim_app';

-- 2. Confirm tables are NOT owned by doksim_app and have BOTH relrowsecurity & relforcerowsecurity = true
SELECT
  c.relname AS table_name,
  pg_get_userbyid(c.relowner) AS table_owner,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('users', 'cases', 'audit_logs')
ORDER BY c.relname;

-- 3. Confirm fail-closed policies exist for doksim_app
SELECT tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('users', 'cases', 'audit_logs')
ORDER BY tablename, policyname;
