import { NextRequest, NextResponse } from "next/server";
import { isEphemeralPrPreview, tryGetEnv } from "@/lib/env";
import { attachOAuthTxCookie, createOAuthTransaction } from "@/lib/auth/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const env = tryGetEnv();
  if (!env) return NextResponse.redirect(new URL("/?auth=setup", req.url));

  // Ephemeral PR preview URLs are dynamic and not registered in Google Cloud OAuth
  if (isEphemeralPrPreview(env)) {
    return NextResponse.json(
      {
        error: "oauth_disabled_on_ephemeral_preview",
        message: "Test Google sign-in on localhost or the stable staging branch URL.",
      },
      {
        status: 403,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  const nextParam = req.nextUrl.searchParams.get("next");
  const { signedCookieValue, authorizeUrl } = await createOAuthTransaction(
    nextParam,
    env
  );

  const response = NextResponse.redirect(authorizeUrl, { status: 302 });
  response.headers.set("Cache-Control", "no-store, max-age=0");
  attachOAuthTxCookie(response, signedCookieValue, env);

  return response;
}
