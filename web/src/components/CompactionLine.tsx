import { memo, useEffect, useRef, useState } from "react";
import type { MarkdownComponents } from "@astryxdesign/core/Markdown";
import { ChatMarkdown } from "./markdown/ChatMarkdown";
import { api, toMs } from "../api";
import { useElapsed } from "./chatParts";
import type { CompressionState } from "./CompressionStatus";
import { SiteLink } from "./SiteLink";

const COMPACTION_MD_COMPONENTS: Partial<MarkdownComponents> = {
  link: ({ href, children }) => <SiteLink href={href}>{children}</SiteLink>,
};

export function fmtTokens(n?: number | null): string {
  if (!n || n <= 0) return "";
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

function ordinal(n: number): string {
  const v = n % 100;
  const suf = v >= 11 && v <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] || "th";
  return `${n}${suf}`;
}

/** `# context compressed (3rd)  1,137 msgs → 8.5k tokens ----- [summary] [hide earlier]` */
export const CompactionLine = memo(function CompactionLine({
  sessionId,
  messageId,
  stats,
  at,
  earlierHidden,
  onToggleEarlier,
}: {
  sessionId?: string | null;
  messageId: string;
  /** When the compaction happened (unix seconds). */
  at?: number;
  stats?: { nth?: number; messages?: number; rows?: number; before?: number; after?: number };
  earlierHidden: boolean;
  onToggleEarlier: (messageId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open || summary !== null || !sessionId) return;
    const ctrl = new AbortController();
    setFailed(false);
    api
      .compactionSummary(sessionId, messageId, ctrl.signal)
      .then((r) => {
        if (!ctrl.signal.aborted) {
          setFailed(false);
          setSummary(r.summary || "");
        }
      })
      .catch((err) => {
        if ((err as Error)?.name === "AbortError") return;
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => {
      ctrl.abort();
    };
  }, [open, summary, sessionId, messageId]);

  // Hermes re-summarizes everything each time, so the summary can be bigger than what this pass
  // folded: say what happened ("16 msgs → 7.7k-token summary"), not a misleading before/after.
  const folded = stats?.rows ?? stats?.messages ?? 0;
  const after = fmtTokens(stats?.after);
  const msgs = folded ? `${folded.toLocaleString()} msg${folded === 1 ? "" : "s"}` : "";
  const detail = msgs && after ? `${msgs} → ${after}-token summary` : after ? `${after}-token summary` : msgs;
  const atMs = toMs(at);

  return (
    <div className="jord-compaction">
      <div className="jord-compaction-line">
        <span className="jord-compaction-tag">
          # context compressed{stats?.nth ? ` (${ordinal(stats.nth)})` : ""}
        </span>
        {detail ? <span className="jord-compaction-detail">{detail}</span> : null}
        <span className="jord-compaction-fill" aria-hidden="true" />
        {atMs > 0 ? (
          <span className="jord-compaction-elapsed" title={new Date(atMs).toLocaleString()}>
            {new Date(atMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
          </span>
        ) : null}
        <button type="button" className={`jord-compaction-btn${open ? " is-on" : ""}`} onClick={() => setOpen((o) => !o)}>
          summary
        </button>
        <button type="button" className={`jord-compaction-btn${earlierHidden ? " is-on" : ""}`} onClick={() => onToggleEarlier(messageId)}>
          {earlierHidden ? "show earlier" : "hide earlier"}
        </button>
      </div>
      {open ? (
        <div className="jord-compaction-summary">
          {summary === null && !failed ? <span className="jord-compaction-muted">Loading summary…</span> : null}
          {failed ? <span className="jord-compaction-muted">Couldn&rsquo;t load the summary.</span> : null}
          {summary !== null && !summary.trim() && !failed ? (
            <span className="jord-compaction-muted">No summary text saved for this compaction.</span>
          ) : null}
          {summary && summary.trim() ? (
            <ChatMarkdown density="compact" headingLevelStart={4} contentWidth="100%" components={COMPACTION_MD_COMPONENTS}>
              {summary}
            </ChatMarkdown>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

/** Live line while Hermes compresses: amber `# compressing context…`, real token count, timer, marching dashes. */
export function CompressingLine({ state }: { state: CompressionState }) {
  const startedMs = toMs(state.startedAt);
  const ms = useElapsed(startedMs > 0 ? startedMs : undefined, true);
  const s = Math.floor(ms / 1000);
  const elapsed = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  const before = fmtTokens(state.before);
  return (
    <div className="jord-compaction is-live" role="status">
      <div className="jord-compaction-line">
        <span className="jord-compaction-tag is-live">
          # compressing context<span className="jord-compaction-dots" aria-hidden="true" />
        </span>
        {before ? <span className="jord-compaction-detail">~{before} tokens</span> : null}
        <span className="jord-compaction-fill is-live" aria-hidden="true" />
        <span className="jord-compaction-elapsed">{elapsed}</span>
      </div>
    </div>
  );
}

/**
 * Composer context readout: green under 30%, yellow to 70%, red above. Pulses while compressing
 * and counts down to the new value when compression frees space.
 */
export function ContextPct({
  sessionId,
  pct,
  compressing,
  title,
  ariaLabel,
  onClick,
}: {
  sessionId?: string | null;
  pct: number;
  compressing: boolean;
  title: string;
  ariaLabel: string;
  onClick?: () => void;
}) {
  const [shown, setShown] = useState(pct);
  const shownRef = useRef(pct);
  const lastSessionRef = useRef(sessionId);
  useEffect(() => {
    const switchedChat = lastSessionRef.current !== sessionId;
    lastSessionRef.current = sessionId;
    const from = shownRef.current;
    if (switchedChat || pct >= from - 4) {
      shownRef.current = pct;
      setShown(pct);
      return;
    }
    // Big drop (compression): count down so you can see the space come back.
    const steps = 14;
    let i = 0;
    const t = window.setInterval(() => {
      i += 1;
      const v = Math.round(from + ((pct - from) * i) / steps);
      shownRef.current = v;
      setShown(v);
      if (i >= steps) window.clearInterval(t);
    }, 45);
    return () => window.clearInterval(t);
  }, [pct, sessionId]);
  const level = shown > 70 ? "danger" : shown >= 30 ? "warn" : "ok";
  return (
    <button
      type="button"
      className={`jord-ctx-text${compressing ? " is-compressing" : ""}`}
      data-level={level}
      onClick={onClick}
      aria-label={ariaLabel}
      title={compressing ? "Compressing context…" : title}
    >
      {shown}%
    </button>
  );
}
