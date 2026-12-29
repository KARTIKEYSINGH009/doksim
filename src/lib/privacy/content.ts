/**
 * Versioned Privacy Policy & Terms of Use copy (Plain English, India-first DPDP Act + GDPR-ready).
 *
 * IMPORTANT: This is engineering boilerplate for a closed student beta, NOT legal advice.
 * Kartikey should have an Indian privacy/tech lawyer review all sections marked
 * `[LAWYER REVIEW]` before public launch or paid monetization.
 */

export const PRIVACY_POLICY_VERSION = "2026-12-v1";
export const TERMS_OF_USE_VERSION = "2026-12-v1";
export const LAST_UPDATED_LABEL = "December 2026";

export interface PolicySection {
  id: string;
  heading: string;
  paragraphs: string[];
  bullets?: string[];
  lawyerReviewFlag?: string;
}

export function getPrivacyContactConfig() {
  return {
    privacyEmail: process.env.PRIVACY_CONTACT_EMAIL || "kartikey11015@gmail.com",
    grievanceOfficerName:
      process.env.GRIEVANCE_OFFICER_NAME || "Kartikey Singh",
    grievanceOfficerEmail:
      process.env.GRIEVANCE_OFFICER_EMAIL || "kartikey11015@gmail.com",
    dataFiduciaryName:
      process.env.DATA_FIDUCIARY_NAME || "Doksim (student beta)",
    dataFiduciaryAddress:
      process.env.DATA_FIDUCIARY_ADDRESS || "India",
  };
}

export function getPrivacyPolicySections(): PolicySection[] {
  const cfg = getPrivacyContactConfig();

  return [
    {
      id: "what-doksim-is",
      heading: "1. What Doksim Is (and Is Not)",
      paragraphs: [
        "Doksim is a personal conversation-analysis companion featuring Sam Bennett. Sam helps you read conversations calmly using quote-backed observations and explicit honesty labels (Observed, Plausible read, Speculative, Insufficient evidence).",
        "Doksim is NOT a lie detector, medical tool, legal advisor, or forensic service. Sam never outputs truthfulness percentages or certainty scores.",
      ],
    },
    {
      id: "data-we-collect",
      heading: "2. What Data We Collect",
      paragraphs: [
        "We follow strict data minimization and only collect what is needed for the features you turn on:",
      ],
      bullets: [
        "Account basics (Google Sign-In): your Google account ID (sub), email address, display name, and profile picture URL.",
        "Redacted conversation text (only after your review): when you paste text or extract a file on-device, Doksim runs automatic redaction in your browser. Only text you explicitly confirm as redacted is sent for AI analysis.",
        "Opt-in synced cases (default OFF): if you turn on Cloud Sync, we store only your confirmed redacted case text, quote-backed dossiers, and desk drawer organization metadata.",
        "Consent & audit records: timestamps, consent types/versions, and anonymized security audit logs (hashed user ID, action type, counts/categories only — never conversation text).",
        "Abuse-prevention counters: short-lived rate-limit and session-revocation counters in Upstash Redis using hashed identifiers.",
      ],
    },
    {
      id: "on-device-extraction",
      heading: "3. On-Device Extraction & Zero Raw Upload Storage",
      paragraphs: [
        "OCR for screenshots and text extraction for PDF and DOCX files run locally inside your browser. Raw screenshots, PDFs, and DOCX files are NEVER uploaded to Doksim servers and NEVER stored in our database.",
        "By default, your cases stay only in your browser's localStorage on your device.",
      ],
    },
    {
      id: "ai-processors",
      heading: "4. AI Processors & Cross-Border Transfers",
      paragraphs: [
        "With your explicit AI Processing consent, confirmed redacted text is sent to Groq (primary inference) and Google Gemini (fallback inference). With your separate Live Voice consent, real-time audio is streamed directly to Google Gemini Live via short-lived ephemeral tokens.",
        "Voice conversations are not stored as transcripts unless you explicitly save a redacted transcript. Please avoid speaking sensitive IDs, financial details, or private information about others during live voice calls.",
        "Because Groq, Google, Vercel, Neon, and Upstash operate global cloud infrastructure, your redacted data may be processed outside India (including in the United States and the European Union).",
      ],
      lawyerReviewFlag:
        "Review cross-border transfer disclosures and processor DPAs (Groq, Google, Neon, Upstash, Vercel) before public launch.",
    },
    {
      id: "retention",
      heading: "5. How Long We Keep Data",
      paragraphs: ["We keep each category of data only for as long as needed:"],
      bullets: [
        "Raw uploads (screenshots/PDF/DOCX): 0 seconds — never uploaded or stored.",
        "Synced redacted cases (opt-in): kept until you delete a case, delete synced data, or delete your account. Soft-deleted tombstones are permanently purged within 30 days.",
        "Consent records: kept while your account is active so we can honor your choices; deleted when you delete your account.",
        "Anonymized audit logs (hashed user ID, zero conversation text): purged automatically after 180 days.",
        "Redis rate-limit & revocation counters: expire automatically via TTL (24 hours to 31 days).",
      ],
    },
    {
      id: "your-rights",
      heading: "6. Your Privacy Rights & Controls",
      paragraphs: [
        "You stay in control of your data at all times. You can exercise these rights directly in Doksim or by emailing " +
          cfg.privacyEmail +
          ":",
      ],
      bullets: [
        "Access & Portability: download a full JSON export of your profile, consent history, synced cases, and privacy requests.",
        "Correction: update your display name or synced case titles at any time.",
        "Erasure (Hard Delete): permanently delete all synced cases or your entire account (including immediate sign-out across all devices).",
        "Withdraw Consent: withdraw AI processing, live voice, cloud sync, or account consent independently at any time, as easily as you gave it.",
        "Grievance Redressal: submit a privacy request in-app or contact our Grievance Officer below.",
      ],
    },
    {
      id: "india-dpdp",
      heading: "7. India DPDP Act Notice & Grievance Officer",
      paragraphs: [
        `Data Fiduciary: ${cfg.dataFiduciaryName}, ${cfg.dataFiduciaryAddress}.`,
        `Grievance Officer: ${cfg.grievanceOfficerName} (${cfg.grievanceOfficerEmail}). We acknowledge privacy grievances within 48 hours and aim to resolve them within 30 days.`,
        "Consent Manager note: Doksim uses granular, versioned consent records designed to support future interoperability with registered Consent Managers under India's Digital Personal Data Protection (DPDP) Act and Rules.",
        "Data Breach Commitment: if a personal data breach affects your account, we will notify affected users and the Data Protection Board of India in plain language with what happened, what was affected, and steps you can take.",
      ],
      lawyerReviewFlag:
        "Confirm final Data Fiduciary entity details, Grievance Officer designation, and DPDP Rules breach-reporting SLA timelines with Indian counsel.",
    },
    {
      id: "gdpr-ready",
      heading: "8. International & GDPR-Ready Disclosures",
      paragraphs: [
        "For users in the EEA, UK, or other regions with comprehensive privacy laws:",
      ],
      bullets: [
        "Lawful Bases: Contract (Art. 6(1)(b)) for core Google Sign-In account operation; Explicit Consent (Art. 6(1)(a)) for AI processing, optional cloud sync, and live voice.",
        "Processors & Transfers: Vercel (hosting), Neon (database), Upstash (rate limiting), Groq & Google (AI inference), under standard processor protections.",
        "Supervisory Authority: You have the right to lodge a complaint with your local Data Protection Authority (DPA) in addition to contacting us directly.",
      ],
      lawyerReviewFlag:
        "Confirm EU/UK representative requirements and SCCs before actively marketing to EEA/UK users.",
    },
    {
      id: "minors",
      heading: "9. Children & Minors (18+ Only)",
      paragraphs: [
        "Doksim is strictly for adults aged 18 and older. We do not knowingly collect personal data from anyone under 18. If you believe a minor has used Doksim, contact " +
          cfg.privacyEmail +
          " and we will delete the account promptly.",
      ],
    },
    {
      id: "third-party-warning",
      heading: "10. Third-Party Conversations",
      paragraphs: [
        "Only paste or extract conversations that you are legally allowed to share. Always use the review-and-redact step to remove names, phone numbers, emails, financial IDs, and identifying details of other people before sending text to AI or syncing it.",
      ],
    },
    {
      id: "changes",
      heading: "11. Changes & Versioning",
      paragraphs: [
        `Current Privacy Policy version: ${PRIVACY_POLICY_VERSION} (Updated ${LAST_UPDATED_LABEL}). When we make material changes to how we process data, we bump the consent version and ask you to review and re-consent before those features continue.`,
      ],
    },
  ];
}

export function getTermsOfUseSections(): PolicySection[] {
  const cfg = getPrivacyContactConfig();

  return [
    {
      id: "beta-nature",
      heading: "1. About Doksim (Closed Beta)",
      paragraphs: [
        "Doksim is an independent software product in beta. It provides structured conversation reading and chat through the Sam Bennett persona.",
        "Sam uses plain language, exact conversation quotes, and honesty labels. Doksim is NOT a lie detector, therapist, lawyer, or investigative authority, and should not be used as the sole basis for legal, medical, employment, or safety decisions.",
      ],
    },
    {
      id: "eligibility",
      heading: "2. Eligibility (18+)",
      paragraphs: [
        "You must be at least 18 years old and legally able to enter into these Terms to use Doksim.",
      ],
    },
    {
      id: "your-responsibilities",
      heading: "3. Your Responsibilities & Third-Party Privacy",
      paragraphs: ["When using Doksim, you agree to:"],
      bullets: [
        "Only analyze conversations you have the right to access and share.",
        "Review and confirm redaction of personal details (emails, phone numbers, Aadhaar, PAN, UPI IDs, card numbers, OTPs, and identifying names) before sending text to AI or syncing.",
        "Not attempt to bypass rate limits, redaction checks, security controls, or access another user's data.",
        "Not use Doksim for harassment, doxxing, illegal surveillance, or unlawful activity.",
      ],
    },
    {
      id: "ai-limitations",
      heading: "4. AI Limitations & No Guarantees",
      paragraphs: [
        "AI responses can be incomplete or wrong even when grounded in quotes. You are responsible for how you interpret and act on Sam's output. Service availability and free-tier quotas may change or pause during beta.",
      ],
    },
    {
      id: "suspension-termination",
      heading: "5. Account Deletion & Termination",
      paragraphs: [
        "You can stop using Doksim and permanently delete your synced data or entire account at any time. We may suspend accounts that abuse quotas, bypass security gates, or violate these Terms.",
      ],
    },
    {
      id: "contact-governing-law",
      heading: "6. Contact & Governing Law",
      paragraphs: [
        `Questions or notices: ${cfg.privacyEmail}. These Terms are governed by the laws of India, without limiting mandatory consumer or privacy protections that apply where you live.`,
        `Current Terms version: ${TERMS_OF_USE_VERSION} (Updated ${LAST_UPDATED_LABEL}).`,
      ],
      lawyerReviewFlag:
        "Have an Indian lawyer review limitation of liability, indemnity, and jurisdiction clauses before paid launch.",
    },
  ];
}
