import { NextResponse } from "next/server";

export const runtime = "nodejs";

/* Realtime voice session gate. The provider key lives only in server
   environment variables, following the same pattern as /api/read.
   Until a realtime provider key is configured, Sam says so plainly
   instead of faking a voice with browser text-to-speech. When a key
   exists, this route is where a short-lived session token is minted;
   the raw key never reaches the browser. */
export async function POST() {
  const configured = Boolean(
    process.env.GEMINI_LIVE_API_KEY || process.env.OPENAI_REALTIME_API_KEY
  );
  if (!configured) {
    return NextResponse.json(
      {
        ready: false,
        message:
          "Realtime voice is not wired yet, and Sam will not fake it. No realtime provider key is configured on the server. Typing works, and Hear Sam plays his recorded opening.",
      },
      { status: 501, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    {
      ready: false,
      message:
        "A realtime provider key is configured, but live session minting is not switched on yet. Sam will not pretend otherwise.",
    },
    { status: 501, headers: { "Cache-Control": "no-store" } }
  );
}
