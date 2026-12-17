"use client";

import React, { useEffect, useRef, useState } from "react";
import { CASE_FILES, type CaseFileNote } from "@/lib/red-ink-markup";
import { SamMark } from "./SamMark";

interface CaseDrawerProps {
  open: boolean;
  initialFileId: string | null;
  unlockedIds: string[];
  theme: "light" | "dark";
  onUnlockFile: (fileId: string) => void;
  onClose: () => void;
}

const BAR_COUNT = 12;

export function CaseDrawer({
  open,
  initialFileId,
  unlockedIds,
  theme,
  onUnlockFile,
  onClose,
}: CaseDrawerProps) {
  const [selectedId, setSelectedId] = useState<string>(initialFileId || "collins-street");
  const [isPlaying, setIsPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const barsRef = useRef<Array<HTMLSpanElement | null>>([]);

  useEffect(() => {
    if (initialFileId) {
      setSelectedId(initialFileId);
    }
  }, [initialFileId]);

  const stopAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current = null;
    }
    setIsPlaying(false);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      stopAudio();
    }
    return () => stopAudio();
  }, [open]);

  useEffect(() => {
    stopAudio();
  }, [selectedId]);

  const activeFile: CaseFileNote =
    CASE_FILES.find((f) => f.id === selectedId) || CASE_FILES[0];
  const isUnlocked = unlockedIds.includes(activeFile.id);

  // Monochrome rain / watch-pulse overlay + live voice bars
  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    const t0 = performance.now();

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    };
    resize();

    const isDark = theme === "dark";
    const pulseStroke = isDark ? "#fafafa" : "#0a0a0b";

    const tick = (now: number) => {
      const t = prefersReduced ? 0 : (now - t0) / 1000;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      for (let i = 0; i < BAR_COUNT; i++) {
        const bar = barsRef.current[i];
        if (!bar) continue;
        if (!isPlaying || prefersReduced) {
          bar.style.transform = "scaleY(0.18)";
        } else {
          const v = 0.25 + 0.75 * Math.abs(Math.sin(t * (7 + (i % 3) * 2) + i * 0.9));
          bar.style.transform = `scaleY(${v.toFixed(2)})`;
        }
      }

      if (activeFile.hasRain && !prefersReduced) {
        ctx.save();
        ctx.strokeStyle = isDark ? "rgba(250, 250, 250, 0.28)" : "rgba(10, 10, 11, 0.24)";
        ctx.lineWidth = 1;
        for (let i = 0; i < 28; i++) {
          const px = (((i * 53 - t * 40) % (w + 30)) + (w + 30)) % (w + 30) - 15;
          const py = ((i * 39 + t * (180 + (i % 4) * 45)) % (h + 30)) - 15;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px - 4, py + 16);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (activeFile.hasWatchPulse && !prefersReduced) {
        const pulse = (t * 0.65) % 1;
        ctx.save();
        ctx.strokeStyle = pulseStroke;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = (1 - pulse) * 0.75;
        ctx.beginPath();
        ctx.arc(w * 0.735, h * 0.7, (8 + pulse * 26) * (w / 520), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      if (!prefersReduced) {
        raf = window.requestAnimationFrame(tick);
      }
    };

    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [open, activeFile, theme, isPlaying]);

  const togglePlay = () => {
    if (isPlaying) {
      stopAudio();
      return;
    }
    stopAudio();
    const audio = new Audio(activeFile.audioSrc);
    audioRef.current = audio;
    audio.onplay = () => setIsPlaying(true);
    audio.onended = () => setIsPlaying(false);
    audio.onpause = () => setIsPlaying(false);
    audio.play().catch(() => setIsPlaying(false));
  };

  if (!open) return null;

  return (
    <div
      className="overlay-enter fixed inset-0 z-50 flex justify-end bg-ink/45"
      role="dialog"
      aria-modal="true"
      aria-label="Sam Bennett Flinders Lane Archive"
    >
      <div className="drawer-enter w-full max-w-[540px] h-full bg-paper border-l border-hairline rounded-l-[32px] shadow-[var(--shadow-lift)] flex flex-col overflow-y-auto">
        {/* Drawer Header */}
        <div className="px-5 py-4 border-b border-hairline flex items-center justify-between bg-surface">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink-muted">
              FLINDERS LANE // ARCHIVE
            </p>
            <h2 className="font-display text-[20px] font-semibold tracking-[-0.02em] text-ink">
              Sam Bennett ({unlockedIds.length}/{CASE_FILES.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="font-mono text-[10.5px] uppercase tracking-[0.12em] px-3.5 py-2 border border-hairline rounded-full text-ink-secondary hover:border-ink hover:text-ink hover:-translate-y-px active:scale-[.97] transition-all duration-300"
          >
            Close
          </button>
        </div>

        {/* 6 File Index Tabs */}
        <div className="px-5 py-3 border-b border-hairline bg-surface-muted flex flex-wrap gap-1.5">
          {CASE_FILES.map((file) => {
            const unlocked = unlockedIds.includes(file.id);
            const active = file.id === activeFile.id;
            return (
              <button
                key={file.id}
                type="button"
                onClick={() => setSelectedId(file.id)}
                className={`font-mono text-[10px] uppercase tracking-[0.1em] px-3 py-2 border rounded-full transition-all duration-300 hover:-translate-y-px active:scale-[.97] ${
                  active
                    ? "bg-ink text-paper border-ink font-medium"
                    : unlocked
                      ? "bg-surface text-ink border-hairline hover:border-ink"
                      : "bg-paper text-ink-muted border-hairline hover:text-ink"
                }`}
              >
                {file.code} {unlocked ? "· OPEN" : "· SEALED"}
              </button>
            );
          })}
        </div>

        {/* Active File Content */}
        <div className="p-5 space-y-5 flex-1">
          {!isUnlocked ? (
            <div className="border border-hairline bg-surface rounded-[26px] shadow-[var(--shadow-soft)] p-6 space-y-4">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-ink-muted">
                {activeFile.code} // SEALED NOTE
              </p>
              <h3 className="font-display text-[22px] font-semibold tracking-[-0.02em] text-ink">
                {activeFile.title}
              </h3>
              <p className="text-[14px] leading-relaxed text-ink-secondary">
                This file opens when a pasted conversation hits this pattern (
                {activeFile.triggerLabel.toLowerCase()}). Or unseal it now.
              </p>
              <button
                type="button"
                onClick={() => onUnlockFile(activeFile.id)}
                className="px-5 py-3 bg-ink text-paper rounded-full shadow-[var(--shadow-soft)] font-mono text-[11px] font-medium uppercase tracking-[0.13em] hover:bg-accent-hover hover:-translate-y-px active:scale-[.97] transition-all duration-300"
              >
                Unseal file
              </button>
            </div>
          ) : (
            <div className="space-y-4 scene-enter">
              {/* Sam, present in the drawer too. */}
              <div className="relative border border-hairline bg-paper rounded-[26px] shadow-[var(--shadow-soft)] overflow-hidden h-[220px] sm:h-[260px] flex items-center justify-center">
                <SamMark size={168} state="idle" still label="Sam Bennett, present" />
                <div className="absolute bottom-3 left-3 px-3 py-1.5 bg-surface border border-hairline rounded-full shadow-[var(--shadow-soft)] font-mono text-[9.5px] uppercase tracking-[0.12em] text-ink">
                  <span className="font-semibold">{activeFile.code}</span>
                  <span className="mx-1.5 text-ink-muted">/</span>
                  <span className="text-ink-secondary">{activeFile.location}</span>
                </div>
              </div>

              {/* On-Demand Melbourne Voice Bar */}
              <div className="border border-hairline bg-surface rounded-[22px] shadow-[var(--shadow-soft)] px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="px-4 py-2 bg-ink text-paper rounded-full font-mono text-[10px] font-medium uppercase tracking-[0.13em] hover:bg-accent-hover hover:-translate-y-px active:scale-[.97] transition-all duration-300"
                  >
                    {isPlaying ? "Pause note" : "Play Sam's note"}
                  </button>
                  <div className="flex items-end gap-[2px] h-3.5" aria-hidden="true">
                    {Array.from({ length: BAR_COUNT }).map((_, i) => (
                      <span
                        key={i}
                        ref={(el) => {
                          barsRef.current[i] = el;
                        }}
                        className={`w-[2px] h-full origin-bottom ${
                          isPlaying ? "bg-ink" : "bg-hairline"
                        }`}
                        style={{ transform: "scaleY(0.18)" }}
                      />
                    ))}
                  </div>
                </div>
                <span className="font-mono text-[10px] uppercase tracking-[0.11em] text-ink-muted">
                  MELBOURNE · EN-AU
                </span>
              </div>

              {/* Canon Story & Principle */}
              <div className="border border-hairline bg-surface rounded-[26px] shadow-[var(--shadow-soft)] p-5 sm:p-6 space-y-3">
                <h3 className="font-display text-[21px] font-semibold tracking-[-0.02em] text-ink">
                  {activeFile.title}
                </h3>
                <p className="text-[15.5px] leading-[1.6] text-ink">
                  {activeFile.story}
                </p>
                <p className="pt-2.5 border-t border-hairline text-[13.5px] leading-relaxed text-ink-secondary">
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink font-semibold mr-2">
                    RULE:
                  </span>
                  {activeFile.lesson}
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
