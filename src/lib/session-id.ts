/* Stable per-browser session id for anti-spam limits. Not an
   account, carries no personal data, never leaves this device
   except as a rate-limit header. */
export function doksimSessionId(): string {
  try {
    const existing = window.localStorage.getItem("doksim-session-v1");
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const fresh =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    window.localStorage.setItem("doksim-session-v1", fresh);
    return fresh;
  } catch {
    return "browser-session";
  }
}
