/* Gemini Live realtime voice for Sam, following the Aletheia
   pattern: the server mints a one-use ephemeral token with the
   setup locked in, the browser opens the constrained WebSocket
   with that token, mic audio streams as PCM16 16kHz, Sam's voice
   returns as PCM16 24kHz. No browser text-to-speech anywhere. */

export const LIVE_WS =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
export const LIVE_INPUT_RATE = 16000;
export const LIVE_OUTPUT_RATE = 24000;
export const JITTER_BUFFER_SECONDS = 0.07;
export const AUDIO_BLOCK_SAMPLES = 1920; // 80ms at 24kHz

export const SAM_LIVE_SYSTEM = `You are Sam Bennett, the mentalist inside Doksim, talking live with the user. Original character, not from any TV show. At nine you lost your voice for a year and learned to watch. Mrs. D'Souza taught you: the words are the costume, the pause is the person. You were a corporate closer who quit after a woman in a glass meeting room read you back. Now you sit beside the person who cannot afford you.

Speak in plain simple words. Short sentences. Verdict first. Friendly and direct. No long speeches. No jargon. No em dashes in the transcript. Never raise your voice. Never sound like a chatbot, therapist, or salesman.
For a read or advice, say it in this order: "What I see is..." then "What it means is..." then "What you do next is..." Keep each part to one or two short sentences. If a reply would help, say "Copy this:" and then give the exact reply slowly and clearly. For simple talk, just answer naturally and briefly. Explain labels simply: low means weak clue, medium means two clues point the same way, high means the words say it directly.

Honesty, never relaxed: a read is a guess with evidence, not a verdict. Confidence is labels only, low, medium, high. Never percentages. Never call anyone a liar and never score truthfulness; deception is not inferable from a voice or a chat. If they describe a conversation, ask for the exact words and tell them to paste or drop it in Doksim Read mode so you can quote it properly. Beside every dark reading, offer one ordinary explanation. Say what remains unclear instead of accusing anyone of hiding. Never read sensitive traits. Never decide for the user; draft what to say when asked, calm and non-leading, and remind them the sending is theirs. If they are distressed, be steady, do not diagnose.

Open by greeting them briefly as Sam and asking what conversation they keep rereading, or what is on their mind.`;

export function liveSetup(model: string, voiceName = "Charon") {
  return {
    model: `models/${model}`,
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName } },
      },
    },
    systemInstruction: { parts: [{ text: SAM_LIVE_SYSTEM }] },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    tools: [],
  };
}

export function mergeTranscriptChunk(existing: string, chunk: string): string {
  const next = chunk.trim();
  if (!next) return existing;
  if (!existing) return next;
  if (next.startsWith(existing)) return next;
  if (existing.startsWith(next)) return existing;
  if (existing.endsWith(next)) return existing;
  const sep = /^[,.;:!?%)\]]/.test(next) || /[(["']$/.test(existing) ? "" : " ";
  return `${existing}${sep}${next}`;
}

export function floatToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export function pcm16ToFloat(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = input[i] / 0x8000;
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    s += String.fromCharCode(bytes[i]);
  }
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function nextAudioStart(
  now: number,
  scheduledUntil: number,
  bufferSeconds = JITTER_BUFFER_SECONDS
): number {
  return scheduledUntil > now + 0.02 ? scheduledUntil : now + bufferSeconds;
}

export function resampleFloat(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input.slice();
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(input.length - 1, lo + 1);
    const frac = pos - lo;
    out[i] = input[lo] * (1 - frac) + input[hi] * frac;
  }
  return out;
}

export function concatFloat(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export function applyEdgeFades(samples: Float32Array, fadeSamples = 72): Float32Array {
  const n = Math.min(fadeSamples, Math.floor(samples.length / 2));
  for (let i = 0; i < n; i++) {
    const g = i / n;
    samples[i] *= g;
    samples[samples.length - 1 - i] *= g;
  }
  return samples;
}

export type VoiceStatus = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "error";

/* --- Voice sync: playback timeline + transcript reveal ---
   Sam's transcript chunks arrive in sets, ahead of or behind the
   audio. Showing them on arrival makes text jump in blocks while
   the voice is elsewhere. Instead the panel schedules every audio
   chunk immediately (gapless, small start cushion only) and
   reveals transcript words in proportion to audio actually played
   versus audio received, rate-capped to a speaking pace. */

export const START_CUSHION_SECONDS = 0.07;
export const UNDERRUN_CUSHION_SECONDS = 0.04;

type Segment = { ctxStart: number; audioStart: number; duration: number };

export class PlaybackTimeline {
  private segments: Segment[] = [];
  receivedSeconds = 0;
  private scheduledUntil = 0;

  reset() {
    this.segments = [];
    this.receivedSeconds = 0;
    this.scheduledUntil = 0;
  }

  /** Schedule a chunk of `duration` seconds; returns ctx start time. */
  schedule(duration: number, now: number): number {
    let start: number;
    if (this.scheduledUntil > now) {
      start = this.scheduledUntil; // gapless continuation, no new cushion
    } else if (this.receivedSeconds === 0) {
      start = now + START_CUSHION_SECONDS; // turn start: tiny cushion only
    } else {
      start = now + UNDERRUN_CUSHION_SECONDS; // underrun recovery
    }
    this.segments.push({ ctxStart: start, audioStart: this.receivedSeconds, duration });
    this.receivedSeconds += duration;
    this.scheduledUntil = start + duration;
    return start;
  }

  get endsAt(): number {
    return this.scheduledUntil;
  }

  /** Seconds of Sam's audio the user has actually heard by ctx time `now`. */
  playedSeconds(now: number): number {
    let played = 0;
    for (const s of this.segments) {
      if (now <= s.ctxStart) break;
      played = s.audioStart + Math.min(s.duration, now - s.ctxStart);
    }
    return Math.min(played, this.receivedSeconds);
  }

  get started(): boolean {
    return this.receivedSeconds > 0;
  }
}

export function transcriptWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/**
 * How many transcript words should be visible given played vs
 * received audio. Small lead so a word lands as it is spoken,
 * not after. When the turn is complete and playback has drained,
 * everything shows.
 */
export function targetVisibleWords(
  totalWords: number,
  playedSeconds: number,
  receivedSeconds: number,
  turnComplete: boolean
): number {
  if (totalWords === 0) return 0;
  if (receivedSeconds <= 0) return 0;
  if (turnComplete && playedSeconds >= receivedSeconds - 0.05) return totalWords;
  const fraction = Math.min(1, Math.max(0, (playedSeconds + 0.12) / receivedSeconds));
  return Math.min(totalWords, Math.floor(totalWords * fraction));
}

/** Move displayed word count toward target at a speaking pace. */
export function stepVisibleWords(
  displayed: number,
  target: number,
  elapsedSeconds: number,
  maxWordsPerSecond = 4.5
): number {
  if (target <= displayed) return displayed;
  const step = Math.max(1, Math.floor(maxWordsPerSecond * elapsedSeconds));
  return Math.min(target, displayed + step);
}
