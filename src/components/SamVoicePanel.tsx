"use client";
import { doksimSessionId } from "@/lib/session-id";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { SamMark } from "./SamMark";
import {
  AUDIO_BLOCK_SAMPLES,
  LIVE_INPUT_RATE,
  LIVE_OUTPUT_RATE,
  applyEdgeFades,
  base64ToBytes,
  bytesToBase64,
  concatFloat,
  floatToPcm16,
  liveSetup,
  mergeTranscriptChunk,
  nextAudioStart,
  pcm16ToFloat,
  resampleFloat,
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
}: {
  open: boolean;
  onClose: () => void;
  onStatus?: (status: VoiceStatus) => void;
}) {
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState("");
  const [lines, setLines] = useState<Line[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inCtxRef = useRef<AudioContext | null>(null);
  const outCtxRef = useRef<AudioContext | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const nextTimeRef = useRef(0);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const pendingRef = useRef<Float32Array[]>([]);
  const pendingSamplesRef = useRef(0);
  const flushTimerRef = useRef<number | null>(null);
  const thinkTimerRef = useRef<number | null>(null);
  const aliveRef = useRef(false);
  const startedRef = useRef(false);
  const mutedRef = useRef(false);
  const openTurnRef = useRef<Line["who"] | null>(null);
  const linesRef = useRef<HTMLDivElement | null>(null);

  const setStatusBoth = useCallback(
    (next: VoiceStatus) => {
      setStatus(next);
      onStatus?.(next);
    },
    [onStatus]
  );

  useEffect(() => {
    const el = linesRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [lines]);

  const clearPlayback = useCallback(() => {
    pendingRef.current = [];
    pendingSamplesRef.current = 0;
    sourcesRef.current.forEach((s) => {
      try { s.stop(); } catch { /* already ended */ }
    });
    sourcesRef.current = [];
    nextTimeRef.current = 0;
    window.dispatchEvent(new CustomEvent("sam-mouth", { detail: { open: false } }));
  }, []);

  const stop = useCallback(() => {
    aliveRef.current = false;
    startedRef.current = false;
    if (flushTimerRef.current !== null) window.clearInterval(flushTimerRef.current);
    if (thinkTimerRef.current !== null) window.clearTimeout(thinkTimerRef.current);
    flushTimerRef.current = null;
    thinkTimerRef.current = null;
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
    mutedRef.current = false;
    setMuted(false);
    setStatusBoth("idle");
  }, [clearPlayback, setStatusBoth]);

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

  const flushAudio = useCallback(
    (force = false) => {
      const ctx = outCtxRef.current;
      const gain = gainRef.current;
      if (!ctx || !gain || pendingSamplesRef.current === 0) return;
      const queuedAhead = nextTimeRef.current - ctx.currentTime;
      if (!force && pendingSamplesRef.current < AUDIO_BLOCK_SAMPLES && queuedAhead > 0.1) return;
      const samples = applyEdgeFades(concatFloat(pendingRef.current));
      pendingRef.current = [];
      pendingSamplesRef.current = 0;
      if (!samples.length) return;
      /* Mouth follows real voice amplitude, hysteresis via peak. */
      let peak = 0;
      for (let i = 0; i < samples.length; i += 24) peak = Math.max(peak, Math.abs(samples[i]));
      window.dispatchEvent(new CustomEvent("sam-mouth", { detail: { open: peak > 0.045 } }));
      const buf = ctx.createBuffer(1, samples.length, LIVE_OUTPUT_RATE);
      buf.copyToChannel(samples, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(gain);
      const at = nextAudioStart(ctx.currentTime, nextTimeRef.current);
      src.start(at);
      nextTimeRef.current = at + buf.duration;
      sourcesRef.current.push(src);
      setStatusBoth("speaking");
      src.onended = () => {
        sourcesRef.current = sourcesRef.current.filter((s) => s !== src);
        if (aliveRef.current && sourcesRef.current.length === 0 && pendingSamplesRef.current === 0) {
          window.dispatchEvent(new CustomEvent("sam-mouth", { detail: { open: false } }));
          setStatusBoth("listening");
        }
      };
    },
    [setStatusBoth]
  );

  const play = useCallback(
    (b64: string) => {
      const bytes = base64ToBytes(b64);
      const usable = bytes.byteLength - (bytes.byteLength % 2);
      if (usable <= 4) return;
      const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, usable / 2);
      const floats = pcm16ToFloat(pcm);
      pendingRef.current.push(floats);
      pendingSamplesRef.current += floats.length;
      flushAudio(false);
    },
    [flushAudio]
  );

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
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone needs a secure page. Open Doksim over HTTPS, then try again.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;
      const res = await fetch("/api/voice-session", { method: "POST", headers: { "x-doksim-session": doksimSessionId() } });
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

      const outCtx = new AudioContext();
      outCtxRef.current = outCtx;
      await outCtx.resume().catch(() => {});
      const gain = outCtx.createGain();
      gain.gain.value = 1;
      gain.connect(outCtx.destination);
      gainRef.current = gain;
      nextTimeRef.current = 0;
      pendingRef.current = [];
      pendingSamplesRef.current = 0;
      flushTimerRef.current = window.setInterval(() => flushAudio(false), 25);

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
            await startMic(ws, stream);
          }
          const sc = msg.serverContent;
          if (!sc) return;
          if (sc.inputTranscription?.text) {
            addLine("You", sc.inputTranscription.text);
            if (thinkTimerRef.current !== null) window.clearTimeout(thinkTimerRef.current);
            thinkTimerRef.current = window.setTimeout(() => {
              if (aliveRef.current) setStatus((s) => (s === "speaking" ? s : "thinking"));
            }, 900);
          }
          if (sc.outputTranscription?.text) {
            if (thinkTimerRef.current !== null) window.clearTimeout(thinkTimerRef.current);
            addLine("Sam", sc.outputTranscription.text);
          }
          for (const part of sc.modelTurn?.parts || []) {
            if (part.inlineData?.data) play(part.inlineData.data);
          }
          if (sc.turnComplete || sc.generationComplete) {
            openTurnRef.current = null;
            flushAudio(true);
          }
          if (sc.interrupted) {
            openTurnRef.current = null;
            clearPlayback();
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
  }, [addLine, clearPlayback, flushAudio, play, setStatusBoth, startMic]);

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
                <p key={i} className={line.who === "Sam" ? "font-serif text-[15px] leading-relaxed" : "text-[13.5px] text-ink-secondary leading-relaxed"}>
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
        <p className="composer-privacy">Live voice · Mic streams only while this panel is open</p>
      </div>
    </div>
  );
}
