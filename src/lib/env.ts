import { z } from "zod";

const originSchema = z
  .string()
  .url("Must be a valid URL origin (e.g. https://doksim.vercel.app)")
  .refine((val) => {
    const parsed = new URL(val);
    return parsed.origin === val && !val.endsWith("/");
  }, "Origin must not include a path or trailing slash");

const boolStringSchema = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => v === "true" || v === "1")
  .default(false);

const serverEnvSchema = z.object({
  APP_ENV: z.enum(["development", "staging", "production"]),
  APP_ORIGIN: originSchema,
  ALLOWED_ORIGINS: z
    .string()
    .min(1, "ALLOWED_ORIGINS is required")
    .transform((raw) =>
      raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    )
    .refine(
      (origins) => origins.length > 0 && origins.every((o) => originSchema.safeParse(o).success),
      "ALLOWED_ORIGINS must be a comma-separated list of valid origins with no trailing slashes"
    ),
  CSP_MODE: z.enum(["report-only", "enforce"]).default("report-only"),
  GOOGLE_CLIENT_ID: z.string().min(10, "GOOGLE_CLIENT_ID is required"),
  GOOGLE_CLIENT_SECRET: z.string().min(10, "GOOGLE_CLIENT_SECRET is required"),
  SESSION_SIGNING_SECRET: z
    .string()
    .min(32, "SESSION_SIGNING_SECRET must be at least 32 characters (use openssl rand -base64 32)"),
  SESSION_SIGNING_SECRET_PREVIOUS: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .refine(
      (v) => v === undefined || v.length >= 32,
      "SESSION_SIGNING_SECRET_PREVIOUS must be empty or at least 32 characters"
    ),
  SESSION_MIN_VERSION: z.coerce
    .number()
    .int()
    .min(1, "SESSION_MIN_VERSION must be an integer >= 1")
    .default(1),
  PROD_ORIGIN_GUARD: originSchema.default("https://doksim.vercel.app"),
  GROQ_API_KEY: z.string().optional().default(""),
  GEMINI_API_KEY: z.string().optional().default(""),

  // P0.2: Upstash Redis (required in staging & production; optional in development)
  UPSTASH_REDIS_REST_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .refine(
      (v) => v === undefined || v.startsWith("https://"),
      "UPSTASH_REDIS_REST_URL must start with https://"
    ),
  UPSTASH_REDIS_REST_TOKEN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  REDIS_KEY_HASH_SECRET: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),

  // P0.2: Env-driven emergency kill switches
  AI_KILL_SWITCH: boolStringSchema,
  AI_KILL_SWITCH_VOICE: boolStringSchema,

  // P0.3: Neon Postgres opt-in cloud sync
  SYNC_ENABLED: boolStringSchema,
  DATABASE_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .refine(
      (v) => v === undefined || v.startsWith("postgres://") || v.startsWith("postgresql://"),
      "DATABASE_URL must be a PostgreSQL connection string"
    ),
  DATABASE_URL_UNPOOLED: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .refine(
      (v) => v === undefined || v.startsWith("postgres://") || v.startsWith("postgresql://"),
      "DATABASE_URL_UNPOOLED must be a PostgreSQL connection string"
    ),

  // P0.4: privacy gates are explicit opt-in until consent/redaction client UI
  // and staging DB proof are live; enabling them without that UI would lock
  // existing users out of chat/read/voice.
  CONSENT_GATE_ENABLED: boolStringSchema,
  REDACTION_GATE_ENABLED: boolStringSchema,
  PRIVACY_CONTACT_EMAIL: z.string().email().optional(),
  GRIEVANCE_OFFICER_NAME: z.string().min(1).max(120).optional(),
  GRIEVANCE_OFFICER_EMAIL: z.string().email().optional(),
  DATA_FIDUCIARY_NAME: z.string().min(1).max(160).optional(),
  DATA_FIDUCIARY_ADDRESS: z.string().min(1).max(240).optional(),
  RETENTION_TOMBSTONE_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  RETENTION_AUDIT_LOG_DAYS: z.coerce.number().int().min(30).max(3650).default(180),

  // P0.6 observability/admin (all optional; features fail closed/disabled when absent)
  SENTRY_DSN: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)).optional(),
  NEXT_PUBLIC_SENTRY_DSN: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)).optional(),
  SENTRY_ENVIRONMENT: z.string().optional(),
  ADMIN_EMAILS: z.string().optional(),
  CRON_SECRET: z.string().optional().transform((v) => (v && v.trim() ? v.trim() : undefined)).optional(),
  ALERT_WEBHOOK_URL: z.string().url().optional().or(z.literal("").transform(() => undefined)),

  // P0.7 closed beta. Gate stays off until migration 0005 and staging proof.
  BETA_GATE_ENABLED: boolStringSchema,
  NEXT_PUBLIC_BETA_GATE_ENABLED: boolStringSchema,
  BETA_MAX_MEMBERS: z.coerce.number().int().min(1).max(100).default(20),
  BETA_INVITE_PEPPER: z.string().optional().transform((v)=>(v&&v.trim()?v.trim():undefined)),
  BETA_INVITE_PEPPER_PREVIOUS: z.string().optional().transform((v)=>(v&&v.trim()?v.trim():undefined)),
  BETA_ALLOWLIST_EMAILS: z.string().optional(),

  // Vercel system vars (optional outside Vercel)
  VERCEL_ENV: z.enum(["production", "preview", "development"]).optional(),
  VERCEL_GIT_COMMIT_REF: z.string().optional(),
  VERCEL_GIT_COMMIT_SHA: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

let cachedEnv: ServerEnv | null = null;

/**
 * Validates and returns typed server environment variables.
 * Fails fast on missing/weak secrets or staging/production isolation mismatches.
 */
export function getEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  if (cachedEnv && source === process.env) {
    return cachedEnv;
  }

  // Compatibility with the live prototype env names. New P0.1 names win;
  // legacy AUTH_SECRET / NEXTAUTH_URL keep production working until the
  // Vercel variables are renamed per environment.
  const normalized: NodeJS.ProcessEnv = { ...source };
  normalized.APP_ENV ??=
    source.VERCEL_ENV === "production"
      ? "production"
      : source.VERCEL_ENV === "preview"
        ? "staging"
        : "development";
  normalized.APP_ORIGIN ??=
    source[["NEXTAUTH","URL"].join("_")]?.replace(/\/$/, "") ??
    (source.VERCEL_ENV === "production"
      ? "https://doksim.vercel.app"
      : source.VERCEL_URL
        ? `https://${source.VERCEL_URL}`
        : "http://localhost:3000");
  normalized.ALLOWED_ORIGINS ??= normalized.APP_ORIGIN;
  normalized.SESSION_SIGNING_SECRET ??= source[["AUTH","SECRET"].join("_")];
  normalized.DATABASE_URL ??= source.POSTGRES_PRISMA_URL ?? source.POSTGRES_URL;
  normalized.DATABASE_URL_UNPOOLED ??= source.POSTGRES_URL_NON_POOLING;
  const parsed = serverEnvSchema.safeParse(normalized);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`[Doksim Env Validation Failed] ${issues}`);
  }

  const env = parsed.data;

  // Guard 1: APP_ORIGIN must be explicitly listed in ALLOWED_ORIGINS
  if (!env.ALLOWED_ORIGINS.includes(env.APP_ORIGIN)) {
    throw new Error(
      `[Doksim Env Validation Failed] APP_ORIGIN (${env.APP_ORIGIN}) must be included in ALLOWED_ORIGINS`
    );
  }

  // Guard 2: Vercel Production deployment must run with APP_ENV=production
  if (env.VERCEL_ENV === "production" && env.APP_ENV !== "production") {
    throw new Error(
      `[Doksim Env Validation Failed] VERCEL_ENV is "production" but APP_ENV is "${env.APP_ENV}"`
    );
  }

  // Guard 3: Vercel Preview/Staging deployment must NEVER run with APP_ENV=production or prod origin
  if (env.VERCEL_ENV === "preview") {
    if (env.APP_ENV === "production") {
      throw new Error(
        `[Doksim Env Validation Failed] VERCEL_ENV is "preview" but APP_ENV is "production"`
      );
    }
    if (env.APP_ORIGIN === env.PROD_ORIGIN_GUARD) {
      throw new Error(
        `[Doksim Env Validation Failed] Preview deployment must not use production origin (${env.PROD_ORIGIN_GUARD})`
      );
    }
  }

  // Guard 4: Production & Staging must use HTTPS origins
  if (env.APP_ENV !== "development" && !env.APP_ORIGIN.startsWith("https://")) {
    throw new Error(
      `[Doksim Env Validation Failed] APP_ORIGIN must use https:// when APP_ENV=${env.APP_ENV}`
    );
  }

  // Guard 5 (P0.2): Redis cost protection is required outside development,
  // so caps/kill switches can never silently vanish from missing env vars.
  if (env.APP_ENV !== "development") {
    if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) {
      throw new Error(
        `[Doksim Env Validation Failed] UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required when APP_ENV=${env.APP_ENV}`
      );
    }
  }

  if (env.APP_ENV !== "development" && env.SYNC_ENABLED && !env.DATABASE_URL) {
    throw new Error(
      `[Doksim Env Validation Failed] SYNC_ENABLED=true requires DATABASE_URL when APP_ENV=${env.APP_ENV}`
    );
  }

  if (env.APP_ENV !== "development" && env.BETA_GATE_ENABLED) {
    if (!env.DATABASE_URL) throw new Error("[Doksim Env Validation Failed] BETA_GATE_ENABLED=true requires DATABASE_URL");
    if (!env.BETA_INVITE_PEPPER || env.BETA_INVITE_PEPPER.length < 32) throw new Error("[Doksim Env Validation Failed] BETA_GATE_ENABLED=true requires BETA_INVITE_PEPPER of at least 32 characters");
    if (env.BETA_INVITE_PEPPER === env.SESSION_SIGNING_SECRET || env.BETA_INVITE_PEPPER === env.SESSION_SIGNING_SECRET_PREVIOUS) throw new Error("[Doksim Env Validation Failed] BETA_INVITE_PEPPER must be independent of session secrets");
    if (env.BETA_INVITE_PEPPER_PREVIOUS && env.BETA_INVITE_PEPPER_PREVIOUS.length < 32) throw new Error("[Doksim Env Validation Failed] BETA_INVITE_PEPPER_PREVIOUS must be at least 32 characters");
  }

  if (source === process.env) {
    cachedEnv = env;
  }

  return env;
}

/**
 * Returns true when running on an ephemeral Vercel PR preview branch (not `staging`).
 * Google OAuth does not allow wildcard redirect URIs, so OAuth is restricted to
 * localhost, the stable `staging` branch alias, and `production`.
 */
export function isSyncAvailable(env: ServerEnv = getEnv()): boolean {
  return Boolean(env.SYNC_ENABLED && env.DATABASE_URL);
}

export function isEphemeralPrPreview(env: ServerEnv = getEnv()): boolean {
  return (
    env.VERCEL_ENV === "preview" &&
    Boolean(env.VERCEL_GIT_COMMIT_REF) &&
    env.VERCEL_GIT_COMMIT_REF !== "staging"
  );
}

/**
 * Clears cached env for unit tests. Never call in production application code.
 */
export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}

/** Null instead of throw, for the sign-in setup screen contract. */
export function tryGetEnv(): ServerEnv | null {
  try {
    return getEnv();
  } catch {
    return null;
  }
}
