"use client";
import { doksimSessionId } from "@/lib/session-id";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { SamMark } from "./SamMark";
import type { PrivacyController } from "@/lib/privacy/use-privacy-controller";
import { useVoiceConsentGate } from "@/lib/privacy/use-voice-consent-gate";
import { VoiceConsentSheet } from "./privacy/VoiceConsentSheet";
import {
  LIVE_INPUT_RATE,
  LIVE_OUTPUT_RATE,
  PlaybackTimeline,
  base64ToBytes,
  bytesToBase64,
  concatFloat,
  floatToPcm16,
  liveSetup,
  mergeTranscriptChunk,
  pcm16ToFloat,
  resampleFloat,
  stepVisibleWords,
  targetVisibleWords,
  transcriptWords,
  type VoiceStatus,
} from "@/lib/live-voice";

/* Talk to Sam, realtime. Mic streams to Gemini Live over the
   constrained WebSocket with a one-use token minted server-side;
   Sam's voice plays back gapless behind a small jitter cushion.
   If the server has no Gemini key, the panel says so plainly.
   No browser text-to-speech, ever. */

type Line = { who: "You" | "Sam"; text: string };

const STATUS_WORD: Record<VoiceStatus, string> = {
  idle: "Ready",
  connecting: "Connecting",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
  error: "Voice stopped",
};

export function SamVoicePanel({
  open,
  onClose,
  onStatus,
  isSignedIn = false,
  privacy,
  executeWithBetaRecovery,
}: {
  open: boolean;
  onClose: () => void;
  onStatus?: (status: VoiceStatus) => void;
  isSignedIn?: boolean;
  privacy?: PrivacyController;
  executeWithBetaRecovery?: (requestFn: () => Promise<Response>) => Promise<Response>;
}) {
  const voiceConsent = useVoiceConsentGate({ isSignedIn, privacy });
  const voiceConsentRef = useRef(voiceConsent);
  voiceConsentRef.current = voiceConsent;
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState("");
  const [lines, setLines] = useState<Line[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inCtxRef = useRef<AudioContext | null>(null);
  const outCtxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const timelineRef = useRef(new PlaybackTimeline());
  const rafRef = useRef<number | null>(null);
  const statusRef = useRef<VoiceStatus>("idle");
  const samTextRef = useRef("");
  const samDisplayedRef = useRef(0);
  const samCompleteRef = useRef(false);
  const samLineOpenRef = useRef(false);
  const lastRevealRef = useRef(0);
  const thinkTimerRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const voiceStartedAtRef = useRef(0);
  const aliveRef = useRef(false);
  const startedRef = useRef(false);
  const mutedRef = useRef(false);
  const openTurnRef = useRef<Line["who"] | null>(null);
  const linesRef = useRef<HTMLDivElement | null>(null);

  const setStatusBoth = useCallback(
    (next: VoiceStatus) => {
      statusRef.current = next;
      setStatus(next);
      onStatus?.(next);
    },
    [onStatus]
  );

  useEffect(() => {
    const el = linesRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [lines]);

  const clearPlayback = useCallback((fade = false) => {
    const ctx = outCtxRef.current;
    const gain = gainRef.current;
    const sources = sourcesRef.current;
    sourcesRef.current = [];
    timelineRef.current.reset();
    if (fade && ctx && gain && sources.length) {
      const t = ctx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.linearRampToValueAtTime(0, t + 0.08);
      window.setTimeout(() => {
        sources.forEach((src) => { try { src.stop(); } catch { /* ended */ } });
        if (gainRef.current) gainRef.current.gain.value = 1;
      }, 90);
    } else {
      sources.forEach((src) => { try { src.stop(); } catch { /* ended */ } });
    }
    window.dispatchEvent(new CustomEvent("sam-mouth", { detail: { open: false } }));
  }, []);

  const finalizeSamLine = useCallback((showAll: boolean) => {
    if (samLineOpenRef.current && samTextRef.current) {
      const words = transcriptWords(samTextRef.current);
      const text = showAll
        ? samTextRef.current
        : words.slice(0, Math.max(1, samDisplayedRef.current)).join(" ");
      setLines((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.who === "Sam") return [...prev.slice(0, -1), { who: "Sam", text }];
        return prev;
      });
    }
    samTextRef.current = "";
    samDisplayedRef.current = 0;
    samCompleteRef.current = false;
    samLineOpenRef.current = false;
  }, []);

  const stop = useCallback(() => {
    aliveRef.current = false;
    startedRef.current = false;
    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (thinkTimerRef.current !== null) window.clearTimeout(thinkTimerRef.current);
    thinkTimerRef.current = null;
    if (heartbeatTimerRef.current !== null) window.clearInterval(heartbeatTimerRef.current);
    heartbeatTimerRef.current = null;
    voiceStartedAtRef.current = 0;
    try { wsRef.current?.close(); } catch { /* already closed */ }
    wsRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    void inCtxRef.current?.close().catch(() => {});
    inCtxRef.current = null;
    clearPlayback();
    void outCtxRef.current?.close().catch(() => {});
    outCtxRef.current = null;
    gainRef.current = null;
    analyserRef.current = null;
    samTextRef.current = "";
    samDisplayedRef.current = 0;
    samCompleteRef.current = false;
    samLineOpenRef.current = false;
    mutedRef.current = false;
    setMuted(false);
    setStatusBoth("idle");
  }, [clearPlayback, setStatusBoth]);

  /* P0.2 voice metering: heartbeat every 30s while Live is open.
     Server caps daily/session voice seconds and the runtime kill
     switch; a 429/503 here ends the session cleanly. */
  const startHeartbeat = useCallback(() => {
    if (heartbeatTimerRef.current !== null) window.clearInterval(heartbeatTimerRef.current);
    voiceStartedAtRef.current = Date.now();
    heartbeatTimerRef.current = window.setInterval(() => {
      if (!aliveRef.current) return;
      const elapsedSeconds = Math.floor((Date.now() - voiceStartedAtRef.current) / 1000);
      void fetch("/api/voice/heartbeat", {
        method: "POST",
        headers: { "content-type": "application/json", "x-doksim-session": doksimSessionId() },
        body: JSON.stringify({ elapsedSeconds }),
      })
        .then(async (res) => {
          const data = (await res.json().catch(() => ({}))) as {
            continue?: boolean;
            message?: string;
          };
          if (!aliveRef.current) return;
          if (!res.ok || data.continue === false) {
            setError(data.message || "Voice time for today is used up. Typing still works.");
            stop();
            setStatusBoth("error");
          }
        })
        .catch(() => {
          /* Transient network blip: next heartbeat retries; server
             quota still bounds total voice spend. */
        });
    }, 30_000);
  }, [setStatusBoth, stop]);

  const addLine = useCallback((who: Line["who"], text: string) => {
    if (!text.trim()) return;
    const append = openTurnRef.current === who;
    openTurnRef.current = who;
    setLines((prev) => {
      const last = prev[prev.length - 1];
      if (append && last && last.who === who) {
        return [...prev.slice(0, -1), { who, text: mergeTranscriptChunk(last.text, text) }];
      }
      return [...prev.slice(-29), { who, text: mergeTranscriptChunk("", text) }];
    });
  }, []);

  /* Schedule each chunk the moment it arrives: gapless, no block
     buffering, no per-block fades eating the line. The timeline
     knows how much Sam the user has actually heard, and the
     transcript reveal follows that, word by word. */
  const play = useCallback((b64: string) => {
    const ctx = outCtxRef.current;
    const gain = gainRef.current;
    if (!ctx || !gain) return;
    const bytes = base64ToBytes(b64);
    const usable = bytes.byteLength - (bytes.byteLength % 2);
    if (usable <= 4) return;
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, usable / 2);
    const floats = pcm16ToFloat(pcm);
    const buf = ctx.createBuffer(1, floats.length, LIVE_OUTPUT_RATE);
    buf.copyToChannel(floats, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(gain);
    const at = timelineRef.current.schedule(buf.duration, ctx.currentTime);
    src.start(at);
    sourcesRef.current.push(src);
    src.onended = () => {
      sourcesRef.current = sourcesRef.current.filter((x) => x !== src);
    };
  }, []);

  const revealLoop = useCallback(() => {
    if (!aliveRef.current) return;
    rafRef.current = window.requestAnimationFrame(revealLoop);
    const ctx = outCtxRef.current;
    if (!ctx) return;
    const now = ctx.currentTime;
    const tl = timelineRef.current;
    const played = tl.playedSeconds(now);
    const speaking = tl.started && now < tl.endsAt && played > 0;
    if (speaking && statusRef.current !== "speaking") setStatusBoth("speaking");

    /* Mouth from the analyser: what is audible right now. */
    const analyser = analyserRef.current;
    if (analyser && speaking) {
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (let i = 0; i < data.length; i += 16) peak = Math.max(peak, Math.abs(data[i] - 128) / 128);
      window.dispatchEvent(new CustomEvent("sam-mouth", { detail: { open: peak > 0.045 } }));
    }

    /* Transcript words follow played audio, rate-capped. */
    if (samTextRef.current) {
      const words = transcriptWords(samTextRef.current);
      const target = targetVisibleWords(words.length, played, tl.receivedSeconds, samCompleteRef.current);
      const tNow = performance.now();
      const elapsed = lastRevealRef.current ? (tNow - lastRevealRef.current) / 1000 : 0.016;
      lastRevealRef.current = tNow;
      const next = stepVisibleWords(samDisplayedRef.current, target, elapsed);
      if (next !== samDisplayedRef.current && next > 0) {
        samDisplayedRef.current = next;
        const text = words.slice(0, next).join(" ");
        setLines((prev) => {
          const last = prev[prev.length - 1];
          if (samLineOpenRef.current && last && last.who === "Sam") {
            return [...prev.slice(0, -1), { who: "Sam", text }];
          }
          samLineOpenRef.current = true;
          return [...prev.slice(-29), { who: "Sam", text }];
        });
      }
    }

    /* Turn drained: finish the line, back to listening. */
    if (samCompleteRef.current && tl.started && now >= tl.endsAt) {
      finalizeSamLine(true);
      timelineRef.current.reset();
      window.dispatchEvent(new CustomEvent("sam-mouth", { detail: { open: false } }));
      if (aliveRef.current && statusRef.current === "speaking") setStatusBoth("listening");
    }
  }, [finalizeSamLine, setStatusBoth]);

  const startMic = useCallback(async (ws: WebSocket, stream: MediaStream) => {
    const ctx = new AudioContext();
    inCtxRef.current = ctx;
    await ctx.resume().catch(() => {});
    const src = ctx.createMediaStreamSource(stream);
    const code =
      "class P extends AudioWorkletProcessor{process(i){const c=i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('pcm',P)";
    const url = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const node = new AudioWorkletNode(ctx, "pcm");
    let batch: Float32Array[] = [];
    let batchSamples = 0;
    node.port.onmessage = (e) => {
      if (ws.readyState !== WebSocket.OPEN || mutedRef.current) return;
      /* Echo guard: while Sam is audible, quiet mic energy is his
         own voice coming back through the speakers. Sending it
         makes the server think the user interrupted and cuts Sam
         mid-line. Only a clearly louder voice barges in. */
      const out = outCtxRef.current;
      const tl = timelineRef.current;
      if (out && tl.started && out.currentTime < tl.endsAt) {
        const raw = e.data as Float32Array;
        let sum = 0;
        for (let i = 0; i < raw.length; i += 4) sum += raw[i] * raw[i];
        const rms = Math.sqrt(sum / Math.max(1, raw.length / 4));
        if (rms < 0.06) return;
      }
      const resampled = resampleFloat(e.data as Float32Array, ctx.sampleRate, LIVE_INPUT_RATE);
      batch.push(resampled);
      batchSamples += resampled.length;
      if (batchSamples < 320) return;
      const pcm = floatToPcm16(concatFloat(batch));
      batch = [];
      batchSamples = 0;
      ws.send(
        JSON.stringify({
          realtimeInput: {
            audio: { data: bytesToBase64(new Uint8Array(pcm.buffer)), mimeType: "audio/pcm;rate=16000" },
          },
        })
      );
    };
    src.connect(node);
  }, []);

  const start = useCallback(async () => {
    if (startedRef.current) return;
    startedRef.current = true;
    setError("");
    setLines([]);
    openTurnRef.current = null;
    setStatusBoth("connecting");
    aliveRef.current = true;
    try {
      const consentOk = await voiceConsentRef.current.ensureVoiceConsent();
      if (!consentOk) {
        aliveRef.current = false;
        startedRef.current = false;
        setError("Live voice needs your voice permission first. Nothing was recorded or sent.");
        setStatusBoth("idle");
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone needs a secure page. Open Doksim over HTTPS, then try again.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;
      const mintCall = () => fetch("/api/voice-session", { method: "POST", headers: { "content-type": "application/json", "x-doksim-session": doksimSessionId() }, body: "{}" });
      const betaMintCall = executeWithBetaRecovery
        ? () => executeWithBetaRecovery(mintCall)
        : mintCall;
      const res = await voiceConsentRef.current.mintVoiceTokenWithConsent(betaMintCall);
      if (!res) {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        aliveRef.current = false;
        startedRef.current = false;
        setError("Live voice needs your voice permission first. Nothing was recorded or sent.");
        setStatusBoth("idle");
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        ready?: boolean;
        token?: string;
        model?: string;
        voiceName?: string;
        wsUrl?: string;
        message?: string;
      };
      if (!res.ok || !data.ready || !data.token || !data.model || !data.wsUrl) {
        throw new Error(data.message || "Sam's voice is not wired yet, and he will not fake it.");
      }

      let outCtx: AudioContext;
      try {
        outCtx = new AudioContext({ latencyHint: "interactive", sampleRate: LIVE_OUTPUT_RATE });
      } catch {
        outCtx = new AudioContext({ latencyHint: "interactive" });
      }
      outCtxRef.current = outCtx;
      await outCtx.resume().catch(() => {});
      const gain = outCtx.createGain();
      gain.gain.value = 1;
      const analyser = outCtx.createAnalyser();
      analyser.fftSize = 512;
      gain.connect(analyser);
      analyser.connect(outCtx.destination);
      gainRef.current = gain;
      analyserRef.current = analyser;
      timelineRef.current.reset();
      lastRevealRef.current = 0;
      rafRef.current = window.requestAnimationFrame(revealLoop);

      const ws = new WebSocket(`${data.wsUrl}?access_token=${encodeURIComponent(data.token)}`);
      wsRef.current = ws;
      ws.onopen = () => {
        ws.send(JSON.stringify({ setup: liveSetup(data.model!, data.voiceName || "Charon") }));
      };
      ws.onmessage = async (ev) => {
        try {
          const msg = JSON.parse(typeof ev.data === "string" ? ev.data : await (ev.data as Blob).text());
          if (msg.setupComplete) {
            setStatusBoth("listening");
            startHeartbeat();
            await startMic(ws, stream);
          }
          const sc = msg.serverContent;
          if (!sc) return;
          if (sc.inputTranscription?.text) {
            if (samTextRef.current && !samCompleteRef.current) finalizeSamLine(false);
            addLine("You", sc.inputTranscription.text);
            if (thinkTimerRef.current !== null) window.clearTimeout(thinkTimerRef.current);
            thinkTimerRef.current = window.setTimeout(() => {
              if (aliveRef.current) setStatus((s) => (s === "speaking" ? s : "thinking"));
            }, 900);
          }
          for (const part of sc.modelTurn?.parts || []) {
            if (part.inlineData?.data) play(part.inlineData.data);
          }
          if (sc.outputTranscription?.text) {
            if (thinkTimerRef.current !== null) window.clearTimeout(thinkTimerRef.current);
            /* Buffer only. The reveal loop shows words as the
               matching audio is heard, not in arrival sets. */
            samTextRef.current = mergeTranscriptChunk(samTextRef.current, sc.outputTranscription.text);
          }
          if (sc.turnComplete || sc.generationComplete) {
            openTurnRef.current = null;
            samCompleteRef.current = true;
            if (!timelineRef.current.started) finalizeSamLine(true);
          }
          if (sc.interrupted) {
            openTurnRef.current = null;
            finalizeSamLine(false);
            clearPlayback(true);
            if (aliveRef.current) setStatusBoth("listening");
          }
        } catch { /* ignore malformed frame */ }
      };
      ws.onerror = () => {
        if (aliveRef.current) {
          setError("Sam's voice connection failed. Check the server Gemini key and Live model access.");
          setStatusBoth("error");
        }
      };
      ws.onclose = (e) => {
        if (aliveRef.current && e.code !== 1000) {
          setError(`Sam's voice closed (${e.code}). ${e.reason || "Token or model access may have failed."}`);
          setStatusBoth("error");
          aliveRef.current = false;
          startedRef.current = false;
        }
      };
    } catch (e) {
      aliveRef.current = false;
      startedRef.current = false;
      const name = e instanceof DOMException ? e.name : "";
      setError(
        name === "NotAllowedError"
          ? "Microphone permission is off. Allow the mic for this site in your browser, then try again."
          : name === "NotFoundError"
            ? "No microphone found on this device. Connect one, then try again."
            : e instanceof Error
              ? e.message
              : "Sam's voice could not start."
      );
      setStatusBoth("error");
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, [addLine, clearPlayback, finalizeSamLine, play, revealLoop, setStatusBoth, startHeartbeat, startMic]);

  useEffect(() => {
    if (!open) {
      stop();
      return;
    }
    void start();
  }, [open, start, stop]);

  useEffect(() => () => stop(), [stop]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        stop();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, stop]);

  if (!open) return null;

  const samState =
    status === "speaking" ? "speaking"
    : status === "thinking" ? "thinking"
    : status === "connecting" ? "attentive"
    : "listening";

  return (
    <div className="voice-panel" role="dialog" aria-modal="true" aria-label="Talk to Sam by voice">
      <div className="voice-panel-card scene-enter">
        <div className="flex items-center gap-2">
          <p className="eyebrow">Talk to Sam</p>
          <span className="status-pill ml-auto" role="status" aria-live="polite">
            {muted && status !== "speaking" && status !== "error" ? "Muted" : STATUS_WORD[status]}
          </span>
        </div>
        <div className="flex flex-col items-center text-center pt-4">
          <SamMark size={132} state={samState} label="Sam Bennett, talking with you" />
          <p className="font-serif font-semibold text-[20px] leading-tight mt-3">Sam Bennett</p>
          <p className="text-[13px] text-ink-secondary mt-1 max-w-[340px]">
            {status === "connecting" && "One moment. Sam is coming to the chair."}
            {status === "listening" && "Speak naturally. Interrupt him anytime."}
            {status === "thinking" && "He heard you. Thinking."}
            {status === "speaking" && "Sam is speaking. Talk over him to interrupt."}
            {status === "idle" && "Real voice only. No robot reading his lines."}
            {status === "error" && "Voice could not start."}
          </p>
        </div>

        {error ? (
          <div className="mt-4 border border-hairline bg-paper rounded-[20px] px-4 py-3">
            <p className="text-[13.5px] leading-relaxed" role="alert">{error}</p>
            <button type="button" className="btn-secondary !py-2 !px-4 !text-[13px] mt-3" onClick={() => void start()}>
              Try again
            </button>
          </div>
        ) : (
          <div ref={linesRef} aria-label="Voice transcript" className="voice-lines mt-4">
            {lines.length ? (
              lines.map((line, i) => (
                <p key={i} className={line.who === "Sam" ? "sam-reply !text-[15px]" : "text-[13.5px] text-ink-secondary leading-relaxed"}>
                  <span className="journal-margin mr-2">{line.who}</span>
                  {line.text}
                </p>
              ))
            ) : (
              <p className="text-[13px] text-ink-muted text-center">Your words and Sam&apos;s will appear here as you talk.</p>
            )}
          </div>
        )}

        <div className="flex items-center justify-center gap-2 mt-4">
          <button
            type="button"
            className="btn-secondary !py-2.5 !px-5 !text-[13.5px]"
            aria-pressed={muted}
            onClick={() => {
              setMuted((m) => {
                mutedRef.current = !m;
                streamRef.current?.getAudioTracks().forEach((t) => { t.enabled = m; });
                return !m;
              });
            }}
          >
            {muted ? "Unmute" : "Mute"}
          </button>
          <button
            type="button"
            className="btn-primary !py-2.5 !px-5 !text-[13.5px]"
            onClick={() => {
              stop();
              onClose();
            }}
          >
            End
          </button>
        </div>
        {voiceConsent.declinedNotice && (
          <div className="mt-3 rounded-[20px] border border-hairline bg-paper p-3 text-[12.5px] text-ink-secondary">
            Live voice needs your voice permission first.{" "}
            <button type="button" onClick={voiceConsent.openSheet} className="font-semibold text-accent underline">Review voice permission</button>
          </div>
        )}
        <p className="composer-privacy">Live voice · Mic streams only while this panel is open</p>
        <VoiceConsentSheet open={voiceConsent.sheetOpen} onGranted={voiceConsent.handleGranted} onDeclined={voiceConsent.handleDeclined} />
      </div>
    </div>
  );
}
