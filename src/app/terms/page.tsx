import type { Metadata } from "next";
import { LegalPage, LegalSection } from "@/components/LegalPage";

export const metadata: Metadata = {
  title: "Terms of Service — Doksim",
  description: "Simple terms for using Doksim and Sam Bennett, including the limits of an AI read.",
};

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      intro="Doksim gives you Sam Bennett, an AI mentalist who studies the words you show him and helps you decide what to say next. A read is a guess with evidence, not a verdict."
    >
      <LegalSection title="Using Doksim">
        <p>
          You need a Google account to use Doksim. You are responsible for activity under your
          account and for keeping access to that account secure. Doksim is a developing prototype,
          so features, limits, and availability may change or stop without notice.
        </p>
      </LegalSection>

      <LegalSection title="What Sam can and cannot do">
        <p>
          Sam can point to patterns in text, quote the lines behind a guess, offer ordinary
          explanations beside darker ones, and suggest a calmer next move. Sam cannot know what
          another person truly thinks, detect lies with certainty, read minds, or replace your
          judgment.
        </p>
        <p>
          Do not treat Doksim as legal, medical, mental-health, financial, employment, or other
          professional advice. For decisions with serious consequences, speak to a qualified
          professional and verify important facts independently.
        </p>
      </LegalSection>

      <LegalSection title="Material you provide">
        <p>
          Only show Sam material you have the right to use and share for this purpose. Remove
          passwords, financial credentials, government identifiers, and private details that are
          not needed. You remain responsible for the messages you send and the decisions you make
          after using Doksim.
        </p>
      </LegalSection>

      <LegalSection title="Fair use">
        <p>
          Do not spam Doksim, bypass sign-in or rate limits, scrape or overload the service,
          interfere with its security, impersonate another person, or use Sam to harass, threaten,
          deceive, or harm someone. Doksim may limit, suspend, or block access that breaks these
          rules or threatens the service for other people.
        </p>
      </LegalSection>

      <LegalSection title="Ownership">
        <p>
          Doksim, Sam Bennett, the site design, and the software remain the property of their
          owner. These terms do not transfer ownership to you. Your own conversations and files
          remain yours, subject to the processing needed to provide the service described in the
          Privacy Policy.
        </p>
      </LegalSection>

      <LegalSection title="No warranty and liability">
        <p>
          Doksim is provided as available, without a promise that it will always be accurate,
          available, secure, or fit for a particular purpose. To the extent allowed by law, the
          owner of Doksim is not liable for losses caused by relying on an AI read, a suggested
          reply, downtime, or material you chose to provide.
        </p>
      </LegalSection>

      <LegalSection title="Changes and contact">
        <p>
          These terms may be updated as Doksim develops. Continuing to use Doksim after an update
          means you accept the updated terms. Questions can be sent to{" "}
          <a className="underline underline-offset-4 hover:text-accent" href="mailto:kartikey11015@gmail.com">
            kartikey11015@gmail.com
          </a>
          .
        </p>
      </LegalSection>
    </LegalPage>
  );
}
