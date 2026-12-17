"use client";

import React, { useEffect, useRef, useState } from "react";

/* Sam's full movement set, exact engine clips, no CSS recreation.
   Kartikey: all movements exactly the same as the engine simulation.
   Engine variants play directly in the circle: idle/connecting,
   waking, working/waiting, making, milestone. Sam's own states use
   the closest engine clip exactly: listening and rest take idle,
   thinking takes working, noticing takes milestone, attentive and
   goodbye take waking. Honest audit: idle, waking and milestone
   crop Sam at the waist and working seats him at a laptop; exact
   movement is the priority. Leaving and returning/waving play the
   real human walk clip: legs striding out, then back in with a
   wave. Speaking swaps closed/open mouth Sam on real recorded
   audio amplitude. No CSS bob, no hover trigger, never random.
   Reduced motion: still Sam, no video. */
export type SamState =
  | "idle" | "connecting" | "waking" | "working" | "waiting"
  | "making" | "milestone" | "listening" | "thinking" | "speaking"
  | "noticing" | "attentive" | "goodbye" | "rest"
  | "leaving" | "away" | "returning" | "waving";

export const SAM_STATES: SamState[] = [
  "idle", "connecting", "waking", "working", "waiting", "making",
  "milestone", "listening", "thinking", "speaking", "noticing",
  "attentive", "goodbye", "rest", "leaving", "away", "returning", "waving",
];

/* Exact engine clip per state. Returning and waving share the walk
   clip so the video never restarts between walk-in and wave. */
const CLIP: Partial<Record<SamState, string>> = {
  idle: "/brand/sam/engine-idle.mp4",
  connecting: "/brand/sam/engine-idle.mp4",
  listening: "/brand/sam/engine-idle.mp4",
  rest: "/brand/sam/engine-idle.mp4",
  waking: "/brand/sam/engine-waking.mp4",
  attentive: "/brand/sam/engine-waking.mp4",
  goodbye: "/brand/sam/engine-waking.mp4",
  working: "/brand/sam/engine-working.mp4",
  waiting: "/brand/sam/engine-working.mp4",
  thinking: "/brand/sam/engine-working.mp4",
  making: "/brand/sam/engine-making.mp4",
  milestone: "/brand/sam/engine-milestone.mp4",
  noticing: "/brand/sam/engine-milestone.mp4",
  leaving: "/brand/sam/walk-away.mp4",
  returning: "/brand/sam/walk-return.mp4",
  waving: "/brand/sam/walk-return.mp4",
};
const LOOP_STATES = new Set<SamState>([
  "idle", "connecting", "listening", "rest",
  "working", "waiting", "thinking",
]);

/* Sam stepped away: plain ivory circle only, nothing inside.
   Kartikey: after he goes there should only be white background.
   One movement layer at a time, always: a clip, or a still plate
   (blink or speaking mouth), or nothing. Never two at once, no
   CSS motion under a clip, no zoom transition between frames.
   Leaving/returning hard-cut straight to the close-up walk frame. */
const POSTER: Record<string, string> = {
  "/brand/sam/engine-idle.mp4": "/brand/sam/poster-engine-idle.jpg",
  "/brand/sam/engine-waking.mp4": "/brand/sam/poster-engine-waking.jpg",
  "/brand/sam/engine-working.mp4": "/brand/sam/poster-engine-working.jpg",
  "/brand/sam/engine-making.mp4": "/brand/sam/poster-engine-making.jpg",
  "/brand/sam/engine-milestone.mp4": "/brand/sam/poster-engine-milestone.jpg",
  "/brand/sam/walk-away.mp4": "/brand/sam/poster-walk-away.jpg",
  "/brand/sam/walk-return.mp4": "/brand/sam/poster-walk-return.jpg",
};
const ONE_SHOT = new Set<SamState>([
  "waking", "making", "milestone", "noticing", "attentive", "goodbye",
]);

export function SamMark({
  size = 40,
  state = "idle",
  label,
  still = false,
}: {
  size?: number;
  state?: SamState;
  label?: string;
  /* Still plate only, for secondary surfaces (drawer) so two Sams
     never move at the same time. */
  still?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [reduced, setReduced] = useState(false);
  const [mouthOpen, setMouthOpen] = useState(false);
  const [blinking, setBlinking] = useState(false);

  const large = size >= 54;
  const effective: SamState = state;
  const clipSrc = CLIP[effective];
  const showClip = large && !reduced && !still && Boolean(clipSrc);
  const startedSrc = useRef<string | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => { mq.removeEventListener?.("change", sync); };
  }, []);

  /* Exact clip playback, one layer only. A state change sharing
     the same clip (returning to waving, idle to listening) never
     restarts it; a fresh one-shot moment on the same clip does.
     Loop states replay after a calm gap, including when the state
     changed during the gap. Hidden marks never play; a mark that
     becomes visible starts then. Hard cuts only, no transitions. */
  const prevState = useRef<SamState>(effective);
  useEffect(() => {
    const prev = prevState.current;
    prevState.current = effective;
    if (!showClip || !clipSrc) { startedSrc.current = null; return; }
    const video = videoRef.current;
    if (!video) return;
    let timer: number | null = null;
    let visible = false;
    const play = () => { if (visible) video.play().catch(() => {}); };
    const replay = () => { video.currentTime = 0; play(); };
    const ended = () => {
      if (LOOP_STATES.has(effective))
        timer = window.setTimeout(replay, effective === "idle" || effective === "rest" ? 3000 : 1200);
    };
    video.addEventListener("ended", ended);
    const freshClip = startedSrc.current !== clipSrc;
    const freshMoment = !freshClip && prev !== effective &&
      ONE_SHOT.has(effective) && effective !== "waving";
    if (freshClip || freshMoment) {
      startedSrc.current = clipSrc;
      video.currentTime = 0;
    }
    const io = new IntersectionObserver((entries) => {
      visible = entries.some((e) => e.isIntersecting && e.intersectionRatio > 0);
      if (!visible) { video.pause(); return; }
      if (video.ended && LOOP_STATES.has(effective)) replay();
      else if (video.paused && !video.ended) play();
    });
    io.observe(video);
    if (video.ended && LOOP_STATES.has(effective)) ended();
    return () => {
      io.disconnect();
      video.removeEventListener("ended", ended);
      if (timer) window.clearTimeout(timer);
      video.pause();
    };
  }, [showClip, clipSrc, effective]);

  /* Speaking mouth: real amplitude events from DoksimApp's analyser
     only, hysteresis handled there. No fallback flap: if no voice
     is playing, the mouth does not move. Speaking shows the still
     plate, never a clip underneath. */
  useEffect(() => {
    if (effective !== "speaking" || reduced) { setMouthOpen(false); return; }
    const onAmp = (e: Event) => {
      setMouthOpen(Boolean((e as CustomEvent).detail?.open));
    };
    window.addEventListener("sam-mouth", onAmp);
    return () => { window.removeEventListener("sam-mouth", onAmp); setMouthOpen(false); };
  }, [effective, reduced]);

  /* Blink: swap to the eyes-closed Sam plate for 170ms every 3.8s,
     only while the still plate is the visible layer. While a clip
     plays there is no blink timer running underneath it, and the
     speaking mouth never shares the frame with a blink. */
  useEffect(() => {
    const preload = new Image();
    preload.src = large ? "/brand/sam-fullbody-blink.jpg" : "/brand/sam-face-blink.jpg";
    if (reduced || showClip || effective === "speaking" ||
        effective === "away") {
      setBlinking(false);
      return;
    }
    if (effective === "rest") { setBlinking(true); return; }
    let closeTimer: number | null = null;
    const cycle = window.setInterval(() => {
      setBlinking(true);
      closeTimer = window.setTimeout(() => setBlinking(false), 170);
    }, 3800);
    return () => {
      window.clearInterval(cycle);
      if (closeTimer) window.clearTimeout(closeTimer);
      setBlinking(false);
    };
  }, [effective, reduced, large, showClip]);

  const figure = large
    ? (effective === "speaking" && mouthOpen
        ? "/brand/sam-fullbody-talking.jpg"
        : blinking
          ? "/brand/sam-fullbody-blink.jpg"
          : "/brand/sam-fullbody-cute.jpg")
    : (effective === "speaking" && mouthOpen
        ? "/brand/sam-face-talking.jpg"
        : blinking
          ? "/brand/sam-face-blink.jpg"
          : "/brand/sam-face-cute.jpg");

  return (
    <span
      className={`sam-mark ${large ? "sam-mark-large" : ""}`}
      data-state={effective}
      data-mouth={effective === "speaking" ? (mouthOpen ? "open" : "closed") : undefined}
      data-blink={blinking ? "closed" : "open"}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ width: size, height: size, borderRadius: "50%" }}
    >
      {effective === "away" ? null : showClip ? (
        <video
          ref={videoRef}
          key={clipSrc}
          src={clipSrc}
          poster={clipSrc ? POSTER[clipSrc] : undefined}
          muted
          playsInline
          preload="auto"
          className={`sam-figure sam-figure-video${effective === "leaving" || effective === "returning" || effective === "waving" ? " sam-figure-closeup" : ""}`}
          aria-hidden="true"
          tabIndex={-1}
        />
      ) : (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={figure}
            alt=""
            width={size}
            height={size}
            draggable={false}
            className="sam-figure"
          />
        </>
      )}
    </span>
  );
}
