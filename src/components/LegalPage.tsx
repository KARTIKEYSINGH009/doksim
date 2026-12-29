import Link from "next/link";
import type { ReactNode } from "react";

export function LegalPage({
  title,
  intro,
  updated = "23 December 2026",
  children,
}: {
  title: string;
  intro: string;
  updated?: string;
  children: ReactNode;
}) {
  return (
    <div className="h-[100dvh] overflow-y-auto bg-paper text-ink">
      <main className="mx-auto w-full max-w-[760px] px-5 py-10 sm:px-8 sm:py-14">
        <header className="border-b border-hairline pb-8">
          <Link href="/" className="font-serif text-[28px] font-bold tracking-tight">
            Doksim
          </Link>
          <h1 className="mt-8 font-serif text-[40px] leading-tight tracking-tight sm:text-[48px]">
            {title}
          </h1>
          <p className="mt-4 text-[16px] leading-relaxed text-ink-secondary">{intro}</p>
          <p className="mt-4 text-[13px] text-ink-muted">Last updated: {updated}</p>
        </header>

        <div className="legal-copy py-8">{children}</div>

        <footer className="flex flex-wrap gap-x-5 gap-y-2 border-t border-hairline pt-6 text-[14px] text-ink-secondary">
          <Link href="/" className="underline decoration-hairline underline-offset-4 hover:text-accent">
            Doksim home
          </Link>
          <Link href="/privacy" className="underline decoration-hairline underline-offset-4 hover:text-accent">
            Privacy Policy
          </Link>
          <Link href="/terms" className="underline decoration-hairline underline-offset-4 hover:text-accent">
            Terms of Service
          </Link>
        </footer>
      </main>
    </div>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="font-serif text-[25px] leading-snug tracking-tight">{title}</h2>
      <div className="mt-3 space-y-3 text-[15.5px] leading-relaxed text-ink-secondary">{children}</div>
    </section>
  );
}
