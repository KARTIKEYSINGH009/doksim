import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/components/**/*.{js,ts,jsx,tsx}", "./src/app/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        paper: "var(--bg-paper)",
        surface: "var(--bg-surface)",
        "surface-muted": "var(--bg-surface-muted)",
        ink: "var(--ink-primary)",
        "ink-secondary": "var(--ink-secondary)",
        "ink-muted": "var(--ink-muted)",
        hairline: "var(--border-hairline)",
        "border-strong": "var(--border-strong)",
        accent: "var(--accent)",
        "accent-hover": "var(--accent-hover)",
        "accent-tint": "var(--accent-tint)",
        brass: "var(--brass)",
        "brass-tint": "var(--brass-tint)",
        "status-high": "var(--status-high)",
        "status-medium": "var(--status-medium)",
        "status-low": "var(--status-low)",
      },
      fontFamily: {
        display: ["'Instrument Serif'", "Georgia", "serif"],
        serif: ["'Instrument Serif'", "Georgia", "serif"],
        sans: ["Inter", "system-ui", "-apple-system", "sans-serif"],
        mono: ["'IBM Plex Mono'", "ui-monospace", "Menlo", "monospace"],
      },
      borderRadius: { none: "0px", tag: "999px", xs: "10px", sm: "14px", md: "20px", lg: "26px", xl: "32px", card: "28px", pill: "999px" },
    },
  },
  plugins: [],
};
export default config;
