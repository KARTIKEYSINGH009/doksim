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

function confidenceLabel(level: ConfidenceLevel): string {
  if (level === "high") return "High · words say it directly";
  if (level === "medium") return "Medium · two clues agree";
  return "Low · weak clue";
}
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
          {confidenceLabel(claim.confidence)}
        </span>
        {claim.is_guess && (
          <span className="px-2.5 py-1 border border-hairline rounded-full text-ink-muted">
            guess · possible, not proven
          </span>
        )}
      </div>

      <p className="text-[14.5px] leading-relaxed text-ink">{claim.claim}</p>

      {claim.alternative_explanations.length > 0 && (
        <div className="mt-3 pt-2.5 border-t border-hairline">
          <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink-muted mb-1.5">
            Other normal reasons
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
  const [copiedReply, setCopiedReply] = useState<number | null>(null);

  const groups: Array<{
    key: "wants" | "fears" | "hides";
    title: string;
    items: ReadClaim[];
  }> = [
    { key: "wants", title: "What they may want", items: read.the_read.wants },
    { key: "fears", title: "What they may worry about", items: read.the_read.fears },
    { key: "hides", title: "What is still unclear", items: read.the_read.hides },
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
            Short chat, so Sam keeps this careful. He will not claim more than the words show.
          </p>
        </div>
      )}

      {/* Sam's Opening Line */}
      <section className="border-l-2 border-accent pl-4 py-0.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-accent">
            What Sam sees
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
      <section aria-label="How they usually write" className="border border-hairline bg-paper rounded-[20px] px-4 py-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-accent">How they usually write</p>
        {read.baseline.traits.length > 0 ? (
          <ul className="mt-1.5 space-y-1 text-[13.5px] leading-relaxed text-ink-secondary">
            {read.baseline.traits.map((t) => <li key={t}>/ {t}</li>)}
          </ul>
        ) : (
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-secondary">
            Not enough messages yet. Sam cannot tell how they usually write, so he will not guess that part.
          </p>
        )}
      </section>

      <section aria-label="Sam summary in plain words" className="space-y-3">
        <div className="border border-hairline bg-paper rounded-[22px] p-4">
          <h3 className="font-serif font-semibold text-[17px]">What Sam sees</h3>
          {read.clues[0] ? (
            <p className="mt-1.5 text-[14px] leading-relaxed text-ink-secondary">
              Exact line: <span className="text-ink">“{read.clues[0].quote}”</span> {read.clues[0].why_it_matters}
            </p>
          ) : <p className="mt-1.5 text-[14px] text-ink-secondary">No exact line is strong enough on its own.</p>}
        </div>
        <div className="border border-hairline bg-paper rounded-[22px] p-4">
          <h3 className="font-serif font-semibold text-[17px]">What it means</h3>
          <p className="mt-1.5 text-[14px] leading-relaxed text-ink-secondary">
            {read.the_read.wants[0]?.claim || read.the_read.fears[0]?.claim || "Sam does not have enough proof for a clear meaning yet."}
            {(read.the_read.wants[0]?.is_guess || read.the_read.fears[0]?.is_guess) ? " This is a guess, not proof." : ""}
          </p>
          {(read.the_read.wants[0]?.alternative_explanations[0] || read.the_read.fears[0]?.alternative_explanations[0]) && (
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-ink-secondary">
              Normal reason: {read.the_read.wants[0]?.alternative_explanations[0] || read.the_read.fears[0]?.alternative_explanations[0]}
            </p>
          )}
        </div>
        <div className="border border-accent bg-accent-tint rounded-[22px] p-4">
          <h3 className="font-serif font-semibold text-[17px]">What you do next</h3>
          {read.next_move.options[0] ? (
            <>
              <p className="mt-1.5 text-[14px] leading-relaxed">Copy this: <span className="font-serif text-[16px]">“{read.next_move.options[0].text}”</span></p>
              <button type="button" className="btn-primary !px-4 !py-2.5 !text-[13px] mt-3"
                onClick={async () => { try { await navigator.clipboard.writeText(read.next_move.options[0].text); setCopiedReply(0); } catch { setCopiedReply(null); } }}>
                {copiedReply === 0 ? "Copied" : "Copy this reply"}
              </button>
            </>
          ) : <p className="mt-1.5 text-[14px]">Wait. Ask for one clear fact before you decide.</p>}
        </div>
        <p className="text-[12.5px] leading-relaxed text-ink-muted px-1">
          Labels in simple words: low means weak clue. Medium means two clues agree. High means the words say it directly. Guess means possible, not proven.
        </p>
      </section>

      {/* Detail tabs in plain words */}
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
            What it means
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
            Exact lines ({read.clues.length})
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
            What you do next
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
                      Tap to see exact lines</span>
                  )}
                </div>
                {group.items.length === 0 ? (
                  <p className="text-[13px] text-ink-muted italic border border-hairline bg-paper rounded-[18px] px-4 py-3">
                    Not enough exact lines to say this safely.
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
                  Your guess · kept aside, not used as proof
                </p>
                <p className="text-[13.5px] text-ink line-through decoration-accent/60">
                  &ldquo;{userHunch.trim()}&rdquo;
                </p>
                <p className="text-[12.5px] text-ink-secondary">
                  Sam read the exact words first. Check your guess against the lines below.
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
                        {confidenceLabel(clue.confidence)}
                      </span>
                      {clue.is_guess && (
                        <span className="px-2.5 py-1 border border-hairline rounded-full text-ink-muted">
                          guess · possible, not proven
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
                  Exact replies you can copy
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
                    <button type="button" className="ml-6 btn-secondary !px-3.5 !py-2 !text-[12.5px]"
                      aria-label={`Copy reply ${idx + 1}`}
                      onClick={async () => {
                        try { await navigator.clipboard.writeText(opt.text); setCopiedReply(idx); }
                        catch { setCopiedReply(null); }
                      }}>
                      {copiedReply === idx ? "Copied" : "Copy this reply"}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {read.next_move.what_not_to_say.length > 0 && (
              <div className="space-y-2 pt-1">
                <p className="font-mono text-[10.5px] uppercase tracking-[0.13em] text-ink-muted">
                  Do not say this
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
                  Private topics Sam did not use
                </p>
                <p className="text-[13px] text-ink-secondary">
                  Sam does not guess private topics. Removed:{" "}
                  {read.safety_redactions.join(", ")}.
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* What could change Sam's mind */}
      <section aria-label="What could change Sam's mind" className="border border-hairline bg-surface-muted rounded-[24px] p-4 sm:p-5">
        <h3 className="font-mono text-[10.5px] uppercase tracking-[0.13em] text-accent mb-2">
          What could change Sam's mind
        </h3>
        <ul className="space-y-1.5 text-[13.5px] leading-relaxed text-ink-secondary">
          <li className="pl-3.5 relative"><span className="absolute left-0 text-accent">/</span>
            {read.baseline.sufficient
              ? "An older chat from the same person. One chat alone cannot show how they usually write."
              : "More messages. This chat is short, so Sam keeps every guess careful."}
          </li>
          {read.baseline.caution && (
            <li className="pl-3.5 relative"><span className="absolute left-0 text-accent">/</span>{read.baseline.caution}</li>
          )}
          <li className="pl-3.5 relative"><span className="absolute left-0 text-accent">/</span>
            Their answer to your next message. One clear fact can separate a normal reason from Sam's guess. Your agreement alone does not make a guess stronger.
          </li>
          <li className="pl-3.5 relative"><span className="absolute left-0 text-accent">/</span>
            Things Sam cannot see, like timing or pressure at work. Missing words mean unclear. They do not prove hiding.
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
