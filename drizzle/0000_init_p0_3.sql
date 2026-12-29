-- Doksim P0.3 Initial Schema Migration
-- Run manually via `npx drizzle-kit migrate` or `psql "$DATABASE_URL_UNPOOLED" -f drizzle/0000_init_p0_3.sql`

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS "users" (
  "google_sub" text PRIMARY KEY NOT NULL,
  "email" text NOT NULL,
  "name" text NOT NULL,
  "picture" text,
  "session_version" integer DEFAULT 1 NOT NULL,
  "sync_opt_in" boolean DEFAULT false NOT NULL,
  "sync_consent_version" text,
  "sync_consented_at" timestamp with time zone,
  "sync_opted_out_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "cases" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" text NOT NULL REFERENCES "users"("google_sub") ON DELETE CASCADE,
  "client_case_id" text NOT NULL,
  "content_hash" text NOT NULL,
  "title" text NOT NULL,
  "redacted_text" text NOT NULL,
  "dossier" jsonb NOT NULL,
  "desk_drawer" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "deleted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "cases_title_len_chk" CHECK (char_length("title") <= 200),
  CONSTRAINT "cases_redacted_text_len_chk" CHECK (char_length("redacted_text") <= 50000),
  CONSTRAINT "cases_dossier_bytes_chk" CHECK (octet_length("dossier"::text) <= 32768),
  CONSTRAINT "cases_drawer_bytes_chk" CHECK (octet_length("desk_drawer"::text) <= 10240)
);

CREATE UNIQUE INDEX IF NOT EXISTS "cases_user_client_case_uidx"
  ON "cases" ("user_id", "client_case_id");

CREATE INDEX IF NOT EXISTS "cases_user_updated_idx"
  ON "cases" ("user_id", "updated_at");

CREATE INDEX IF NOT EXISTS "cases_user_content_hash_idx"
  ON "cases" ("user_id", "content_hash");

CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_hash" text NOT NULL,
  "action" text NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "audit_logs_user_created_idx"
  ON "audit_logs" ("user_hash", "created_at");
