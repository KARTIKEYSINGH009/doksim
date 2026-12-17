# Doksim

An AI that reads people the way a mentalist does, and tells you what they are really thinking before you reply.

Doksim is the machine. Inside it lives **Sam Bennett**, an original psychological illusionist character. Sam reads the conversation. Doksim checks it, formats it, and puts the read in front of you.

## What it does

Paste a chat, an email exchange, or a call transcript. Doksim gives back:

1. **The read.** What this person wants, fears, and is hiding, with a confidence level on every claim.
2. **The clues.** The exact tells it noticed: word choice, timing, contradictions, omissions. Each clue quotes the transcript word for word.
3. **The profile.** A living dossier that builds over time: baseline behaviour, patterns, pressure points.
4. **The next move.** What to say or ask next, and what not to say.

## The first-time experience

A new user does not land on a normal homepage. Sam is already there and starts talking. After 7 to 8 messages the talk builds toward his story, and the user lives it through choices. Those choices leave a mark on how Sam acts later. The glass room is the peak. At the end Sam reads the user back in one true line, then the chat interface opens. It happens once, for new users only.

## Honesty rules

- Never claims certainty. Every read carries a confidence level, and every guess is marked as a guess.
- Never calls itself a lie detector. This is decision support, not detection.
- Never reads sensitive traits: health, mental health, sexual orientation, religious beliefs, political opinions, criminal history, ethnicity, or race.
- Never hides its reasoning. Clue by clue, or it does not ship.
- Never decides for the user. Sam does the reading. You make the call.
- Chats are not stored by default and are not trained on. Paste only chats you have permission to share.

A read is a guess with evidence, not a verdict.

## Status

Honest state as of 15 December 2026:

- Product name **Doksim** locked 8 December 2026. Korean for mind-reading.
- Character **Sam Bennett** locked 8 December 2026. Original character, not from any TV show.
- Sam's brain, system prompt **v1.2**, is patched from v1.1 with seven fixes plus a ban on high confidence for guesses. v1.1 was evaluated once on three test chats. v1.2 still needs its retest.
- **App build not started.** No app code, no deployment, no domain bought yet.
- The visual look is **not fixed** yet.
- Research done 15 December 2026 across five model tracks: psychology, the observer, and The Mentalist, merged in `research/synthesis.md`.
- Phase 1 Sam intro simulation planned and built by Gemini, verified end to end, defects sent back for fixing. See `docs/phase1-plan.md`.
- v1.3 patched with the research rules.
- Live text-only site: https://doksim.vercel.app (Vercel project doksim, deployed 15 December 2026). Fully text based, no animated simulation, on Kartikey's order.
- Next step: retest v1.3 on the negotiation chat, then wire the real reading desk.

## Build order

1. **Web page, text only.** Paste a chat, get the read. Proves the brain.
2. **Reply mode.** Sam drafts the actual reply in your voice.
3. **Browser extension.** Lives where the conversation happens: WhatsApp Web, Gmail, LinkedIn.
4. **Real-time observing.** A live companion during calls and meetings. Last, because it needs a voice pipeline and real money.

Voice input comes after text. Video comes last.

## Planned stack

Next.js, TypeScript, Tailwind, Vercel, Groq free tier with JSON mode so the API enforces raw JSON output. No database and no login in v0.1. Nothing stored.

## What is in this repo

- `README.md` — this file.
- `prompts/sam-v1.3.md` — Sam's brain, system prompt v1.3, with changelog.
- `prompts/sam-v1.2.md` and `prompts/sam-v1.1.md` — previous versions, kept as history.
- `docs/dossier.md` — the full project dossier: product, character, world, eval results, known breaks, pending decisions.
- `docs/brief.md` — the full brief written 8 December 2026.
- `docs/brief-neon.md` — the brief prepared for Neon, the model collaborator.
- `docs/phase1-plan.md` — Phase 1 Sam intro plan, simulation links, canon fixes, verification state.
- `research/synthesis.md` — merged research verdict and the prompt rules it forces.
- `research/deep-research-report.md` — full sourced research report.
- `research/notes-*.md` — per-model track notes, including why one track was rejected.

## Owner

Kartikey Singh, AI/ML developer. GitHub: [KARTIKEYSINGH009](https://github.com/KARTIKEYSINGH009)
