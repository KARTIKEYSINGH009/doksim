import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Doksim — Sam Bennett is in",
  description:
    "Sam Bennett, the mentalist beside you. He notices what everyone skimmed, reads the thread you keep rereading quote by quote, and gives you the one calm move. Labels, never percentages.",
  icons: { icon: "/brand/sam-icon.png", apple: "/brand/sam-icon.png" },
};

const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("doksim-theme");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}document.documentElement.setAttribute("data-theme",t);}catch(e){}})();`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Instrument+Serif:ital@0;1&family=Inter:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="font-sans bg-paper text-ink min-h-screen antialiased">{children}</body>
    </html>
  );
}
