"use client";

import { useState } from "react";

const FEATURES = ["all", "chat", "read", "voice"] as const;

/** Admin-only kill-switch toggles. Server re-checks ADMIN_EMAILS + same-origin. */
export default function KillSwitchControls() {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string>("");

  async function toggle(feature: (typeof FEATURES)[number], enabled: boolean) {
    if (!window.confirm(`${enabled ? "Pause" : "Resume"} ${feature}?`)) return;
    setBusy(`${feature}-${enabled}`);
    setNote("");
    try {
      const res = await fetch("/api/admin/kill-switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feature, enabled }),
      });
      setNote(res.ok ? `${feature} ${enabled ? "paused" : "resumed"}.` : `Failed (${res.status}).`);
    } catch {
      setNote("Network error. Nothing changed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {FEATURES.map((feature) => (
          <span key={feature} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            <strong style={{ textTransform: "capitalize" }}>{feature}</strong>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => toggle(feature, true)}
              style={{
                borderRadius: 999, padding: "6px 14px", cursor: "pointer",
                border: "1px solid var(--border-hairline)",
                background: "var(--accent-tint)", color: "var(--ink-primary)",
              }}
            >
              Pause
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => toggle(feature, false)}
              style={{
                borderRadius: 999, padding: "6px 14px", cursor: "pointer",
                border: "1px solid var(--border-hairline)",
                background: "var(--bg-surface)", color: "var(--ink-primary)",
              }}
            >
              Resume
            </button>
          </span>
        ))}
      </div>
      {note ? <p style={{ marginTop: 10, color: "var(--ink-secondary)" }}>{note}</p> : null}
    </div>
  );
}
