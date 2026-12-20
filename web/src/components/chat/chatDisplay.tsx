import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatToolCallItem, ChatToolCallStatus } from "@astryxdesign/core/Chat";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import {
  createMarkdownHeadingLinks,
  markdownSoftBreaksPlugin,
} from "@astryxdesign/core/Markdown/plugins";
import { Brain as MemoryIcon, Clock, Code2, Monitor, Server, SquareTerminal } from "lucide-react";
import type { WorkEntry } from "../DesktopWorkLog";
import { formatDuration, toolDurationMs, toolNameAndTarget } from "../chatParts";
import type { ToolCallItem, TurnQuotaDelta } from "../../types";
import { toMs, type GroupedAssistantTurn } from "./chatGrouping";

export const LANDING_CATEGORIES = [
  { key: "hermes", label: "Hermes", icon: Server },
  { key: "desktop", label: "Desktop", icon: Monitor },
  { key: "routines", label: "Routines", icon: Clock },
  { key: "memory", label: "Memory", icon: MemoryIcon },
  { key: "code", label: "Code", icon: Code2 },
] as const;

export const LANDING_SUGGESTIONS: Record<string, Array<{ heading: string; body: string; prompt: string }>> = {
  hermes: [
    { heading: "Check Hermes health", body: "Gateway, providers, tokens and anything failing", prompt: "Check Hermes health" },
    { heading: "What's eating my context?", body: "Break down what's loaded in this chat right now", prompt: "What's taking up my context window right now?" },
    { heading: "Recent errors", body: "Scan the gateway logs from the last few hours", prompt: "Check the Hermes gateway logs for recent errors" },
  ],
  desktop: [
    { heading: "What's on my screen?", body: "Take a look at the desktop and describe it", prompt: "What's on my desktop screen?" },
    { heading: "Open something for me", body: "Drive the browser on the bot desktop", prompt: "Open the browser on the bot desktop and " },
  ],
  routines: [
    { heading: "Summarize my routines", body: "What's scheduled, what ran, what failed", prompt: "Summarize my active routines" },
    { heading: "What ran overnight?", body: "Recap the latest routine deliveries", prompt: "What did my routines report overnight?" },
  ],
  memory: [
    { heading: "Search my memories", body: "Find what you've saved recently", prompt: "Search my recent memories" },
    { heading: "What do you know about…", body: "Recall everything on a topic", prompt: "What do you remember about " },
  ],
  code: [
    { heading: "Review uncommitted changes", body: "Look over the diff in a repo before I commit", prompt: "Review the uncommitted changes in the current repository" },
    { heading: "Fix a bug", body: "Describe it and let Jord dig in", prompt: "There's a bug where " },
  ],
};

export function greetingForNow(): string {
  const h = new Date().getHours();
  if (h < 5) return "Up late";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export const MARKDOWN_PLUGINS = [
  markdownSoftBreaksPlugin,
  createMarkdownHeadingLinks(),
] as const;

export function mapToolStatus(status: string): ChatToolCallStatus {
  if (status === "in_progress") return "running";
  if (status === "pending") return "pending";
  if (status === "failed" || status === "error") return "error";
  return "complete";
}

export function toAstryxToolCalls(items: ToolCallItem[]): ChatToolCallItem[] {
  return items.map((tc) => {
    const argsStr =
      typeof tc.args === "string"
        ? tc.args
        : tc.args
          ? JSON.stringify(tc.args, null, 2)
          : "";
    const detail = [argsStr, tc.output].filter(Boolean).join("\n\n---\n\n");
    const { name, target } = toolNameAndTarget(tc);
    const dur = toolDurationMs(tc);
    return {
      key: tc.id,
      name,
      target,
      status: mapToolStatus(tc.status),
      duration: dur != null ? formatDuration(dur) : undefined,
      errorMessage: mapToolStatus(tc.status) === "error" ? tc.output?.slice(0, 200) : undefined,
      resultDetail: detail ? (
        <CodeBlock
          code={detail}
          language="json"
          width="100%"
          size="sm"
          maxHeight={220}
          hasCopyButton
          hasLanguageLabel
        />
      ) : undefined,
    };
  });
}

export function normalizeThoughtText(text: string): string {
  return text
    .replace(/(\*\*[^*\n]+\*\*)(?=\*\*[^*\s])/g, "$1\n\n")
    .replace(/([.!?])(?=\*\*[^*\s])/g, "$1\n\n")
    .trim();
}

export function cleanThoughtHeading(raw: string): string {
  return raw
    .replace(/^#+\s*/, "")
    .replace(/^\*\*+/, "")
    .replace(/\*\*+$/, "")
    .replace(/[`*_]+/g, "")
    .replace(/\s+/g, " ")
    .replace(/[:\s]+$/, "")
    .trim();
}

export function extractLiveThoughtHeading(workEntries: WorkEntry[]): string {
  for (let i = workEntries.length - 1; i >= 0; i--) {
    const entry = workEntries[i];
    if (entry.kind !== "thought" || !entry.text.trim()) continue;
    const lines = normalizeThoughtText(entry.text)
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    // Prefer the latest bold reasoning heading (including mid-stream unclosed **)
    for (let j = lines.length - 1; j >= 0; j--) {
      const m = lines[j].match(/^\*\*([^*\n]+?)(?:\*\*|$)/);
      if (m) {
        const cleaned = cleanThoughtHeading(m[1]);
        if (cleaned) return cleaned;
      }
    }
    // Fallback for plain-prose reasoning models (e.g. Claude)
    const fallback = cleanThoughtHeading(lines[lines.length - 1]);
    if (fallback) return fallback;
  }
  return "";
}

export function countTurnThoughts(turn: GroupedAssistantTurn): number {
  let headings = 0;
  for (const entry of turn.workEntries) {
    if (entry.kind !== "thought" || !entry.text.trim()) continue;
    const matches = normalizeThoughtText(entry.text).match(/(?:^|\n)\*\*[^*\n]+/g);
    headings += matches ? matches.length : 1;
  }
  return headings || turn.totalThoughts;
}

export function firstThoughtLine(text: string, streaming = false): string {
  const lines = normalizeThoughtText(text)
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) return "Thought process";
  if (streaming) {
    // While live, prefer the latest bold reasoning heading if present, else the latest line
    const latestHeading = [...lines].reverse().find((l) => /^\*\*[^*\n]+/.test(l));
    return latestHeading || lines[lines.length - 1];
  }
  return lines[0];
}

export function renderInlineThought(line: string): React.ReactNode {
  // Handle unclosed trailing ** while streaming so raw asterisks don't flash
  const normalized = line.replace(/\*\*([^*\n]+)$/, "**$1**");
  const tokenRe = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g;
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = tokenRe.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      parts.push(normalized.slice(lastIdx, match.index));
    }
    const tok = match[0];
    if (tok.startsWith("**") && tok.endsWith("**")) {
      parts.push(
        <strong key={key++} className="jord-thought-strong">
          {tok.slice(2, -2)}
        </strong>,
      );
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      parts.push(
        <code key={key++} className="jord-thought-code">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      parts.push(<em key={key++}>{tok.slice(1, -1)}</em>);
    }
    lastIdx = match.index + tok.length;
  }
  if (lastIdx < normalized.length) {
    parts.push(normalized.slice(lastIdx));
  }
  return parts.length > 0 ? parts : line;
}

function fmtDeltaNum(v: number): string {
  return v >= 1 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, "");
}

export function formatTurnQuotaDelta(qd?: TurnQuotaDelta | null): string {
  if (!qd) return "";
  const d5 = typeof qd.delta5h === "number" && qd.delta5h >= 0.1 ? qd.delta5h : 0;
  const d7 = typeof qd.delta7d === "number" && qd.delta7d >= 0.1 ? qd.delta7d : 0;
  if (d5 > 0 && d7 > 0) return `-${fmtDeltaNum(d5)}%·-${fmtDeltaNum(d7)}%w`;
  if (d5 > 0) return `-${fmtDeltaNum(d5)}%`;
  if (d7 > 0) return `-${fmtDeltaNum(d7)}%w`;
  return "";
}

export function quotaDeltaSeverity(qd?: TurnQuotaDelta | null): "hi" | "mid" | "lo" {
  const d5 = qd?.delta5h ?? 0;
  const d7 = qd?.delta7d ?? 0;
  if (d5 >= 15 || d7 >= 10) return "hi";
  if (d5 >= 5 || d7 >= 4) return "mid";
  return "lo";
}

export function quotaDeltaTooltip(qd?: TurnQuotaDelta | null): string {
  if (!qd) return "";
  const parts: string[] = [];
  if (typeof qd.delta5h === "number" && qd.delta5h >= 0.1) {
    const range =
      typeof qd.before5h === "number" && typeof qd.after5h === "number"
        ? ` (${Math.round(qd.before5h)}% → ${Math.round(qd.after5h)}%)`
        : "";
    parts.push(`5h pool: -${fmtDeltaNum(qd.delta5h)}%${range}`);
  }
  if (typeof qd.delta7d === "number" && qd.delta7d >= 0.1) {
    const range =
      typeof qd.before7d === "number" && typeof qd.after7d === "number"
        ? ` (${Math.round(qd.before7d)}% → ${Math.round(qd.after7d)}%)`
        : "";
    parts.push(`Weekly: -${fmtDeltaNum(qd.delta7d)}%${range}`);
  }
  return parts.join(" · ");
}

export function formatWorked(ms: number): string {
  if (ms < 1000) return "<1s";
  return formatDuration(Math.round(ms / 1000) * 1000).replace(/\.0s$/, "s");
}

/**
 * T3-style "Worked for 2m 5s ›" header. Thoughts and tool calls stay hidden
 * until it's opened; while live it shows the elapsed time and current tool.
 */
// Remember which "Worked for" dropdowns you opened, so they stay open when the live
// stream is swapped for the saved transcript (that remounts the row) or new work arrives.
export const openWorkDrawers = new Set<string>();

export function workDrawerKey(turn: GroupedAssistantTurn): string {
  const ts = turn.startTs ?? turn.timestamp ?? 0;
  return `w${Math.round(toMs(ts) / 15000)}`;
}

const TICKER_KEYS = ["command", "CommandLine", "code", "path", "Path", "file_path", "url", "query", "pattern", "name"];

export function fileBasename(rawPath?: string | null): string {
  if (!rawPath) return "";
  const cleaned = rawPath.trim().replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

/** Crisp 13px language/file-type icon shown beside the filename in the live green code tape. */
export function FileTypeLogo({ path }: { path?: string | null }) {
  const name = fileBasename(path).toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;

  if (ext === "css" || ext === "scss" || ext === "less" || ext === "sass") {
    // CSS3 blue shield logo
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <path fill="#264de4" d="M3 2l1.64 18.4L12 22.5l7.36-2.1L21 2H3z" />
        <path fill="#2965f1" d="M12 3.5v17.4l5.95-1.69L19.3 3.5H12z" />
        <path fill="#fff" d="M6.8 6.8h10.4l-.3 3.1H9.9l.2 2.2h6.6l-.55 5.6L12 18.9l-4.15-1.2-.28-3.1h2.25l.15 1.55L12 16.7l2.03-.55.22-2.25H7.45L6.8 6.8z" />
      </svg>
    );
  }
  if (ext === "ts" || ext === "tsx" || ext === "mts" || ext === "cts") {
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <rect width="22" height="22" x="1" y="1" rx="3.5" fill="#3178c6" />
        <text x="12" y="16.5" textAnchor="middle" fill="#fff" fontSize="11" fontWeight="700" fontFamily="system-ui,sans-serif">TS</text>
      </svg>
    );
  }
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") {
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <rect width="22" height="22" x="1" y="1" rx="3.5" fill="#f7df1e" />
        <text x="12" y="16.5" textAnchor="middle" fill="#111" fontSize="11" fontWeight="800" fontFamily="system-ui,sans-serif">JS</text>
      </svg>
    );
  }
  if (ext === "py" || ext === "pyi") {
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <path fill="#3776ab" d="M11.9 2C7.8 2 8.1 3.8 8.1 3.8v1.9h4v.6H6.5S3.8 6 3.8 10.1c0 4.1 2.4 3.9 2.4 3.9h1.4v-1.9s-.1-2.4 2.3-2.4h4s2.2 0 2.2-2.2V4.1S16.5 2 11.9 2zm-2.2 1.2a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6z" />
        <path fill="#ffd43b" d="M12.1 22c4.1 0 3.8-1.8 3.8-1.8v-1.9h-4v-.6h5.6s2.7.3 2.7-3.8c0-4.1-2.4-3.9-2.4-3.9h-1.4v1.9s.1 2.4-2.3 2.4h-4s-2.2 0-2.2 2.2v3.4S7.5 22 12.1 22zm2.2-1.2a.8.8 0 1 1 0-1.6.8.8 0 0 1 0 1.6z" />
      </svg>
    );
  }
  if (ext === "html" || ext === "htm") {
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <path fill="#e34f26" d="M3 2l1.64 18.4L12 22.5l7.36-2.1L21 2H3z" />
        <path fill="#ef652a" d="M12 3.5v17.4l5.95-1.69L19.3 3.5H12z" />
        <path fill="#fff" d="M7.1 6.8h9.8l-.25 2.6H9.6l.22 2.3h6.6l-.5 5.4L12 18.3l-3.9-1.2-.26-2.9h2.2l.14 1.4 1.82.5 1.83-.5.2-2.1H7.65L7.1 6.8z" />
      </svg>
    );
  }
  if (ext === "rs") {
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" fill="none" stroke="#f97316" strokeWidth="2.4" strokeDasharray="3.2 2.1" />
        <text x="12" y="16" textAnchor="middle" fill="#fb923c" fontSize="11.5" fontWeight="800" fontFamily="system-ui,sans-serif">R</text>
      </svg>
    );
  }
  if (ext === "json" || ext === "jsonc") {
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <text x="12" y="16.5" textAnchor="middle" fill="#fbbf24" fontSize="14" fontWeight="700" fontFamily="ui-monospace,monospace">{`{}`}</text>
      </svg>
    );
  }
  if (ext === "sh" || ext === "bash" || ext === "zsh") {
    return <SquareTerminal size={12} className="jord-file-logo" style={{ color: "#4ade80" }} />;
  }
  if (ext === "md" || ext === "mdx") {
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <rect width="20" height="15" x="2" y="4.5" rx="2.5" fill="none" stroke="#93c5fd" strokeWidth="1.9" />
        <path fill="#93c5fd" d="M5.5 15V9h2l2 2.6L11.5 9h2v6h-2v-3.2l-2 2.4-2-2.4V15h-2zm10.5 0l-2.6-3.1h1.7V9h1.8v2.9h1.7L16 15z" />
      </svg>
    );
  }
  if (ext === "yaml" || ext === "yml" || ext === "toml" || ext === "env" || ext === "conf") {
    return (
      <svg className="jord-file-logo" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
        <rect width="20" height="20" x="2" y="2" rx="3.5" fill="rgba(167,139,250,0.18)" stroke="#a78bfa" strokeWidth="1.7" />
        <path stroke="#c4b5fd" strokeWidth="1.8" strokeLinecap="round" d="M7 9h10M7 13h7M7 17h10" />
      </svg>
    );
  }
  return <Code2 size={12} className="jord-file-logo" style={{ color: "#4ade80" }} />;
}

/** Right-anchored live tape so newly generated code/command tokens pour in smoothly from the right. */
export function LiveCodeTape({
  path,
  text,
  isWrite,
  streaming = true,
}: {
  path?: string | null;
  text: string;
  isWrite: boolean;
  streaming?: boolean;
}) {
  const fname = fileBasename(path);
  const cleanText = text.replace(/\s*\n\s*/g, " ⏎ ").trim();
  return (
    <span className={`jord-ticker-wrap${isWrite ? " is-code-tape" : ""}`}>
      {isWrite ? (
        <span className="jord-tape-file-meta" title={path || fname}>
          <FileTypeLogo path={path} />
          {fname ? <span className="jord-tape-filename">{fname}</span> : null}
        </span>
      ) : (
        <SquareTerminal size={12} className="jord-ticker-icon" />
      )}
      {cleanText ? (
        <span className="jord-tape-box" title={cleanText}>
          <span className={`jord-tape-stream${isWrite ? " is-code" : ""}`}>
            {isWrite ? `+ ${cleanText}` : cleanText}
            {streaming ? <span className={`jord-tape-caret${isWrite ? " is-code" : ""}`} aria-hidden="true" /> : null}
          </span>
        </span>
      ) : null}
    </span>
  );
}

export function extractWriteToolPreview(tc: ToolCallItem): { path: string; text: string } | null {
  const n = (tc.name || "").toLowerCase();
  if (!/write_file|patch|edit_file|create_file|execute_code/.test(n)) return null;
  let args: Record<string, unknown> = {};
  if (tc.args && typeof tc.args === "object") args = tc.args as Record<string, unknown>;
  else if (typeof tc.args === "string") {
    try {
      const v = JSON.parse(tc.args);
      if (v && typeof v === "object") args = v;
    } catch {
      /* not json */
    }
  }
  const path = String(args.path || args.file_path || args.Path || "").trim();
  const rawCode = String(args.content || args.new_string || args.patch || args.code || "").trim();
  if (!path && !rawCode) return null;
  return { path, text: rawCode.slice(-240) };
}

/** Full (untruncated) "tool + what it's running" line for the live ticker. */
export function toolTickerText(tc: ToolCallItem): string {
  let args: Record<string, unknown> = {};
  if (tc.args && typeof tc.args === "object") args = tc.args as Record<string, unknown>;
  else if (typeof tc.args === "string") {
    try {
      const v = JSON.parse(tc.args);
      if (v && typeof v === "object") args = v;
    } catch {
      /* not json */
    }
  }
  const { name, target } = toolNameAndTarget(tc);
  let full = "";
  for (const k of TICKER_KEYS) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) {
      full = v;
      break;
    }
  }
  const body = (full || target || "").replace(/\s*\n\s*/g, "  ⏎  ").trim();
  return body ? `${name}  ${body}`.slice(0, 600) : name;
}

/** Monospace line that scrolls left to right (with pauses) only when it overflows. */
export const CodeTicker = memo(function CodeTicker({ text }: { text: string }) {
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);
  const [dist, setDist] = useState(0);

  const measure = useCallback(() => {
    const box = boxRef.current;
    const t = textRef.current;
    if (!box || !t) return;
    const next = Math.max(0, Math.ceil(t.scrollWidth - box.clientWidth + 12));
    setDist((prev) => (prev === next ? prev : next));
  }, []);

  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [measure]);

  useEffect(() => {
    measure();
  }, [text, measure]);

  const seconds = Math.max(4, dist / 38 + 3); // ~38px/s plus pauses at both ends
  return (
    <span ref={boxRef} className={`jord-ticker-box${dist > 0 ? " is-scrolling" : ""}`} title={text}>
      <span
        ref={textRef}
        className="jord-ticker-text"
        style={dist > 0 ? ({ ["--tick-dist" as string]: `-${dist}px`, animationDuration: `${seconds}s` } as React.CSSProperties) : undefined}
      >
        {text}
      </span>
    </span>
  );
});
