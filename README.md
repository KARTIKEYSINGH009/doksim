# Doksim

Doksim helps you read a real conversation before you reply. Inside it
lives **Sam Bennett**, an original character who reads the exchange,
shows his evidence, and helps you decide what to say next.

Live prototype: https://doksim.vercel.app

## What it does

Drop in a real conversation by pasting text, or uploading screenshots
or a PDF. You review and redact it first. Doksim then gives back:

1. **The read.** A quote-backed reading of what the other person seems
   to want, fear, or be holding back.
2. **The clues.** The exact tells behind the read: word choice, timing,
   contradictions, omissions. Each clue quotes the conversation.
3. **The next move.** A follow-up chat with Sam on what to say next,
   and what not to say.

Sam can also talk by voice, so a read can continue as a conversation
instead of only text.

## Honesty rules

- A read is a guess with evidence, not a verdict.
- Sam never claims certainty. Claims carry plain honesty labels, not
  percentages.
- Never a lie detector. This is decision support, not detection.
- Never reads sensitive traits: health, mental health, sexual
  orientation, religious beliefs, political opinions, criminal history,
  ethnicity, or race.
- Never hides its reasoning. Clue by clue, or it does not ship.
- Never decides for the user. Sam does the reading. You make the call.
- Paste only chats you have permission to share, and use the
  review-and-redact step before a read runs.

## Status

Honest state as of 24 December 2026:

- **Prototype, not a validated product.** The live core loop works and
  has been tested by the builder, including a real microphone voice
  session. Validation with 15 to 20 real users has not been done yet.
- **Google sign-in only.** Guests cannot use chat, read, or voice.
  Privacy and terms pages are live, and rate limits guard the APIs
  against spam.
- Product name **Doksim** and character **Sam Bennett** were locked on
  8 December 2026. Sam is an original character, not from any TV show.
- Voice is live but still being polished; transcript and voice sync
  were the latest fixes.

## Stack

Next.js, TypeScript, and Tailwind, deployed on Vercel. Model calls run
server-side with a fallback provider, and voice uses a live voice
model. Secrets live in deployment environment variables, never in
this repo.

## Run locally

```bash
npm install
npm run dev
```

Copy `.env.example` to `.env.local` and fill in your own values first.
Sign-in and model features need those values; without them the app
will not fully work.

## What is in this repo

- `src/app` — pages and API routes.
- `src/components` — the Sam and chat interface components.
- `src/lib` — shared logic.
- `public` — static assets.
- `.env.example` — names of the environment variables the app expects,
  with no real values.

## Owner

Kartikey Singh, AI/ML developer. GitHub: [KARTIKEYSINGH009](https://github.com/KARTIKEYSINGH009)
