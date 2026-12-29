-- Doksim P0.3 Row-Level Security (Defense-in-Depth)
-- Enables and FORCES RLS on user tables keyed to transaction-local `app.user_id`.
--
-- IMPORTANT (Honest Neon Note):
-- Neon's default `neondb_owner` role is a table owner / superuser-like role that can bypass RLS
-- unless FORCE ROW LEVEL SECURITY is enabled AND runtime queries connect as a non-bypass role.
-- Recommended: create a dedicated `doksim_app` role in Neon Console for runtime `DATABASE_URL`
-- (keeping `neondb_owner` only for `DATABASE_URL_UNPOOLED` migrations):
--
--   CREATE ROLE doksim_app LOGIN PASSWORD '<strong-password>' NOBYPASSRLS;
--   GRANT USAGE ON SCHEMA public TO doksim_app;
--   GRANT SELECT, INSERT, UPDATE, DELETE ON users, cases, audit_logs TO doksim_app;

ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "users_self_isolation" ON "users";
CREATE POLICY "users_self_isolation" ON "users"
  USING ("google_sub" = current_setting('app.user_id', true))
  WITH CHECK ("google_sub" = current_setting('app.user_id', true));

ALTER TABLE "cases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cases_owner_isolation" ON "cases";
CREATE POLICY "cases_owner_isolation" ON "cases"
  USING ("user_id" = current_setting('app.user_id', true))
  WITH CHECK ("user_id" = current_setting('app.user_id', true));

-- audit_logs is append-only (no PII; hashed user_hash)
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "audit_logs_insert_only" ON "audit_logs";
CREATE POLICY "audit_logs_insert_only" ON "audit_logs"
  FOR INSERT
  WITH CHECK (true);
