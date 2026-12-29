import type { Metadata } from "next";
import { LegalPage, LegalSection } from "@/components/LegalPage";
import { LAST_UPDATED_LABEL, PRIVACY_POLICY_VERSION, getPrivacyPolicySections } from "@/lib/privacy/content";

export const metadata: Metadata = {
  title: "Privacy Policy — Doksim",
  description: "Plain-English privacy policy for Doksim, India DPDP and GDPR-ready.",
};

export default function Page() {
  const sections = getPrivacyPolicySections();
  return (
    <LegalPage title="Privacy Policy" intro="Sam reads only what you choose to show him. This page explains consent, redaction, processors, retention, and your rights." updated={LAST_UPDATED_LABEL + " · Version " + PRIVACY_POLICY_VERSION}>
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
