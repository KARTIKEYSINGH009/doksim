import type { ServerEnv } from "@/lib/env";

export const TEST_SIGNING_SECRET =
  "test_only_signing_secret_at_least_32_characters_long_001";
export const TEST_PREVIOUS_SECRET =
  "test_only_previous_secret_at_least_32_characters_long_000";

export function makeTestEnv(overrides: Partial<ServerEnv> = {}): ServerEnv {
  return {
    APP_ENV: "staging",
    APP_ORIGIN: "https://doksim-git-staging-demo.vercel.app",
    ALLOWED_ORIGINS: ["https://doksim-git-staging-demo.vercel.app"],
    CSP_MODE: "report-only",
    GOOGLE_CLIENT_ID: "staging-google-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "staging-google-client-secret-placeholder",
    SESSION_SIGNING_SECRET: TEST_SIGNING_SECRET,
    SESSION_SIGNING_SECRET_PREVIOUS: undefined,
    SESSION_MIN_VERSION: 1,
    PROD_ORIGIN_GUARD: "https://doksim.vercel.app",
    GROQ_API_KEY: "staging-groq-placeholder",
    GEMINI_API_KEY: "staging-gemini-placeholder",
    UPSTASH_REDIS_REST_URL: "https://fake-staging.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "fake-staging-token",
    REDIS_KEY_HASH_SECRET: undefined,
    AI_KILL_SWITCH: false,
    AI_KILL_SWITCH_VOICE: false,
    SYNC_ENABLED: false,
    CONSENT_GATE_ENABLED: false,
    REDACTION_GATE_ENABLED: false,
    RETENTION_TOMBSTONE_DAYS: 30,
    RETENTION_AUDIT_LOG_DAYS: 180,
    DATABASE_URL: undefined,
    DATABASE_URL_UNPOOLED: undefined,
    VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "staging",
    BETA_GATE_ENABLED: false,
    NEXT_PUBLIC_BETA_GATE_ENABLED: false,
    BETA_MAX_MEMBERS: 20,
    BETA_INVITE_PEPPER: undefined,
    BETA_INVITE_PEPPER_PREVIOUS: undefined,
    BETA_ALLOWLIST_EMAILS: undefined,
    VERCEL_GIT_COMMIT_SHA: "abc1234def5678",
    ...overrides,
  };
}

export function makeRawEnv(
  overrides: Record<string, string | undefined> = {}
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    APP_ENV: "staging",
    APP_ORIGIN: "https://doksim-git-staging-demo.vercel.app",
    ALLOWED_ORIGINS: "https://doksim-git-staging-demo.vercel.app",
    CSP_MODE: "report-only",
    GOOGLE_CLIENT_ID: "staging-google-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "staging-google-client-secret-placeholder",
    SESSION_SIGNING_SECRET: TEST_SIGNING_SECRET,
    SESSION_MIN_VERSION: "1",
    PROD_ORIGIN_GUARD: "https://doksim.vercel.app",
    GROQ_API_KEY: "staging-groq-placeholder",
    GEMINI_API_KEY: "staging-gemini-placeholder",
    UPSTASH_REDIS_REST_URL: "https://fake-staging.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "fake-staging-token",
    AI_KILL_SWITCH: "false",
    AI_KILL_SWITCH_VOICE: "false",
    VERCEL_ENV: "preview",
    VERCEL_GIT_COMMIT_REF: "staging",
    ...overrides,
  };
}
