import { NextRequest, NextResponse } from "next/server";
import { buildSecurityHeaders } from "@/lib/security/headers";

/**
 * Use this file (renamed to `src/middleware.ts`) ONLY if Doksim is running Next.js 14 or 15.
 * If Doksim is running Next.js 16+, use `src/proxy.ts` and delete this file.
 *
 * IMPORTANT: middleware.ts is an optimistic routing guard only. Every protected API route
 * MUST still call `requireSession()` + `assertSameOrigin()` directly.
 */
export function middleware(req: NextRequest) {
  const response = NextResponse.next();
  const existingId = req.headers.get("x-request-id");
  response.headers.set("x-request-id", existingId || crypto.randomUUID());
  for (const h of buildSecurityHeaders()) response.headers.set(h.key, h.value);
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\.(?:svg|png|jpg|jpeg|gif|webp|wasm)$).*)",
  ],
};
