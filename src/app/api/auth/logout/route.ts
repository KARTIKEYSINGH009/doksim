import { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import { clearSessionCookie } from "@/lib/auth/session";
import { assertSameOrigin, OriginForbiddenError } from "@/lib/security/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const env = getEnv();

  try {
    assertSameOrigin(req, env);
  } catch (err) {
    if (err instanceof OriginForbiddenError) {
      return NextResponse.json(
        { error: "forbidden_origin" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw err;
  }

  const response = new NextResponse(null, {
    status: 204,
    headers: {
      "Cache-Control": "no-store, max-age=0",
    },
  });

  clearSessionCookie(response, env);
  response.cookies.set("doksim_session", "", { httpOnly: true, secure: env.APP_ORIGIN.startsWith("https://"), sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}

export async function GET() {
  return NextResponse.json(
    { error: "method_not_allowed" },
    {
      status: 405,
      headers: {
        Allow: "POST",
        "Cache-Control": "no-store",
      },
    }
  );
}
