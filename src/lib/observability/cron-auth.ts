import crypto from "node:crypto";

export function verifyCronSecret(
  authHeader: string | null,
  expectedSecret?: string
): { ok: boolean; status: 200 | 401 | 503 } {
  const secret = expectedSecret?.trim();
  if (!secret) return { ok: false, status: 503 };
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { ok: false, status: 401 };
  }
  const provided = authHeader.slice(7).trim();
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(secret, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401 };
  }
  return { ok: true, status: 200 };
}

