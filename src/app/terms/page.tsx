import type { Metadata } from "next";
import { LegalPage, LegalSection } from "@/components/LegalPage";
import { LAST_UPDATED_LABEL, TERMS_OF_USE_VERSION, getTermsOfUseSections } from "@/lib/privacy/content";

export const metadata: Metadata = {
  title: "Terms of Service — Doksim",
  description: "Plain-English terms for Doksim and Sam Bennett.",
};

export default function Page() {
  const sections = getTermsOfUseSections();
  return (
    <LegalPage title="Terms of Service" intro="Doksim gives you Sam Bennett, an AI mentalist who studies the words you show him. A read is a guess with evidence, not a verdict." updated={LAST_UPDATED_LABEL + " · Version " + TERMS_OF_USE_VERSION}>
      {sections.map((section) => (
        <LegalSection key={section.id} title={section.heading}>
          {section.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          {section.bullets && (
            <ul className="list-disc space-y-2 pl-5">
              {section.bullets.map((bullet) => <li key={bullet}>{bullet}</li>)}
            </ul>
          )}
        </LegalSection>
      ))}
    </LegalPage>
  );
}
