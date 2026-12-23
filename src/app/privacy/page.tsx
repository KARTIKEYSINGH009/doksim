import type { Metadata } from "next";
import { LegalPage, LegalSection } from "@/components/LegalPage";

export const metadata: Metadata = {
  title: "Privacy Policy — Doksim",
  description: "How Doksim handles Google sign-in, conversations you show Sam, local cases, and voice.",
};

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      intro="Doksim is built around a simple rule: Sam reads only what you choose to show him. This page explains what that means in practice."
    >
      <LegalSection title="Google sign-in">
        <p>
          Doksim uses Google sign-in only. When you sign in, Google shares your basic profile with
          Doksim: your Google account ID, name, email address, and profile picture if you have one.
          Doksim does not receive your Google password and does not ask for access to your Gmail,
          Drive, contacts, or other Google data.
        </p>
        <p>
          Your profile is kept in a secure, signed session cookie so you stay signed in for up to
          30 days. Signing out clears that cookie. Your Google account is used to open the door,
          show your account in the sidebar, and apply fair-use limits.
        </p>
      </LegalSection>

      <LegalSection title="Conversations and files you show Sam">
        <p>
          When you paste a conversation, ask Sam a question, or approve extracted text for a read,
          that text is sent to Doksim&apos;s server and then to an AI provider so Sam can reply.
          Doksim currently uses Groq first and Google Gemini as a fallback for chat and reads.
          Those providers process the text under their own privacy policies and terms.
        </p>
        <p>
          Screenshots and PDFs are first processed in your browser to extract their text. The
          original screenshot or PDF is not uploaded by Doksim. You can review and redact the
          extracted text before sending it for a read. Please remove names, account numbers, and
          other private details you do not need Sam to see.
        </p>
        <p>
          Doksim does not currently keep a server database of your conversations, cases, or
          notebook. Cases, notebook entries, theme choice, and a random session identifier are
          stored in your browser on your device. Clearing Doksim&apos;s site data in your browser
          deletes that local information.
        </p>
      </LegalSection>

      <LegalSection title="Voice">
        <p>
          Voice is optional and starts only when you choose it and allow microphone access. Live
          voice audio is sent to Google Gemini so Sam can hear and reply in real time. Doksim does
          not save voice recordings in a Doksim database. You can end the voice session or revoke
          microphone permission in your browser at any time.
        </p>
      </LegalSection>

      <LegalSection title="Security, limits, and logs">
        <p>
          Doksim uses account, session, and network information such as IP address to enforce rate
          limits, prevent spam, protect the service, and diagnose errors. Hosting and AI providers
          may also create technical logs under their own policies. Doksim does not sell personal
          information and does not use your conversations for advertising.
        </p>
      </LegalSection>

      <LegalSection title="Your choices">
        <p>
          You can sign out at any time, clear local cases and notebook data through your browser,
          revoke Doksim&apos;s access from your Google Account permissions, and choose not to send
          sensitive material to Sam. Because Doksim has no server database of cases or notebook
          entries, there is no separate Doksim archive for us to delete.
        </p>
        <p>
          For privacy questions or deletion help, contact{" "}
          <a className="underline underline-offset-4 hover:text-accent" href="mailto:kartikey11015@gmail.com">
            kartikey11015@gmail.com
          </a>
          .
        </p>
      </LegalSection>

      <LegalSection title="Changes">
        <p>
          Doksim is still developing. If this policy changes in a material way, this page and its
          update date will change before the new practice is treated as covered by it.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
