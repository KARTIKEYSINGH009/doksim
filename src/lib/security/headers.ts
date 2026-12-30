export interface SecurityHeader {
  key: string;
  value: string;
}

export function buildDoksimCsp(options?: { isHttps?: boolean }): string {
  const isHttps = options?.isHttps ?? true;

  const directives = [
    "default-src 'self'",
    // Next.js hydration needs 'unsafe-inline' (unless nonce CSP added later);
    // On-device OCR/PDF/DOCX WASM workers require 'wasm-unsafe-eval'.
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    // Local screenshot previews (data:/blob:) + Google OAuth profile avatars
    "img-src 'self' data: blob: https://lh3.googleusercontent.com",
    "font-src 'self' data:",
    // On-device PDF.js / Tesseract.js Web Workers
    "worker-src 'self' blob:",
    // Gemini Live WebSocket + ephemeral-token API; local WASM/model blobs.
    // Groq is called server-side only and does NOT belong in browser connect-src.
    "connect-src 'self' blob: data: https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io",
    "media-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://accounts.google.com",
    "frame-ancestors 'none'",
    ...(isHttps ? ["upgrade-insecure-requests"] : []),
  ];

  return directives.join("; ");
}

export function buildSecurityHeaders(options?: {
  cspMode?: "report-only" | "enforce";
  isHttps?: boolean;
}): SecurityHeader[] {
  const cspMode =
    options?.cspMode ??
    (process.env.CSP_MODE === "enforce" ? "enforce" : "report-only");
  const isHttps =
    options?.isHttps ??
    ((process.env.APP_ORIGIN || process.env.NEXTAUTH_URL) ? (process.env.APP_ORIGIN || process.env.NEXTAUTH_URL || "").startsWith("https://") : process.env.NODE_ENV === "production");

  const cspHeaderKey =
    cspMode === "enforce"
      ? "Content-Security-Policy"
      : "Content-Security-Policy-Report-Only";

  const headers: SecurityHeader[] = [
    {
      key: cspHeaderKey,
      value: buildDoksimCsp({ isHttps }),
    },
    {
      key: "X-Content-Type-Options",
      value: "nosniff",
    },
    {
      key: "Referrer-Policy",
      value: "strict-origin-when-cross-origin",
    },
    {
      key: "X-Frame-Options",
      value: "DENY",
    },
    {
      // Microphone allowed strictly on Doksim's own origin for Gemini Live voice
      key: "Permissions-Policy",
      value: "microphone=(self), camera=(), geolocation=(), payment=()",
    },
  ];

  if (isHttps) {
    // Omit `preload` while on doksim.vercel.app; add `preload` only on your own custom domain
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=31536000; includeSubDomains",
    });
  }

  return headers;
}
