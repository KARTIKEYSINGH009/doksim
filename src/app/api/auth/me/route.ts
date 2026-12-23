import { NextRequest, NextResponse } from "next/server";
import { authConfigured, readSession } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = readSession(req);
  return NextResponse.json(
    { configured: authConfigured(), user },
    { headers: { "Cache-Control": "no-store" } }
  );
}
