"use client";

import React, { useState } from "react";
import type { SamReadResponse, ReadClaim, ConfidenceLevel } from "@/lib/validate-read";
import type { CaseFileNote } from "@/lib/red-ink-markup";

interface ReadDossierProps {
  read: SamReadResponse;
  userHunch?: string;
  isOfflineSample?: boolean;
  highlightedClueIds: string[];
  activeClueId: string | null;
  onHighlightClues: (clueIds: string[], primaryClueId?: string | null) => void;
  onSpeakText?: (text: string) => void;
  earnedNote?: CaseFileNote | null;
  onOpenCaseFile?: (fileId: string) => void;
}

type DossierTab = "read" | "clues" | "next";

function confidenceClass(level: ConfidenceLevel): string {
  if (level === "high") return "border-status-high text-status-high";
  if (level === "medium") return "border-status-medium text-status-medium";
  return "border-status-low text-status-low";
}

function ClaimCard({
  claim,
  isSelected,
  onSelect,
}: {
  claim: ReadClaim;
  isSelected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`soft-lift w-full text-left p-4 border rounded-[22px] transition-all duration-300 ${
        isSelected
          ? "border-accent bg-surface-muted"
          : "border-hairline bg-paper hover:border-ink-muted"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 mb-2 font-mono text-[10px] uppercase tracking-[0.12em]">
        <span className={`px-2.5 py-1 border rounded-full ${confidenceClass(claim.confidence)}`}>
          {claim.confidence}
        </span>
        {claim.is_guess && (
          <span className="px-2.5 py-1 border border-hairline rounded-full text-ink-muted">
            guess
          </span>
        )}
      </div>

      <p className="text-[14.5px] leading-relaxed text-ink">{claim.claim}</p>

      {claim.alternative_explanations.length > 0 && (
        <div className="mt-3 pt-2.5 border-t border-hairline">
          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-muted mb-1.5">
            Benign alternatives
          </p>
          <ul className="space-y-1 text-[13px] leading-snug text-ink-secondary">
            {claim.alternative_explanations.map((alt, i) => (
              <li key={i} className="pl-3 relative">
                <span className="absolute left-0 text-ink-muted">/</span>
                {alt}
              </li>
            ))}
          </ul>
        </div>
      )}
    </button>
  );
}

export function ReadDossier({
  read,
  userHunch,
  isOfflineSample = false,
  highlightedClueIds,
  activeClueId,
  onHighlightClues,
  onSpeakText,
  earnedNote,
  onOpenCaseFile,
}: ReadDossierProps) {
  const [tab, setTab] = useState<DossierTab>("read");
  const [selectedClaimKey, setSelectedClaimKey] = useState<string | null>(null);

  const groups: Array<{
    key: "wants" | "fears" | "hides";
    title: string;
    items: ReadClaim[];
  }> = [
    { key: "wants", title: "Wants", items: read.the_read.wants },
    { key: "fears", title: "Fears", items: read.the_read.fears },
    { key: "hides", title: "What remains unclear", items: read.the_read.hides },
  ];

  const handleClaimClick = (key: string, clueIds: string[]) => {
    if (selectedClaimKey === key) {
      setSelectedClaimKey(null);
      onHighlightClues([], null);
    } else {
      setSelectedClaimKey(key);
      onHighlightClues(clueIds, clueIds[0] || null);
    }
  };

  return (
    <div className="space-y-5 scene-enter">
      {/* Status banners */}
      {isOfflineSample && (
        <div className="border border-accent bg-surface-muted rounded-[18px] px-4 py-3 font-mono text-[10px] uppercase tracking-[0.11em] text-accent">
          Sample report, prepared offline. Paste your own thread for a live read.
        </div>
      )}

      {!read.baseline.sufficient && (
        <div className="border border-hairline bg-surface-muted rounded-[18px] px-4 py-3">
          <p className="font-mono text-[11px] uppercase tracking-[0.11em] text-ink">
            Thin ground, so confidence stays capped. Sam will not over-read a short thread.
          </p>
        </div>
      )}

      {/* Sam's Opening Line */}
      <section className="border-l-2 border-accent pl-4 py-0.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-accent">
            Sam, across the desk
          </span>
          {onSpeakText && (
            <button
              type="button"
              onClick={() => onSpeakText(read.sam_opening)}
              className="font-mono text-[10px] uppercase tracking-[0.11em] px-3 py-1.5 border border-hairline rounded-full text-ink-secondary hover:border-ink hover:text-ink hover:-translate-y-px active:scale-[.97] transition-all duration-300"
            >
              Hear Sam
            </button>
          )}
        </div>
        <p className="font-serif text-[19px] sm:text-[21px] leading-[1.5] text-ink">
          {read.sam_opening}
        </p>
        {read.baseline.caution && (
          <p className="text-[12.5px] leading-relaxed text-ink-muted">
            {read.baseline.caution}
          </p>
        )}
      </section>

      {/* Baseline: how they normally write, or the thin-ground warning */}
      <section aria-label="Baseline" className="border border-hairline bg-paper rounded-[20px] px-4 py-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-accent">Baseline</p>
        {read.baseline.traits.length > 0 ? (
          <ul className="mt-1.5 space-y-1 text-[13.5px] leading-relaxed text-ink-secondary">
            {read.baseline.traits.map((t) => <li key={t}>/ {t}</li>)}
          </ul>
        ) : (
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-secondary">
            No baseline yet. This sample is too short to say how they normally write, so Sam will not invent one.
          </p>
        )}
      </section>

      {/* Crisp 3-Tab Archival Ledger */}
      <div>
        <div
          className="grid grid-cols-3 gap-1 border border-hairline bg-paper rounded-full p-1 text-[13px] font-semibold shadow-[var(--shadow-soft)]"
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "read"}
            onClick={() => setTab("read")}
            className={`py-2.5 px-2 text-center rounded-full transition-all duration-300 ${
              tab === "read"
                ? "bg-accent-tint text-accent shadow-[var(--shadow-soft)]"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            The Read
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "clues"}
            onClick={() => setTab("clues")}
            className={`py-2.5 px-2 text-center rounded-full transition-all duration-300 ${
              tab === "clues"
                ? "bg-accent-tint text-accent shadow-[var(--shadow-soft)]"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            Clues ({read.clues.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "next"}
            onClick={() => setTab("next")}
            className={`py-2.5 px-2 text-center rounded-full transition-all duration-300 ${
              tab === "next"
                ? "bg-accent-tint text-accent shadow-[var(--shadow-soft)]"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            Next Move
          </button>
        </div>

        {/* TAB 1: THE READ */}
        {tab === "read" && (
          <div className="pt-4 space-y-4 scene-enter">
            {groups.map((group) => (
              <div key={group.key} className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <h3 className="font-mono text-[10.5px] uppercase tracking-[0.13em] text-ink-secondary">
                    {group.title}
                  </h3>
                  {group.key === "wants" && (
                    <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-ink-muted">
                      Tap a claim to see its quotes</span>
                  )}
                </div>
                {group.items.length === 0 ? (
                  <p className="text-[13px] text-ink-muted italic border border-hairline bg-paper rounded-[18px] px-4 py-3">
                    Nothing supported by two independent quotes here.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {group.items.map((claim, idx) => {
                      const key = `${group.key}-${idx}`;
                      return (
                        <ClaimCard
                          key={key}
                          claim={claim}
                          isSelected={selectedClaimKey === key}
                          onSelect={() => handleClaimClick(key, claim.supporting_clue_ids)}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* TAB 2: CLUES & QUARANTINED HUNCH */}
        {tab === "clues" && (
          <div className="pt-4 space-y-4 scene-enter">
            {userHunch && userHunch.trim() && (
              <div className="border border-hairline bg-surface-muted rounded-[20px] p-4 space-y-1.5">
                <p className="font-mono text-[10px] uppercase tracking-[0.13em] text-accent">
                  Your hunch · Quarantined (never used as evidence)
                </p>
                <p className="text-[13.5px] text-ink line-through decoration-accent/60">
                  &ldquo;{userHunch.trim()}&rdquo;
                </p>
                <p className="text-[12.5px] text-ink-secondary">
                  Sam read the transcript first without trusting this premise. Check
                  your theory against the verbatim clues below.
                </p>
              </div>
            )}

            <div className="space-y-2.5">
              {read.clues.map((clue) => {
                const active =
                  activeClueId === clue.id || highlightedClueIds.includes(clue.id);
                return (
                  <button
                    key={clue.id}
                    type="button"
                    onClick={() => onHighlightClues([clue.id], clue.id)}
                    className={`soft-lift w-full text-left p-4 border rounded-[22px] transition-all duration-300 ${
                      active
                        ? "border-accent bg-surface-muted"
                        : "border-hairline bg-paper hover:border-ink-muted"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 mb-1.5 font-mono text-[10px] uppercase tracking-[0.12em]">
                      <span className="text-accent font-medium">{clue.id}</span>
                      <span className="px-2.5 py-1 border border-hairline rounded-full text-ink-secondary">
                        {clue.signal_type.replace("_", " ")}
                      </span>
                      <span
                        className={`px-2.5 py-1 border rounded-full ${confidenceClass(clue.confidence)}`}
                      >
                        {clue.confidence}
                      </span>
                      {clue.is_guess && (
                        <span className="px-2.5 py-1 border border-hairline rounded-full text-ink-muted">
                          guess
                        </span>
                      )}
                    </div>
                    <blockquote className="font-serif text-[16.5px] leading-snug text-ink border-l border-accent pl-3 my-1">
                      &ldquo;{clue.quote}&rdquo;
                    </blockquote>
                    <p className="mt-1.5 text-[13px] leading-relaxed text-ink-secondary">
                      {clue.why_it_matters}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 3: NEXT MOVE */}
        {tab === "next" && (
          <div className="pt-4 space-y-4 scene-enter">
            {read.next_move.options.length > 0 && (
              <div className="space-y-2.5">
                <p className="font-mono text-[10.5px] uppercase tracking-[0.13em] text-ink-secondary">
                  Calm, non-leading questions
                </p>
                {read.next_move.options.map((opt, idx) => (
                  <div key={idx} className="p-4 border border-hairline bg-paper rounded-[20px] space-y-1.5">
                    <div className="flex items-start gap-2.5">
                      <span className="font-mono text-[11px] text-accent pt-0.5">
                        0{idx + 1}
                      </span>
                      <p className="font-serif text-[17px] leading-snug text-ink">
                        {opt.text}
                      </p>
                    </div>
                    {opt.why && (
                      <p className="pl-6 text-[13px] leading-relaxed text-ink-secondary">
                        {opt.why}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {read.next_move.what_not_to_say.length > 0 && (
              <div className="space-y-2 pt-1">
                <p className="font-mono text-[10.5px] uppercase tracking-[0.13em] text-ink-muted">
                  What not to say
                </p>
                <ul className="space-y-1.5 text-[13.5px] leading-relaxed text-ink-secondary border border-hairline bg-paper rounded-[20px] p-4">
                  {read.next_move.what_not_to_say.map((line, idx) => (
                    <li key={idx} className="pl-3.5 relative">
                      <span className="absolute left-0 text-accent">/</span>
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {read.safety_redactions.length > 0 && (
              <div className="border border-hairline bg-surface-muted rounded-[20px] p-4">
                <p className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-ink mb-1">
                  Refused sensitive traits (logged)
                </p>
                <p className="text-[13px] text-ink-secondary">
                  Sam does not infer sensitive traits. Stripped:{" "}
                  {read.safety_redactions.join(", ")}.
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* What would change this read */}
      <section aria-label="What would change this read" className="border border-hairline bg-surface-muted rounded-[24px] p-4 sm:p-5">
        <h3 className="font-mono text-[10.5px] uppercase tracking-[0.13em] text-accent mb-2">
          What would change this read
        </h3>
        <ul className="space-y-1.5 text-[13.5px] leading-relaxed text-ink-secondary">
          <li className="pl-3.5 relative"><span className="absolute left-0 text-accent">/</span>
            {read.baseline.sufficient
              ? "A comparable earlier thread from the same person. One chat gives within-thread contrast, not a personal baseline."
              : "More of the thread. Ground here is thin, so confidence stays capped and Sam will not over-read it."}
          </li>
          {read.baseline.caution && (
            <li className="pl-3.5 relative"><span className="absolute left-0 text-accent">/</span>{read.baseline.caution}</li>
          )}
          <li className="pl-3.5 relative"><span className="absolute left-0 text-accent">/</span>
            Their answer to the calm question in Next Move. A verifiable detail separates the benign alternatives from the read. Your agreement alone never raises confidence.
          </li>
          <li className="pl-3.5 relative"><span className="absolute left-0 text-accent">/</span>
            Context Sam cannot see: timing, money pressure, who else was in the room. Absence in the text is unclear, not concealment.
          </li>
        </ul>
      </section>

      {/* Earned Flinders Lane Story Footnote */}
      {earnedNote && onOpenCaseFile && (
        <div className="pt-3 border-t border-hairline">
          <button
            type="button"
            onClick={() => onOpenCaseFile(earnedNote.id)}
            className="soft-lift w-full text-left px-4 py-3.5 border border-hairline bg-paper rounded-[20px] hover:border-accent transition-all duration-300 flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <p className="font-mono text-[9.5px] uppercase tracking-[0.13em] text-accent">
                Flinders Lane footnote unlocked · {earnedNote.code}
              </p>
              <p className="font-serif text-[15px] text-ink truncate">
                {earnedNote.title} ({earnedNote.location})
              </p>
            </div>
            <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-secondary shrink-0">
              Open file
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
