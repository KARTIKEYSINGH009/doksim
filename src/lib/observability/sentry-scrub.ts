import { scrubLogObject, scrubLogText } from "@/lib/privacy/log-scrub";

/**
 * Expected product/user-facing errors that should NOT burn Sentry's 5,000/mo free error cap.
 * They are still counted in Redis telemetry metrics (`rate_limited`, `consent_required`, `pii_rejected`).
 */
export const IGNORED_SENTRY_ERROR_PATTERNS: readonly RegExp[] = [
  /CONSENT_REQUIRED/i,
  /PII_DETECTED/i,
  /REDACTION_NOT_CONFIRMED/i,
  /REDACTION_VERSION_MISMATCH/i,
  /rate_limited/i,
  /Too Many Requests/i,
  /AbortError/i,
  /ResizeObserver loop/i,
  /NEXT_REDIRECT/i,
  /NEXT_NOT_FOUND/i,
];

export interface SentryLikeEvent {
  message?: string;
  level?: string;
  user?: {
    id?: string;
    email?: string;
    username?: string;
    ip_address?: string;
    [key: string]: unknown;
  };
  request?: {
    url?: string;
    method?: string;
    headers?: Record<string, string>;
    cookies?: Record<string, string> | string;
    query_string?: string | Record<string, string>;
    data?: unknown;
  };
  exception?: {
    values?: Array<{
      type?: string;
      value?: string;
      stacktrace?: {
        frames?: Array<{
          filename?: string;
          function?: string;
          vars?: Record<string, unknown>;
        }>;
      };
    }>;
  };
  extra?: Record<string, unknown>;
  contexts?: Record<string, unknown>;
  tags?: Record<string, string>;
  breadcrumbs?: Array<SentryLikeBreadcrumb>;
}

export interface SentryLikeBreadcrumb {
  category?: string;
  message?: string;
  level?: string;
  data?: Record<string, unknown>;
}

const UUID_REGEX =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "code",
  "state",
  "key",
  "api_key",
  "apikey",
  "email",
  "phone",
  "auth",
  "session",
]);

const STRIPPED_HEADERS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-forwarded-for",
  "x-real-ip",
]);

export function normalizeUrlPath(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl, "https://doksim.local");
    const cleanPath = parsed.pathname.replace(UUID_REGEX, "[CASE_ID]");
    const safeParams = new URLSearchParams();
    parsed.searchParams.forEach((val, key) => {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        safeParams.set(key, "[REDACTED]");
      } else {
        safeParams.set(key, scrubLogText(val));
      }
    });
    const qs = safeParams.toString();
    return qs ? `${cleanPath}?${qs}` : cleanPath;
  } catch {
    return scrubLogText(rawUrl).replace(UUID_REGEX, "[CASE_ID]");
  }
}

export function isIgnoredNoiseEvent(event: SentryLikeEvent): boolean {
  const candidates: string[] = [];
  if (event.message) candidates.push(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.type) candidates.push(ex.type);
    if (ex.value) candidates.push(ex.value);
  }
  const combined = candidates.join(" ");
  return IGNORED_SENTRY_ERROR_PATTERNS.some((re) => re.test(combined));
}

/**
 * Sentry `beforeSend` privacy scrubber.
 * Guarantees ZERO conversation text, prompts, dossier content, raw PII, cookies,
 * auth headers, or user emails ever leave Doksim for Sentry.
 */
export function scrubSentryEvent<T extends SentryLikeEvent>(event: T): T | null {
  if (isIgnoredNoiseEvent(event)) {
    return null;
  }

  const clone: SentryLikeEvent = { ...event };

  if (clone.message) {
    clone.message = scrubLogText(clone.message);
  }

  // Strip user PII — keep opaque hashed id ONLY
  if (clone.user) {
    const safeId =
      typeof clone.user.id === "string" && /^[a-f0-9]{16,64}$/i.test(clone.user.id)
        ? clone.user.id
        : undefined;
    clone.user = safeId ? { id: safeId } : undefined;
  }

  // Strip request body, cookies, auth headers, and sensitive query params
  if (clone.request) {
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(clone.request.headers ?? {})) {
      if (STRIPPED_HEADERS.has(k.toLowerCase())) {
        cleanHeaders[k] = "[STRIPPED]";
      } else {
        cleanHeaders[k] = scrubLogText(String(v));
      }
    }

    clone.request = {
      method: clone.request.method,
      url: clone.request.url ? normalizeUrlPath(clone.request.url) : undefined,
      headers: cleanHeaders,
      // NEVER send request bodies or cookies to Sentry
      data: undefined,
      cookies: undefined,
      query_string: undefined,
    };
  }

  // Scrub exception messages & stack frame local variables
  if (clone.exception?.values) {
    clone.exception = {
      values: clone.exception.values.map((ex) => ({
        ...ex,
        value: ex.value ? scrubLogText(ex.value) : ex.value,
        stacktrace: ex.stacktrace
          ? {
              frames: ex.stacktrace.frames?.map((frame) => ({
                ...frame,
                vars: frame.vars
                  ? (scrubLogObject(frame.vars) as Record<string, unknown>)
                  : undefined,
              })),
            }
          : undefined,
      })),
    };
  }

  if (clone.tags) {
    clone.tags = Object.fromEntries(
      Object.entries(clone.tags).map(([k, v]) => [k, scrubLogText(String(v))])
    );
  }
  if (clone.extra) {
    clone.extra = scrubLogObject(clone.extra) as Record<string, unknown>;
  }
  if (clone.contexts) {
    clone.contexts = scrubLogObject(clone.contexts) as Record<string, unknown>;
  }
  if (clone.breadcrumbs) {
    clone.breadcrumbs = clone.breadcrumbs
      .map((b) => scrubSentryBreadcrumb(b))
      .filter((b): b is SentryLikeBreadcrumb => b !== null);
  }

  return clone as T;
}

/**
 * Sentry `beforeBreadcrumb` privacy scrubber.
 */
export function scrubSentryBreadcrumb<T extends SentryLikeBreadcrumb>(
  breadcrumb: T
): T | null {
  const clean: SentryLikeBreadcrumb = { ...breadcrumb };
  if (clean.message) {
    clean.message = scrubLogText(clean.message);
  }
  if (clean.data) {
    const rawUrl = typeof clean.data.url === "string" ? clean.data.url : undefined;
    const scrubbed = scrubLogObject(clean.data) as Record<string, unknown>;
    if (rawUrl) {
      scrubbed.url = normalizeUrlPath(rawUrl);
    }
    delete scrubbed.body;
    delete scrubbed.request_body;
    delete scrubbed.response_body;
    clean.data = scrubbed;
  }
  return clean as T;
}

/**
 * Shared Sentry init config helper — cleanly disabled when DSN is absent (local dev + CI).
 */
export function buildSentryInitOptions(params: {
  dsn?: string;
  runtime: "server" | "client" | "edge";
}) {
  const dsn = params.dsn?.trim();
  const enabled = Boolean(dsn && dsn.length > 0);

  return {
    dsn: enabled ? dsn : undefined,
    enabled,
    environment:
      process.env.SENTRY_ENVIRONMENT ||
      process.env.APP_ENV ||
      process.env.NODE_ENV ||
      "development",
    release: process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || undefined,
    sendDefaultPii: false,
    // 100% errors (beta volume ~20-150/mo << 5,000/mo free cap)
    sampleRate: 1.0,
    // 5% server traces, 0% client traces, 0% replay/profiling (privacy + free-tier cap)
    tracesSampleRate: params.runtime === "server" ? 0.05 : 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    profilesSampleRate: 0,
    beforeSend: scrubSentryEvent,
    beforeBreadcrumb: scrubSentryBreadcrumb,
  };
}
