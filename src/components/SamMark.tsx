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
   Reduced motion: still Sam, no video.

   Playback watchdog (stuck-avatar fix): a visible clip that is
   paused, stalled, waiting or errored never sits frozen. Paused
   clips replay, frozen clips seek-nudge then reload, an error
   falls back to the still plate and retries once, and a one-shot
   movement that still cannot play advances its state instead of
   holding a dead frame. Clip changes crossfade with a smooth
   zoom (Kartikey confirmed smooth zoom, not a cut): the outgoing
   frame holds still, scales up and fades while the incoming
   close-up zooms in beneath it, 750ms ease, one moving Sam.
   Returning/waving share one continuous walk clip; when the wave
   ends Sam zooms smoothly into the listening close-up. Reduced
   motion keeps the plain cut/still. */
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
const ONE_SHOT = new Set<SamState>([
  "waking", "making", "milestone", "noticing", "attentive", "goodbye",
  "leaving", "returning", "waving",
]);

/* Sam stepped away: plain ivory circle only, nothing inside.
   Kartikey: after he goes there should only be white background.
   One moving Sam at a time, always: during the 750ms zoom the
   outgoing layer is a paused held frame fading out, never a
   second movement. Posters are the exact first frame of each
   clip, so a movement never flashes a differently-framed Sam. */
const POSTER: Record<string, string> = {
  "/brand/sam/engine-idle.mp4": "/brand/sam/poster-engine-idle.jpg",
  "/brand/sam/engine-waking.mp4": "/brand/sam/poster-engine-waking.jpg",
  "/brand/sam/engine-working.mp4": "/brand/sam/poster-engine-working.jpg",
  "/brand/sam/engine-making.mp4": "/brand/sam/poster-engine-making.jpg",
  "/brand/sam/engine-milestone.mp4": "/brand/sam/poster-engine-milestone.jpg",
  "/brand/sam/walk-away.mp4": "/brand/sam/poster-walk-away.jpg",
  "/brand/sam/walk-return.mp4": "/brand/sam/poster-walk-return.jpg",
};

/* Preload the clip a zoom transition is about to need, so it lands
   on a playing movement, not a poster. Once per clip per page. */
const preloaded = new Set<string>();
function preloadClip(src: string) {
  if (typeof document === "undefined" || preloaded.has(src)) return;
  preloaded.add(src);
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "video";
  link.href = src;
  document.head.appendChild(link);
}

type Playback = "playing" | "paused" | "stalled" | "ended" | "hidden" | "fallback" | "still";

export function SamMark({
  size = 40,
  state = "idle",
  label,
  still = false,
  onPlaybackStuck,
}: {
  size?: number;
  state?: SamState;
  label?: string;
  /* Still plate only, for secondary surfaces (drawer) so two Sams
     never move at the same time. */
  still?: boolean;
  /* A one-shot movement that cannot play even after recovery
     advances through here instead of holding a frozen frame. */
  onPlaybackStuck?: (state: SamState) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [reduced, setReduced] = useState(false);
  const [mouthOpen, setMouthOpen] = useState(false);
  const [blinking, setBlinking] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [playback, setPlayback] = useState<Playback>("still");
  /* Smooth zoom layer: the outgoing clip held as a paused frame
     while the incoming clip zooms in. Cleared after 800ms. */
  /* Never-blank circle: the walk-return poster's first frame is
     empty ivory (Sam has not walked in yet), which live read as a
     blank medallion during Coming back. A still cute-Sam plate
     sits under every clip and the clip only fades in once Sam is
     actually visible in frame (walk-return needs ~0.85s for him
     to enter). Avatar unchanged, same Sam throughout. */
  const [clipVisible, setClipVisible] = useState(false);
  const [outgoing, setOutgoing] = useState<{ src: string; at: number; key: number } | null>(null);
  const [zoomKey, setZoomKey] = useState(0);
  const outgoingRef = useRef<HTMLVideoElement | null>(null);
  const savedTime = useRef<Record<string, number>>({});
  const zoomTimer = useRef<number | null>(null);

  const large = size >= 54;
  const effective: SamState = state;
  const clipSrc = CLIP[effective];
  const showClip = large && !reduced && !still && Boolean(clipSrc);

  const stateRef = useRef(effective);
  stateRef.current = effective;
  const stuckRef = useRef(onPlaybackStuck);
  stuckRef.current = onPlaybackStuck;
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;

  /* Detect a clip change during render so the outgoing frame is
     present in the same paint as the incoming clip: no cut flash.
     Away to returning zooms in from the plain ivory circle. */
  const renderedClip = useRef<string | undefined>(undefined);
  const clipSeen = useRef(false);
  if (large && !still && clipSeen.current && renderedClip.current !== clipSrc) {
    const prevClip = renderedClip.current;
    renderedClip.current = clipSrc;
    if (!reduced && clipSrc) {
      if (prevClip) {
        setOutgoing({ src: prevClip, at: savedTime.current[prevClip] || 0, key: Date.now() });
      }
      setZoomKey((k) => k + 1);
    }
  } else {
    renderedClip.current = clipSrc;
    clipSeen.current = true;
  }
  useEffect(() => {
    if (!outgoing && zoomKey === 0) return;
    if (zoomTimer.current) window.clearTimeout(zoomTimer.current);
    zoomTimer.current = window.setTimeout(() => {
      zoomTimer.current = null;
      setOutgoing(null);
    }, 820);
    return () => {
      if (zoomTimer.current) { window.clearTimeout(zoomTimer.current); zoomTimer.current = null; }
    };
  }, [outgoing, zoomKey]);
  /* Hold the outgoing frame at the exact moment Sam left it. */
  useEffect(() => {
    const v = outgoingRef.current;
    if (!v || !outgoing) return;
    v.muted = true;
    const hold = () => {
      const dur = Number.isFinite(v.duration) ? v.duration : 0;
      try { v.currentTime = dur ? Math.min(outgoing.at, Math.max(0, dur - 0.05)) : outgoing.at; } catch { /* poster shows */ }
      v.pause();
    };
    if (v.readyState >= 1) hold();
    else v.addEventListener("loadedmetadata", hold, { once: true });
  }, [outgoing]);

  /* Watchdog bookkeeping, all refs so timers survive state changes
     that share a clip (idle to listening, returning to waving). */
  const visibleRef = useRef(false);
  const startedSrc = useRef<string | null>(null);
  const lastProgressAt = useRef(0);
  const lastTime = useRef(0);
  const lastPlayAttempt = useRef(0);
  const pausedSince = useRef(0);
  const endedAt = useRef(0);
  const gapUntil = useRef(0);
  const recoveryCount = useRef(0);
  const errorRetryUsed = useRef(false);
  const advanceSentFor = useRef<SamState | null>(null);
  const loopTimer = useRef<number | null>(null);
  const retryTimer = useRef<number | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => { mq.removeEventListener?.("change", sync); };
  }, []);

  /* A new clip starts behind the still plate until Sam is in
     frame; same-clip state changes (returning to waving, idle to
     listening) never re-hide him. */
  useEffect(() => { setClipVisible(false); }, [clipSrc]);

  /* Warm the next zoom: away warms the walk back, the walk
     warms idle so the wave zooms smoothly into listening, idle
     warms the walk out. */
  useEffect(() => {
    if (!large || reduced || still) return;
    if (effective === "away") preloadClip("/brand/sam/walk-return.mp4");
    else if (effective === "returning" || effective === "waving" || effective === "leaving")
      preloadClip("/brand/sam/engine-idle.mp4");
    else if (effective === "idle" || effective === "listening")
      preloadClip("/brand/sam/walk-away.mp4");
  }, [effective, large, reduced, still]);

  const advanceOnce = (forState: SamState) => {
    if (advanceSentFor.current === forState) return;
    advanceSentFor.current = forState;
    stuckRef.current?.(forState);
  };

  /* State transitions on a shared clip. This effect never pauses
     the video in cleanup: pausing on every state change used to
     interrupt play() and, with the rejection swallowed and no
     retry, leave Sam frozen. A fresh one-shot moment restarts its
     clip; returning to waving never does. */
  const prevState = useRef<SamState>(effective);
  useEffect(() => {
    const prev = prevState.current;
    prevState.current = effective;
    if (prev === effective) return;
    advanceSentFor.current = null;
    recoveryCount.current = 0;
    pausedSince.current = 0;
    if (fallbackRef.current) {
      /* A new state earns a fresh try at its clip. */
      errorRetryUsed.current = false;
      setFallback(false);
      setRetryNonce((n) => n + 1);
      return;
    }
    const video = videoRef.current;
    if (!showClip || !clipSrc || !video) return;
    const sameClip = CLIP[prev] === clipSrc;
    if (sameClip && ONE_SHOT.has(effective) && effective !== "waving") {
      gapUntil.current = 0;
      endedAt.current = 0;
      try { video.currentTime = 0; } catch { /* metadata not ready; watchdog replays */ }
      lastProgressAt.current = Date.now();
      if (visibleRef.current && document.visibilityState === "visible")
        video.play().catch(() => { /* watchdog retries */ });
    } else if (video.ended && LOOP_STATES.has(effective)) {
      /* State changed during the calm gap: replay when the gap
         ends, never lose the replay to a cleared timer. */
      const wait = Math.max(0, gapUntil.current - Date.now());
      if (loopTimer.current) window.clearTimeout(loopTimer.current);
      loopTimer.current = window.setTimeout(() => {
        loopTimer.current = null;
        const v = videoRef.current;
        if (!v || !LOOP_STATES.has(stateRef.current)) return;
        if (!visibleRef.current || document.visibilityState !== "visible") return;
        try { v.currentTime = 0; } catch { /* watchdog */ }
        v.play().catch(() => { /* watchdog retries */ });
      }, wait);
    }
  }, [effective, showClip, clipSrc]);

  /* Exact clip playback, one layer only, with watchdog recovery.
     Keyed by clip, not state, so state changes sharing a clip
     never tear playback down. Hidden marks pause; visible marks
     (re)start. Zoom crossfade handled by the layer state below. */
  useEffect(() => {
    if (!showClip || !clipSrc || fallback) {
      if (!showClip) setPlayback("still");
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    video.muted = true;
    video.defaultMuted = true;

    const isVisible = () =>
      visibleRef.current && document.visibilityState === "visible";
    const expectedPlaying = () => {
      const s = stateRef.current;
      if (video.ended) return false;
      if (LOOP_STATES.has(s)) return Date.now() >= gapUntil.current;
      return ONE_SHOT.has(s);
    };
    const play = () => {
      if (!isVisible() || fallbackRef.current) return;
      if (video.ended && LOOP_STATES.has(stateRef.current) && Date.now() < gapUntil.current) return;
      lastPlayAttempt.current = Date.now();
      const p = video.play();
      if (p) p.catch(() => {
        /* Autoplay refusal or an interrupted play: the watchdog
           retries while visible, and the next tap or keypress
           retries immediately. Never swallow and freeze. */
        setPlayback("paused");
      });
    };
    const replay = () => {
      gapUntil.current = 0;
      endedAt.current = 0;
      try { video.currentTime = 0; } catch { /* watchdog */ }
      lastTime.current = 0;
      lastProgressAt.current = Date.now();
      play();
    };
    const scheduleLoopReplay = () => {
      const s = stateRef.current;
      const gap = 0; /* continuous loop, no calm gap to strand on */
      gapUntil.current = Date.now() + gap;
      if (loopTimer.current) window.clearTimeout(loopTimer.current);
      loopTimer.current = window.setTimeout(() => {
        loopTimer.current = null;
        if (!LOOP_STATES.has(stateRef.current)) return;
        if (!isVisible()) return; /* visibility return replays */
        replay();
      }, gap);
    };

    const markVisibleIfInFrame = () => {
      const need = clipSrc === "/brand/sam/walk-return.mp4" ? 0.85 : 0.05;
      if (video.currentTime >= need) setClipVisible(true);
    };
    const onPlaying = () => {
      setPlayback("playing");
      pausedSince.current = 0;
      lastProgressAt.current = Date.now();
      lastTime.current = video.currentTime;
      markVisibleIfInFrame();
    };
    const onTimeUpdate = () => {
      /* Arrival wake plays the waking clip's first stretch only.
         The clip stretches a second time near 3.5s; live that
         read as Sam waking up twice. Advance to idle before it,
         even if the parent settle timer is throttled. */
      if (stateRef.current === "waking" && video.currentTime >= 2.65) {
        advanceOnce("waking");
      }
      markVisibleIfInFrame();
      if (Math.abs(video.currentTime - lastTime.current) > 0.01) {
        lastTime.current = video.currentTime;
        lastProgressAt.current = Date.now();
        recoveryCount.current = 0;
        if (clipSrc) savedTime.current[clipSrc] = video.currentTime;
      }
    };
    const onWaiting = () => { setPlayback("stalled"); };
    const onPause = () => {
      if (!video.ended && isVisible() && expectedPlaying()) {
        if (!pausedSince.current) pausedSince.current = Date.now();
        setPlayback("paused");
      }
    };
    const onEnded = () => {
      endedAt.current = Date.now();
      setPlayback("ended");
      if (LOOP_STATES.has(stateRef.current)) scheduleLoopReplay();
    };
    const onError = () => {
      /* Still plate first, one retry, then advance a one-shot
         rather than freeze. A loop state stays on the still
         plate until its state or clip changes. */
      setPlayback("fallback");
      setFallback(true);
      if (!errorRetryUsed.current) {
        errorRetryUsed.current = true;
        if (retryTimer.current) window.clearTimeout(retryTimer.current);
        retryTimer.current = window.setTimeout(() => {
          retryTimer.current = null;
          setFallback(false);
          setRetryNonce((n) => n + 1);
        }, 1200);
      } else if (ONE_SHOT.has(stateRef.current)) {
        advanceOnce(stateRef.current);
      }
    };

    video.addEventListener("playing", onPlaying);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("progress", onTimeUpdate);
    video.addEventListener("canplay", onPlaying);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("stalled", onWaiting);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onEnded);
    video.addEventListener("error", onError);

    /* Fresh clip or retry: start at the top, except a loop clip
       returning from the speaking plate resumes where it left. */
    const fresh = startedSrc.current !== clipSrc;
    startedSrc.current = clipSrc;
    lastProgressAt.current = Date.now();
    pausedSince.current = 0;
    if (fresh) {
      const resume = LOOP_STATES.has(stateRef.current)
        ? savedTime.current[clipSrc] || 0 : 0;
      const seek = () => { try { video.currentTime = resume; } catch { /* watchdog */ } };
      if (video.readyState >= 1) seek();
      else video.addEventListener("loadedmetadata", seek, { once: true });
    }

    /* Visibility: seed from geometry so a missed first observer
       callback cannot freeze Sam, then let the observer drive. */
    const rect = video.getBoundingClientRect();
    visibleRef.current = rect.width > 0 && rect.height > 0 &&
      rect.bottom > 0 && rect.right > 0 &&
      rect.top < window.innerHeight && rect.left < window.innerWidth;
    const io = new IntersectionObserver((entries) => {
      visibleRef.current = entries.some((e) => e.isIntersecting && e.intersectionRatio > 0);
      if (!isVisible()) { video.pause(); setPlayback("hidden"); return; }
      if (video.ended && LOOP_STATES.has(stateRef.current) && Date.now() >= gapUntil.current) replay();
      else if (video.paused && expectedPlaying()) play();
    }, { threshold: [0, 0.01, 0.25] });
    io.observe(video);
    const onDocVisibility = () => {
      if (document.visibilityState !== "visible") { video.pause(); setPlayback("hidden"); return; }
      if (video.ended && LOOP_STATES.has(stateRef.current) && Date.now() >= gapUntil.current) replay();
      else if (video.paused && expectedPlaying()) play();
    };
    document.addEventListener("visibilitychange", onDocVisibility);
    const onGesture = () => { if (video.paused && expectedPlaying()) play(); };
    window.addEventListener("pointerdown", onGesture);
    window.addEventListener("keydown", onGesture);

    if (isVisible()) {
      if (video.ended && LOOP_STATES.has(stateRef.current)) {
        if (Date.now() >= gapUntil.current) replay(); else scheduleLoopReplay();
      } else play();
    }

    /* Watchdog: every 400ms, a visible Sam who should be moving
       and is not gets recovered, in escalating steps. */
    const watchdog = window.setInterval(() => {
      if (fallbackRef.current) return;
      const s = stateRef.current;
      const now = Date.now();
      /* Geometry is truth: a rail mark in the viewport plays even
         if an observer callback was missed or stale. */
      const r = video.getBoundingClientRect();
      visibleRef.current = r.width > 0 && r.height > 0 &&
        r.bottom > 0 && r.right > 0 &&
        r.top < window.innerHeight && r.left < window.innerWidth;
      if (!isVisible()) {
        if (!video.paused) video.pause();
        return;
      }
      if (video.ended) {
        if (LOOP_STATES.has(s)) {
          if (now >= gapUntil.current && !loopTimer.current) replay();
        } else if (ONE_SHOT.has(s) && s !== "returning" && s !== "waving" && s !== "leaving" &&
            endedAt.current && now - endedAt.current > 900) {
          /* Parent timer drifted or was throttled in a background
             tab: advance instead of holding the last frame. */
          advanceOnce(s);
        }
        return;
      }
      if (video.paused) {
        if (!expectedPlaying()) return;
        if (!pausedSince.current) pausedSince.current = now;
        if (now - lastPlayAttempt.current > 450) play();
        /* Returning/waving/leaving never skip on a pause: the
           wave must be seen in full; parent timers advance them. */
        if (ONE_SHOT.has(s) && s !== "returning" && s !== "waving" && s !== "leaving" &&
            now - pausedSince.current > 3000) advanceOnce(s);
        return;
      }
      pausedSince.current = 0;
      if (now - lastProgressAt.current > 1200 && expectedPlaying()) {
        /* Playing but the frame is frozen: nudge, reload, then
           replay a loop or advance a one-shot. */
        recoveryCount.current += 1;
        lastProgressAt.current = now;
        setPlayback("stalled");
        if (recoveryCount.current === 1) {
          const dur = Number.isFinite(video.duration) ? video.duration : 0;
          try {
            video.currentTime = dur
              ? Math.min(dur - 0.1, video.currentTime + 0.05)
              : video.currentTime + 0.05;
          } catch { /* reload step next */ }
          play();
        } else if (recoveryCount.current === 2) {
          const at = video.currentTime;
          const restore = () => {
            try { video.currentTime = LOOP_STATES.has(s) && at < 0.2 ? 0 : at; } catch { /* watchdog */ }
            play();
          };
          video.addEventListener("loadedmetadata", restore, { once: true });
          video.load();
        } else if (LOOP_STATES.has(s)) {
          recoveryCount.current = 0;
          replay();
        } else {
          advanceOnce(s);
        }
      }
    }, 400);

    return () => {
      window.clearInterval(watchdog);
      io.disconnect();
      document.removeEventListener("visibilitychange", onDocVisibility);
      window.removeEventListener("pointerdown", onGesture);
      window.removeEventListener("keydown", onGesture);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("progress", onTimeUpdate);
      video.removeEventListener("canplay", onPlaying);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("stalled", onWaiting);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("error", onError);
      if (loopTimer.current) { window.clearTimeout(loopTimer.current); loopTimer.current = null; }
      if (clipSrc) savedTime.current[clipSrc] = video.currentTime;
      video.pause();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showClip, clipSrc, fallback, retryNonce]);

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
     plays there is no blink timer running underneath it, the
     speaking mouth never shares the frame with a blink, and the
     error fallback plate stays truly still. */
  useEffect(() => {
    const preload = new Image();
    preload.src = large ? "/brand/sam-fullbody-blink.jpg" : "/brand/sam-face-blink.jpg";
    if (reduced || showClip || fallback || effective === "speaking" ||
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
  }, [effective, reduced, large, showClip, fallback]);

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
      data-playback={effective === "away" ? "away" : fallback ? "fallback" : showClip ? playback : "still"}
      data-mouth={effective === "speaking" ? (mouthOpen ? "open" : "closed") : undefined}
      data-blink={blinking ? "closed" : "open"}
      data-transition={outgoing ? "zooming" : zoomKey > 0 ? "zoom-in" : "none"}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ width: size, height: size, borderRadius: "50%" }}
    >
      {effective === "away" ? null : showClip && !fallback ? (
        <>
          {/* Still cute-Sam plate under the clip: the circle is
              never blank while a clip warms up or Sam walks in. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={large ? "/brand/sam-fullbody-cute.jpg" : "/brand/sam-face-cute.jpg"}
            alt=""
            width={size}
            height={size}
            draggable={false}
            data-fallback-plate={clipVisible ? "covered" : "showing"}
            className="sam-figure sam-layer sam-fallback-plate"
          />
          <video
            ref={videoRef}
            key={`${clipSrc}-${retryNonce}`}
            src={clipSrc}
            poster={clipSrc === "/brand/sam/walk-return.mp4" ? "/brand/sam-fullbody-cute.jpg" : clipSrc ? POSTER[clipSrc] : undefined}
            muted
            playsInline
            loop={LOOP_STATES.has(effective)}
            preload="auto"
            disablePictureInPicture
            className={`sam-figure sam-figure-video sam-layer${clipVisible ? "" : " sam-clip-waiting"}${zoomKey > 0 ? " sam-zoom-in" : ""}${effective === "leaving" || effective === "returning" || effective === "waving" ? " sam-figure-closeup" : ""}`}
            aria-hidden="true"
            tabIndex={-1}
          />
          {outgoing && !reduced ? (
            <video
              ref={outgoingRef}
              key={`out-${outgoing.key}`}
              src={outgoing.src}
              poster={POSTER[outgoing.src]}
              muted
              playsInline
              preload="auto"
              disablePictureInPicture
              className="sam-figure sam-figure-video sam-layer sam-zoom-out"
              aria-hidden="true"
              tabIndex={-1}
            />
          ) : null}
        </>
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
