import { DesktopWorkLog, type WorkEntry } from "./DesktopWorkLog";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { BrowserPeek } from "./BrowserPeek";
import { CompactionLine, CompressingLine, ContextPct } from "./CompactionLine";
import type { CompressionState } from "./CompressionStatus";
import { TAKEOVER_RE, requestText } from "./InboxTray";
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
  ChatDictationButton,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
  ChatMessageMetadata,
  ChatSendButton,
  ChatSystemMessage,
  ChatToolCalls,
  useChatDictation,
  type ChatToolCallItem,
  type ChatToolCallStatus,
} from "@astryxdesign/core/Chat";
import type { MarkdownComponents } from "@astryxdesign/core/Markdown";
import { ChatMarkdown } from "./markdown/ChatMarkdown";
import {
  createMarkdownHeadingLinks,
  markdownSoftBreaksPlugin,
} from "@astryxdesign/core/Markdown/plugins";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Code } from "@astryxdesign/core/Code";
import { Blockquote } from "@astryxdesign/core/Blockquote";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { IconButton } from "@astryxdesign/core/IconButton";
import { ToggleButton, ToggleButtonGroup } from "@astryxdesign/core/ToggleButton";
import { ClickableCard } from "@astryxdesign/core/ClickableCard";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { Badge } from "@astryxdesign/core/Badge";
import { Token } from "@astryxdesign/core/Token";
import { Timestamp } from "@astryxdesign/core/Timestamp";
import { Popover } from "@astryxdesign/core/Popover";
import {
  DropdownMenu,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@astryxdesign/core/DropdownMenu";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Lightbox, type LightboxMedia } from "@astryxdesign/core/Lightbox";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { Spinner } from "@astryxdesign/core/Spinner";
import { useToast } from "@astryxdesign/core/Toast";
import {
  AlertCircle,
  Brain,
  Brain as MemoryIcon,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  FileText,
  GitFork,
  Globe,
  Monitor,
  MoreHorizontal,
  Paperclip,
  Pencil,
  RotateCcw,
  Server,
  Settings,
  Shield,
  Square,
  SquareTerminal,
  Wrench,
  Zap,
} from "lucide-react";
import { api, formatTokens, resolveMediaUrl, toIsoTimestamp } from "../api";
import { nativeBridge } from "../native";
import { SiteLink } from "./SiteLink";
import { SlashMenu, filterSlashCommands, loadSlashCommands, type SlashCommand } from "./SlashMenu";
import {
  FilePathChip,
  MessageTicker,
  ProviderLogo,
  formatDuration,
  friendlyModelName,
  looksLikePath,
  toolDurationMs,
  toolNameAndTarget,
  useElapsed,
  type TickerItem,
} from "./chatParts";
import type {
  BotProfile,
  ChatMessageItem,
  ChatSummary,
  GatewayServerRequest,
  LiveToolStream,
  ModelOption,
  SessionWakeup,
  StreamActivity,
  ToolCallItem,
  TurnQuotaDelta,
  TurnStatusNote,
  UploadedAttachment,
} from "../types";
import { AgentAtWork, BotAvatar } from "./BotAvatar";
import {
  ModelPickerPopover,
  fetchUsageProviders,
  findBetterSiblingAccount,
  type SiblingAccountSuggestion,
} from "./ModelPickerPopover";
import { PromptCard } from "./PromptCard";

const LANDING_CATEGORIES = [
  { key: "hermes", label: "Hermes", icon: Server },
  { key: "desktop", label: "Desktop", icon: Monitor },
  { key: "routines", label: "Routines", icon: Clock },
  { key: "memory", label: "Memory", icon: MemoryIcon },
  { key: "code", label: "Code", icon: Code2 },
] as const;

const LANDING_SUGGESTIONS: Record<string, Array<{ heading: string; body: string; prompt: string }>> = {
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
    { heading: "Review uncommitted changes", body: "Look over the diff in a repo before I commit", prompt: "Review the uncommitted changes in ~/jord" },
    { heading: "Fix a bug", body: "Describe it and let Jord dig in", prompt: "There's a bug where " },
  ],
};

function greetingForNow(): string {
  const h = new Date().getHours();
  if (h < 5) return "Up late";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

function toMs(ts?: number): number {
  if (!ts) return 0;
  return ts > 1e12 ? ts : ts * 1000;
}

const MARKDOWN_PLUGINS = [
  markdownSoftBreaksPlugin,
  createMarkdownHeadingLinks(),
] as const;

interface GroupedAssistantTurn {
  kind: "assistant";
  id: string;
  /** Every row in this turn was folded into a later compaction summary. */
  compacted?: boolean;
  content: string;
  images: string[];
  /** Caption per resolved media URL, from the link text Jord wrote for it. */
  captions: Record<string, string>;
  timestamp: number;
  /** Timestamp of the user message that started this turn (for "Worked for"). */
  startTs?: number;
  model?: string | null;
  routineTitle?: string;
  streaming: boolean;
  turnStatus?: TurnStatusNote | null;
  quotaDelta?: TurnQuotaDelta | null;
  workEntries: WorkEntry[];
  totalTools: number;
  totalThoughts: number;
  toolNames: string[];
}

const MEDIA_LINE_RE = /^[ \t]*MEDIA:[ \t]*(\S+)[ \t]*$/gim;
const MD_LOCAL_MEDIA_LINK_RE =
  /(?<!!)\[([^\]]*)\]\(((?:file:\/\/)?(?:\/home\/|\/tmp\/|\/api\/media\?path=)[^)\s]+)\)/gi;
const MD_INLINE_IMG_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;

function safeDecodeURIComponent(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function safeDecodeURI(s: string): string {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
}

function extractMediaPath(url: string): string {
  const clean = safeDecodeURIComponent(url).split("?")[0].toLowerCase();
  const pathParamMatch = url.match(/[?&]path=([^&]+)/i);
  return pathParamMatch ? safeDecodeURIComponent(pathParamMatch[1]).toLowerCase() : clean;
}

function isVideoUrl(url: string): boolean {
  return /\.(mp4|webm|mov|m4v)$/.test(extractMediaPath(url));
}

function isImageUrl(url: string): boolean {
  return /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/.test(extractMediaPath(url));
}

function isLocalMediaHref(url: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  const isLocalTarget =
    trimmed.startsWith("file:///home/") ||
    trimmed.startsWith("file:///tmp/") ||
    trimmed.startsWith("/home/") ||
    trimmed.startsWith("/tmp/") ||
    trimmed.startsWith("/api/media?") ||
    trimmed.includes("/api/media?path=");
  return isLocalTarget && (isImageUrl(trimmed) || isVideoUrl(trimmed));
}

/** "Screenshot of your reply to Faraz" → "your reply to Faraz" (the image already says it's a screenshot). */
function mediaCaption(label: string): string {
  const raw = (label || "").trim();
  const stripped = raw
    .replace(/^(?:(?:view|see|open|check(?:\s+out)?|here(?:'s|\s+is|\s+are))\s+)?(?:the\s+|a\s+|an\s+)?(?:screenshot|screen\s*shot|image|photo|picture|snapshot)s?(?:\s+of)?[\s:–-]*/i, "")
    .trim();
  return stripped || raw;
}

// A list item / line that is nothing but a link to local media: the image itself replaces it.
const MD_MEDIA_ONLY_LINE_RE =
  /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*\[([^\]]*)\]\(((?:file:\/\/)?(?:\/home\/|\/tmp\/|\/api\/media\?path=)[^)\s]+)\)[ \t]*$/gim;

type SplitMediaResult = { cleanText: string; mediaUrls: string[]; captions: Record<string, string> };
const splitInlineMediaCache = new Map<string, SplitMediaResult>();
const SPLIT_MEDIA_CACHE_MAX = 600;
const FENCED_BLOCK_SPLIT_RE = /(^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$)/gm;

function splitInlineMedia(text: string): SplitMediaResult {
  const cached = splitInlineMediaCache.get(text);
  if (cached) return cached;

  // Fast path: if none of the media markers can possibly match, avoid regex work entirely
  if (!text.includes("MEDIA:") && !text.includes("/home/") && !text.includes("/tmp/") && !text.includes("/api/media")) {
    const empty: SplitMediaResult = { cleanText: text, mediaUrls: [], captions: {} };
    if (splitInlineMediaCache.size >= SPLIT_MEDIA_CACHE_MAX) {
      const firstKey = splitInlineMediaCache.keys().next().value;
      if (firstKey !== undefined) splitInlineMediaCache.delete(firstKey);
    }
    splitInlineMediaCache.set(text, empty);
    return empty;
  }

  const mediaUrls: string[] = [];
  const captions: Record<string, string> = {};
  const inlineImgResolved = new Set<string>();
  const resolvedSet = new Set<string>();

  const parts = text.split(FENCED_BLOCK_SPLIT_RE);
  const outParts = parts.map((segment, idx) => {
    // Odd indices are fenced code blocks — leave them untouched so code snippets aren't stripped.
    if (idx % 2 === 1) return segment;
    for (const m of segment.matchAll(MD_INLINE_IMG_RE)) {
      if (m[1]) inlineImgResolved.add(resolveMediaUrl(m[1].trim()));
    }
    const cleanedSeg = segment
      .replace(MEDIA_LINE_RE, (_m, rawPath: string) => {
        if (rawPath) {
          const p = rawPath.trim();
          const norm = resolveMediaUrl(p);
          if (!resolvedSet.has(norm)) {
            resolvedSet.add(norm);
            mediaUrls.push(p);
          }
        }
        return "";
      })
      .replace(MD_MEDIA_ONLY_LINE_RE, (whole, label: string, rawHref: string) => {
        const href = (rawHref || "").trim();
        if (!href || !isLocalMediaHref(href) || !(isImageUrl(href) || isVideoUrl(href))) return whole;
        const resolved = resolveMediaUrl(href);
        if (!resolvedSet.has(resolved)) {
          resolvedSet.add(resolved);
          mediaUrls.push(href);
        }
        if (label && label.trim()) captions[resolved] = mediaCaption(label);
        return "";
      });

    for (const m of cleanedSeg.matchAll(MD_LOCAL_MEDIA_LINK_RE)) {
      const rawHref = (m[2] || "").trim();
      if (rawHref && isLocalMediaHref(rawHref)) {
        const resolved = resolveMediaUrl(rawHref);
        if (!inlineImgResolved.has(resolved) && !resolvedSet.has(resolved)) {
          resolvedSet.add(resolved);
          mediaUrls.push(rawHref);
        }
      }
    }
    return cleanedSeg;
  });

  const cleanText = outParts.join("").replace(/\n{3,}/g, "\n\n").trim();
  const result: SplitMediaResult = { cleanText, mediaUrls, captions };
  if (splitInlineMediaCache.size >= SPLIT_MEDIA_CACHE_MAX) {
    const firstKey = splitInlineMediaCache.keys().next().value;
    if (firstKey !== undefined) splitInlineMediaCache.delete(firstKey);
  }
  splitInlineMediaCache.set(text, result);
  return result;
}

type GroupedTurn =
  | { kind: "user"; id: string; message: ChatMessageItem }
  | { kind: "compaction"; id: string; message: ChatMessageItem }
  | GroupedAssistantTurn;

/**
 * Collapse consecutive intermediate assistant rows (tool calls & reasoning steps
 * saved as separate DB rows by Hermes) into one organized assistant turn with a
 * unified Working/Worked umbrella above the final response.
 */
function groupMessagesIntoTurns(messages: ChatMessageItem[]): GroupedTurn[] {
  const turns: GroupedTurn[] = [];
  let pendingUserTs: number | undefined;

  for (const msg of messages) {
    if (msg.compaction) {
      turns.push({ kind: "compaction", id: msg.id, message: msg });
      continue;
    }
    if (msg.role === "user") {
      turns.push({ kind: "user", id: msg.id, message: msg });
      pendingUserTs = msg.timestamp;
      continue;
    }

    const last = turns[turns.length - 1];
    // Merge all consecutive routine-free assistant rows belonging to the same turn
    // (including multi-step turns where the model emits progress text alongside tool calls).
    const canMerge =
      last &&
      last.kind === "assistant" &&
      !msg.routineTitle &&
      !last.routineTitle &&
      !last.turnStatus;

    const target: GroupedAssistantTurn = canMerge
      ? last
      : {
          kind: "assistant",
          id: msg.id,
          content: "",
          images: [],
          captions: {},
          timestamp: msg.timestamp,
          startTs: msg.routineTitle
            ? undefined
            : msg.streaming && msg.timestamp
              ? msg.timestamp
              : pendingUserTs,
          model: msg.model,
          routineTitle: msg.routineTitle,
          streaming: Boolean(msg.streaming),
          compacted: Boolean(msg.compacted),
          workEntries: [],
          totalTools: 0,
          totalThoughts: 0,
          toolNames: [],
        };

    if (canMerge && !msg.compacted) target.compacted = false;
    if (!canMerge) {
      turns.push(target);
      if (!msg.routineTitle) pendingUserTs = undefined;
    }

    if (msg.reasoning && msg.reasoning.trim()) {
      target.workEntries.push({
        kind: "thought",
        id: `${msg.id}-thought`,
        text: msg.reasoning.trim(),
      });
      target.totalThoughts += 1;
    }

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const prevEntry = target.workEntries[target.workEntries.length - 1];
      if (prevEntry && prevEntry.kind === "tools") {
        prevEntry.tools = [...prevEntry.tools, ...msg.toolCalls];
      } else {
        target.workEntries.push({
          kind: "tools",
          id: `${msg.id}-tools`,
          tools: [...msg.toolCalls],
        });
      }
      target.totalTools += msg.toolCalls.length;
      for (const tc of msg.toolCalls) {
        const label = tc.title || tc.name;
        if (label && !target.toolNames.includes(label)) {
          target.toolNames.push(label);
        }
      }
    }

    if (msg.images && msg.images.length > 0) {
      for (const img of msg.images) {
        if (!img) continue;
        const norm = resolveMediaUrl(img);
        if (!target.images.some((u) => resolveMediaUrl(u) === norm)) {
          target.images.push(img);
        }
      }
    }

    if (msg.content && msg.content.trim()) {
      const { cleanText, mediaUrls, captions } = splitInlineMedia(msg.content);
      Object.assign(target.captions, captions);
      for (const mUrl of mediaUrls) {
        const norm = resolveMediaUrl(mUrl);
        if (!target.images.some((u) => resolveMediaUrl(u) === norm)) {
          target.images.push(mUrl);
        }
      }
      if (cleanText) {
        target.content = target.content
          ? `${target.content}\n\n${cleanText}`
          : cleanText;
      }
    }

    if (msg.timestamp) target.timestamp = msg.timestamp;
    if (msg.model) target.model = msg.model;
    if (msg.quotaDelta) target.quotaDelta = msg.quotaDelta;
    if (msg.streaming) target.streaming = true;
    if (msg.turnStatus) {
      target.turnStatus = msg.turnStatus;
    } else if (msg.interrupted && !target.turnStatus) {
      target.turnStatus = { kind: "interrupted", label: "Interrupted" };
    }
  }

  return turns;
}

function dayKey(ts?: number): string {
  if (!ts) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDayLabel(ts?: number): string {
  if (!ts) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((today - target) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function mapToolStatus(status: string): ChatToolCallStatus {
  if (status === "in_progress") return "running";
  if (status === "pending") return "pending";
  if (status === "failed" || status === "error") return "error";
  return "complete";
}

function toAstryxToolCalls(items: ToolCallItem[]): ChatToolCallItem[] {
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

function normalizeThoughtText(text: string): string {
  return text
    .replace(/(\*\*[^*\n]+\*\*)(?=\*\*[^*\s])/g, "$1\n\n")
    .replace(/([.!?])(?=\*\*[^*\s])/g, "$1\n\n")
    .trim();
}

function cleanThoughtHeading(raw: string): string {
  return raw
    .replace(/^#+\s*/, "")
    .replace(/^\*\*+/, "")
    .replace(/\*\*+$/, "")
    .replace(/[`*_]+/g, "")
    .replace(/\s+/g, " ")
    .replace(/[:\s]+$/, "")
    .trim();
}

function extractLiveThoughtHeading(workEntries: WorkEntry[]): string {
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

function countTurnThoughts(turn: GroupedAssistantTurn): number {
  let headings = 0;
  for (const entry of turn.workEntries) {
    if (entry.kind !== "thought" || !entry.text.trim()) continue;
    const matches = normalizeThoughtText(entry.text).match(/(?:^|\n)\*\*[^*\n]+/g);
    headings += matches ? matches.length : 1;
  }
  return headings || turn.totalThoughts;
}

function firstThoughtLine(text: string, streaming = false): string {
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

function renderInlineThought(line: string): React.ReactNode {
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

function formatTurnQuotaDelta(qd?: TurnQuotaDelta | null): string {
  if (!qd) return "";
  const d5 = typeof qd.delta5h === "number" && qd.delta5h >= 0.1 ? qd.delta5h : 0;
  const d7 = typeof qd.delta7d === "number" && qd.delta7d >= 0.1 ? qd.delta7d : 0;
  if (d5 > 0 && d7 > 0) return `-${fmtDeltaNum(d5)}%·-${fmtDeltaNum(d7)}%w`;
  if (d5 > 0) return `-${fmtDeltaNum(d5)}%`;
  if (d7 > 0) return `-${fmtDeltaNum(d7)}%w`;
  return "";
}

function quotaDeltaSeverity(qd?: TurnQuotaDelta | null): "hi" | "mid" | "lo" {
  const d5 = qd?.delta5h ?? 0;
  const d7 = qd?.delta7d ?? 0;
  if (d5 >= 15 || d7 >= 10) return "hi";
  if (d5 >= 5 || d7 >= 4) return "mid";
  return "lo";
}

function quotaDeltaTooltip(qd?: TurnQuotaDelta | null): string {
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

function formatWorked(ms: number): string {
  if (ms < 1000) return "<1s";
  return formatDuration(Math.round(ms / 1000) * 1000).replace(/\.0s$/, "s");
}

/**
 * T3-style "Worked for 2m 5s ›" header. Thoughts and tool calls stay hidden
 * until it's opened; while live it shows the elapsed time and current tool.
 */
// Remember which "Worked for" dropdowns you opened, so they stay open when the live
// stream is swapped for the saved transcript (that remounts the row) or new work arrives.
const openWorkDrawers = new Set<string>();

function workDrawerKey(turn: GroupedAssistantTurn): string {
  const ts = turn.startTs ?? turn.timestamp ?? 0;
  return `w${Math.round(toMs(ts) / 15000)}`;
}

const TICKER_KEYS = ["command", "CommandLine", "code", "path", "Path", "file_path", "url", "query", "pattern", "name"];

function fileBasename(rawPath?: string | null): string {
  if (!rawPath) return "";
  const cleaned = rawPath.trim().replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

/** Crisp 13px language/file-type icon shown beside the filename in the live green code tape. */
function FileTypeLogo({ path }: { path?: string | null }) {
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
function LiveCodeTape({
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

function extractWriteToolPreview(tc: ToolCallItem): { path: string; text: string } | null {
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
function toolTickerText(tc: ToolCallItem): string {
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
const CodeTicker = memo(function CodeTicker({ text }: { text: string }) {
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

const WorkedToolGroup = memo(function WorkedToolGroup({ tools }: { tools: ToolCallItem[] }) {
  const calls = useMemo(() => toAstryxToolCalls(tools), [tools]);
  return (
    <div className="jord-work-tools">
      <ChatToolCalls calls={calls} defaultIsExpanded />
    </div>
  );
});

const WorkedFor = memo(function WorkedFor({
  turn,
  desktop,
  liveActivity,
  liveToolStream,
  prompt,
  onRespondPrompt,
}: {
  turn: GroupedAssistantTurn;
  desktop: boolean;
  liveActivity?: StreamActivity;
  liveToolStream?: LiveToolStream | null;
  prompt?: GatewayServerRequest | null;
  onRespondPrompt?: (requestId: string, result: Record<string, unknown>) => void;
}) {
  const waiting = Boolean(turn.streaming && prompt && onRespondPrompt);
  const waitSince = prompt?.createdAt ? toMs(prompt.createdAt) : undefined;
  const waitedMs = useElapsed(waitSince, waiting);
  const drawerKey = workDrawerKey(turn);
  const [isOpen, setIsOpenState] = useState(() => openWorkDrawers.has(drawerKey) || openWorkDrawers.has(turn.id));
  const setIsOpen = (next: boolean) => {
    if (next) {
      if (openWorkDrawers.size > 60) {
        const first = openWorkDrawers.values().next().value;
        if (first !== undefined) openWorkDrawers.delete(first);
      }
      openWorkDrawers.add(drawerKey);
      openWorkDrawers.add(turn.id);
    } else {
      openWorkDrawers.delete(drawerKey);
      openWorkDrawers.delete(turn.id);
    }
    setIsOpenState(next);
  };
  const startMs = turn.startTs ? toMs(turn.startTs) : turn.timestamp ? toMs(turn.timestamp) : undefined;
  const elapsed = useElapsed(startMs, turn.streaming);

  const activeTool = useMemo(() => {
    for (let i = turn.workEntries.length - 1; i >= 0; i--) {
      const e = turn.workEntries[i];
      if (e.kind === "tools" && e.tools.length) {
        const running = [...e.tools].reverse().find((t) => t.status === "in_progress" || t.status === "pending");
        if (running) return running;
      }
    }
    return null as ToolCallItem | null;
  }, [turn.workEntries]);

  const thoughtHeading = useMemo(
    () => (turn.streaming ? extractLiveThoughtHeading(turn.workEntries) : ""),
    [turn.streaming, turn.workEntries],
  );
  const toolCount = turn.totalTools;
  const thoughtCount = useMemo(() => countTurnThoughts(turn), [turn]);

  const activeStream = turn.streaming && !waiting ? liveToolStream ?? null : null;
  const tickerTool = turn.streaming && !waiting && !activeStream ? activeTool : null;
  const writePreview = tickerTool ? extractWriteToolPreview(tickerTool) : null;
  const tickerText = tickerTool && !writePreview ? toolTickerText(tickerTool) : "";
  const hasTape = Boolean(activeStream || writePreview || (tickerText && tickerTool));
  const liveHeadline = waiting
    ? ""
    : turn.streaming
      ? liveActivity === "writing" && !hasTape
        ? "Drafting response"
        : thoughtHeading
      : "";

  let label: string;
  if (waiting) {
    label = waitSince ? `Waiting on you · ${formatWorked(waitedMs)}` : "Waiting on you";
  } else if (turn.streaming) {
    if (liveHeadline || hasTape) {
      label = startMs ? formatWorked(elapsed) : "Working";
    } else {
      label = startMs ? `Working for ${formatWorked(elapsed)}` : "Working";
    }
  } else {
    const doneMs = startMs ? toMs(turn.timestamp) - startMs : 0;
    label = doneMs > 0 ? `Worked for ${formatWorked(doneMs)}` : "Worked";
  }
  const waitingTag = waiting
    ? prompt?.method === "approval"
      ? "needs your ok"
      : prompt?.method === "clarify"
        ? "has a question"
        : "needs your input"
    : "";
  // Browsing this turn? Peek at the page, preferring the site the latest browser call touched.
  const browserHint = useMemo(() => {
    if (!turn.streaming) return null;
    let used = false;
    for (let i = turn.workEntries.length - 1; i >= 0; i--) {
      const e = turn.workEntries[i];
      if (e.kind !== "tools") continue;
      for (let j = e.tools.length - 1; j >= 0; j--) {
        const t = e.tools[j];
        if (!/browser|navigate/i.test(t.name || "")) continue;
        used = true;
        const m = JSON.stringify(t.args ?? "").match(/https?:\/\/(?:www\.)?([a-z0-9.-]+\.[a-z]{2,})/i);
        if (m) return m[1];
      }
    }
    return used ? "" : null;
  }, [turn.streaming, turn.workEntries]);

  return (
    <div className={`jord-worked${isOpen ? " is-open" : ""}${turn.streaming ? " is-live" : ""}${waiting ? " is-waiting" : ""}`}>
      {desktop ? (
        <DesktopWorkLog
          entries={turn.workEntries}
          live={turn.streaming}
          waiting={waiting}
          expanded={isOpen}
          onToggle={() => setIsOpen(!isOpen)}
          elapsed={waiting ? (waitSince ? formatWorked(waitedMs) : "") : turn.streaming ? (startMs ? formatWorked(elapsed) : "") : label}
          headline={liveHeadline}
          fileIcon={FileTypeLogo}
          current={activeTool}
          stream={activeStream ?? (writePreview && tickerTool ? { ...writePreview, tool: tickerTool.name, mode: "write" } : null)}
          quota={turn.streaming && formatTurnQuotaDelta(turn.quotaDelta) ? (
            <span className={`jord-worked-quota is-${quotaDeltaSeverity(turn.quotaDelta)}`} title={quotaDeltaTooltip(turn.quotaDelta)}>
              {formatTurnQuotaDelta(turn.quotaDelta)}
            </span>
          ) : null}
          thoughtTitle={(text, live) => renderInlineThought(firstThoughtLine(text, live))}
          thoughtBody={(text, live) => (
            <ChatMarkdown kind="thought" isStreaming={live} density="compact" headingLevelStart={4} contentWidth="100%" plugins={MARKDOWN_PLUGINS}>
              {normalizeThoughtText(text).replace(/^\*\*[^*\n]+\*\*\s*\n+(?=\S)/, "")}
            </ChatMarkdown>
          )}
        />
      ) : (
        <button
          type="button"
          className="jord-worked-trigger"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
        >
          {waiting ? <span className="jord-waiting-dot" aria-hidden="true" /> : turn.streaming ? <Spinner size="sm" /> : null}
          <span className={waiting ? "jord-worked-label is-waiting" : turn.streaming ? "jord-status-shimmer jord-worked-label" : "jord-worked-label"}>
            {label}
          </span>
          {liveHeadline ? (
            <span
              className={`jord-worked-thought${hasTape ? " is-with-ticker" : ""}`}
              title={liveHeadline}
            >
              {liveHeadline}
            </span>
          ) : null}
          {activeStream ? (
            <LiveCodeTape
              path={activeStream.path}
              text={activeStream.text}
              isWrite={activeStream.mode === "write"}
              streaming
            />
          ) : writePreview ? (
            <LiveCodeTape
              path={writePreview.path}
              text={writePreview.text}
              isWrite
              streaming
            />
          ) : tickerText && tickerTool ? (
            <span className="jord-ticker-wrap">
              {(() => {
                const n = (tickerTool.name || "").toLowerCase();
                const Icon = /browser|web|navigate|vision/.test(n)
                  ? Globe
                  : /code|exec|python|patch|write|edit/.test(n)
                    ? Code2
                    : /read|file|search/.test(n)
                      ? FileText
                      : SquareTerminal;
                return <Icon size={12} className="jord-ticker-icon" />;
              })()}
              <CodeTicker text={tickerText} />
            </span>
          ) : !liveHeadline ? (
            <span className="jord-ticker-spacer" />
          ) : null}
          {waitingTag ? (
            <span className="jord-live-comment is-waiting" title={waitingTag}>
              # {waitingTag}
            </span>
          ) : (
            <>
              {turn.streaming && formatTurnQuotaDelta(turn.quotaDelta) ? (
                <span
                  className={`jord-worked-quota is-${quotaDeltaSeverity(turn.quotaDelta)}`}
                  title={quotaDeltaTooltip(turn.quotaDelta)}
                >
                  {formatTurnQuotaDelta(turn.quotaDelta)}
                </span>
              ) : null}
              {toolCount > 0 || thoughtCount > 0 ? (
                <span className="jord-worked-count">
                  {toolCount > 0 ? (
                    <span className="jord-worked-stat">
                      <Wrench size={11} className="jord-worked-stat-ico" aria-hidden="true" />
                      <span>{toolCount}</span>
                      <span className="jord-worked-stat-unit">{toolCount === 1 ? "tool" : "tools"}</span>
                    </span>
                  ) : null}
                  {toolCount > 0 && thoughtCount > 0 ? (
                    <span className="jord-worked-stat-sep" aria-hidden="true">·</span>
                  ) : null}
                  {thoughtCount > 0 ? (
                    <span className="jord-worked-stat">
                      <Brain size={11.5} className="jord-worked-stat-ico" aria-hidden="true" />
                      <span>{thoughtCount}</span>
                      <span className="jord-worked-stat-unit">{thoughtCount === 1 ? "thought" : "thoughts"}</span>
                    </span>
                  ) : null}
                </span>
              ) : null}
            </>
          )}
          <ChevronRight size={14} className="jord-worked-chevron" />
        </button>
      )}
      {waiting && prompt && onRespondPrompt ? (
        <div className="jord-turn-prompt">
          {TAKEOVER_RE.test(requestText(prompt)) ? (
            <button
              type="button"
              className="jord-takeover-btn"
              onClick={() => window.dispatchEvent(new CustomEvent("jord:open-screen"))}
            >
              <Monitor size={13} /> Take over in Live Screen
            </button>
          ) : null}
          <PromptCard request={prompt} onRespond={onRespondPrompt} />
        </div>
      ) : null}
      {browserHint !== null ? <BrowserPeek hint={browserHint} /> : null}
      {!desktop && isOpen ? (
        <div className="jord-work-rail">
          {turn.workEntries.map((entry, entryIdx) =>
            entry.kind === "thought" ? (
              <div key={entry.id} className="jord-work-thought">
                <Collapsible
                  defaultIsOpen={false}
                  trigger={
                    <HStack
                      gap={1.5}
                      align="center"
                      style={{ minWidth: 0, flex: 1, maxWidth: "100%", overflow: "hidden" }}
                    >
                      <Brain
                        size={13}
                        style={{ flexShrink: 0, color: "var(--color-text-secondary)", opacity: 0.75 }}
                      />
                      <Text
                        type="supporting"
                        color="secondary"
                        style={{
                          fontSize: "12px",
                          lineHeight: 1.35,
                          minWidth: 0,
                          flex: 1,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {renderInlineThought(firstThoughtLine(entry.text, turn.streaming && entryIdx === turn.workEntries.length - 1))}
                      </Text>
                    </HStack>
                  }
                >
                  <Blockquote>
                    <div className="jord-thought-md">
                      <ChatMarkdown
                        kind="thought"
                        isStreaming={turn.streaming && entryIdx === turn.workEntries.length - 1}
                        density="compact"
                        headingLevelStart={4}
                        contentWidth="100%"
                        plugins={MARKDOWN_PLUGINS}
                      >
                        {normalizeThoughtText(entry.text)}
                      </ChatMarkdown>
                    </div>
                  </Blockquote>
                </Collapsible>
              </div>
            ) : (
              <WorkedToolGroup key={entry.id} tools={entry.tools} />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
});

function workEntriesSig(entries: WorkEntry[]): string {
  if (!entries.length) return "";
  const last = entries[entries.length - 1];
  if (last.kind === "thought") return `t:${entries.length}:${last.text.length}`;
  const lastTool = last.tools[last.tools.length - 1];
  return `c:${entries.length}:${last.tools.length}:${lastTool?.id || ""}:${lastTool?.status || ""}:${lastTool?.output?.length || 0}`;
}

const AssistantTurnRow = memo(
  function AssistantTurnRow({
    turn,
    fallbackModel,
    mdComponents,
    onOpenImage,
    showAvatar,
    compactMobile,
    hideTimestamp,
    hideModel,
    agentBot,
    liveActivity,
    liveToolStream,
    prompt,
    onRespondPrompt,
    retryPrompt,
    models,
    onRetry,
    onForkChat,
  }: {
    liveActivity?: StreamActivity;
    liveToolStream?: LiveToolStream | null;
    prompt?: GatewayServerRequest | null;
    onRespondPrompt?: (requestId: string, result: Record<string, unknown>) => void;
    agentBot?: BotProfile | null;
    turn: GroupedAssistantTurn;
    fallbackModel: string;
    mdComponents: Partial<MarkdownComponents>;
    onOpenImage: (media: LightboxMedia) => void;
    showAvatar: boolean;
    compactMobile?: boolean;
    hideTimestamp?: boolean;
    hideModel?: boolean;
    retryPrompt?: string | null;
    models?: ModelOption[];
    onRetry?: (promptText: string, modelId?: string) => void;
    onForkChat?: (opts?: { modelId?: string; promptText?: string }) => void;
  }) {
    const showToast = useToast();
    const [copied, setCopied] = useState(false);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [retryOpen, setRetryOpen] = useState(false);
    const [retrySearch, setRetrySearch] = useState("");

    const copyMessage = async () => {
      if (!turn.content) return;
      try {
        if (!nativeBridge.copy(turn.content)) {
          await navigator.clipboard.writeText(turn.content);
        }
        setCopied(true);
        showToast({ body: "Copied response", type: "info" });
        window.setTimeout(() => setCopied(false), 1600);
      } catch {
        showToast({ body: "Clipboard unavailable", type: "error" });
      }
    };

    const hasWork = turn.workEntries.length > 0;
    const resolvedModel = turn.model || fallbackModel;
    const quotaText = formatTurnQuotaDelta(turn.quotaDelta);
    const hasFooterItems = Boolean(turn.content || resolvedModel);

    let actionButtons: ReactNode = null;
    if (!turn.streaming && hasFooterItems) {
      let detailsPopoverContent: ReactNode = null;
      if (detailsOpen) {
        const workParts: string[] = [];
        if (turn.totalTools > 0) {
          workParts.push(`${turn.totalTools} ${turn.totalTools === 1 ? "tool" : "tools"}`);
        }
        if (turn.totalThoughts > 0) {
          workParts.push(`${turn.totalThoughts} ${turn.totalThoughts === 1 ? "thought" : "thoughts"}`);
        }
        detailsPopoverContent = (
          <div style={{ minWidth: 210 }}>
            <MetadataList columns="single">
              <MetadataListItem label="Model">
                {friendlyModelName(resolvedModel)}
              </MetadataListItem>
              <MetadataListItem label="Time">
                <Timestamp value={toIsoTimestamp(turn.timestamp)} format="date_time" />
              </MetadataListItem>
              {workParts.length > 0 ? (
                <MetadataListItem label="Steps">
                  {workParts.join(" · ")}
                </MetadataListItem>
              ) : null}
              {quotaText ? (
                <MetadataListItem label="Pool">
                  {quotaDeltaTooltip(turn.quotaDelta) || quotaText}
                </MetadataListItem>
              ) : null}
            </MetadataList>
          </div>
        );
      }

      let retryPopoverContent: ReactNode = null;
      if (retryOpen && retryPrompt && onRetry) {
        const rq = retrySearch.trim().toLowerCase();
        const filteredModels = (models || [])
          .filter((m) => {
            if (!rq) return true;
            const hay = `${friendlyModelName(m.id)} ${m.id} ${m.name}`.toLowerCase();
            return hay.includes(rq);
          })
          .slice(0, 14);
        retryPopoverContent = (
          <div className="jord-retry-menu">
            <button
              type="button"
              className="jord-retry-item is-primary"
              onClick={() => {
                setRetryOpen(false);
                onRetry(retryPrompt);
              }}
            >
              <RotateCcw size={13} />
              <span>Retry with {friendlyModelName(resolvedModel)}</span>
            </button>
            {onForkChat ? (
              <button
                type="button"
                className="jord-retry-item"
                onClick={() => {
                  setRetryOpen(false);
                  onForkChat({ promptText: retryPrompt });
                }}
              >
                <GitFork size={13} />
                <span>Fork &amp; retry in new branch</span>
              </button>
            ) : null}
            {models && models.length > 0 ? (
              <>
                <div className="jord-retry-sep" />
                <input
                  type="text"
                  className="jord-retry-search"
                  placeholder="Retry with another model…"
                  value={retrySearch}
                  onChange={(e) => setRetrySearch(e.target.value)}
                />
                <div className="jord-retry-list">
                  {filteredModels.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="jord-retry-item"
                      onClick={() => {
                        setRetryOpen(false);
                        setRetrySearch("");
                        onRetry(retryPrompt, m.id);
                      }}
                    >
                      <ProviderLogo model={m.id} size={13} />
                      <span className="jord-retry-item-label">{friendlyModelName(m.id)}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </div>
        );
      }

      actionButtons = (
        <span className="jord-msg-actions">
          {turn.content ? (
            <IconButton
              label="Copy message"
              variant="ghost"
              size="sm"
              icon={copied ? <Check size={compactMobile ? 13 : 14} /> : <Copy size={compactMobile ? 13 : 14} />}
              onClick={copyMessage}
            />
          ) : null}
          {retryPrompt && onRetry ? (
            <Popover
              placement="above"
              alignment={compactMobile ? "end" : "start"}
              label="Retry or switch model"
              isOpen={retryOpen}
              onOpenChange={(next) => {
                setRetryOpen(next);
                if (!next) setRetrySearch("");
              }}
              content={retryPopoverContent}
            >
              <IconButton
                label="Retry with model"
                variant="ghost"
                size="sm"
                icon={<RotateCcw size={compactMobile ? 12.5 : 13.5} />}
              />
            </Popover>
          ) : null}
          {onForkChat ? (
            <IconButton
              label="Fork chat into a new branch"
              variant="ghost"
              size="sm"
              icon={<GitFork size={compactMobile ? 12.5 : 13.5} />}
              onClick={() => onForkChat()}
            />
          ) : null}
          <Popover
            placement="above"
            alignment={compactMobile ? "end" : "start"}
            label="Message details"
            isOpen={detailsOpen}
            onOpenChange={setDetailsOpen}
            content={detailsPopoverContent}
          >
            <IconButton
              label="Message details"
              variant="ghost"
              size="sm"
              icon={compactMobile ? <MoreHorizontal size={14.5} /> : <Settings size={13.5} />}
            />
          </Popover>
        </span>
      );
    }

    const showMobileTime = !hideTimestamp;
    const showMobileModel = !hideModel && Boolean(resolvedModel);

    return (
      <ChatMessage
        sender="assistant"
        data-jord-turn={turn.id}
        avatar={
          showAvatar ? (
            <AgentAtWork bot={agentBot} model={resolvedModel} size={36} working={turn.streaming} />
          ) : undefined
        }
      >
        <ChatMessageBubble
          variant="ghost"
          width="100%"
          metadata={
            !turn.streaming ? (
              compactMobile ? (
                <ChatMessageMetadata
                  className="jord-msg-meta-mobile"
                  footer={
                    <div className="jord-msg-meta-row">
                      <span className="jord-msg-meta-left">
                        {showMobileTime ? (
                          <Timestamp value={toIsoTimestamp(turn.timestamp)} format="time" />
                        ) : null}
                        {showMobileTime && showMobileModel ? (
                          <span className="jord-msg-meta-sep" aria-hidden="true">·</span>
                        ) : null}
                        {showMobileModel ? (
                          <span className="jord-msg-model">
                            <ProviderLogo model={resolvedModel} size={13} />
                            {friendlyModelName(resolvedModel)}
                          </span>
                        ) : null}
                        {quotaText ? (
                          <span
                            className={`jord-msg-quota is-${quotaDeltaSeverity(turn.quotaDelta)}`}
                            title={quotaDeltaTooltip(turn.quotaDelta)}
                          >
                            {showMobileTime || showMobileModel ? (
                              <span className="jord-msg-quota-dot" aria-hidden="true">·</span>
                            ) : null}
                            {quotaText}
                          </span>
                        ) : null}
                      </span>
                      {hasFooterItems ? actionButtons : null}
                    </div>
                  }
                />
              ) : (
                <ChatMessageMetadata
                  timestamp={
                    <Timestamp value={toIsoTimestamp(turn.timestamp)} format="time" />
                  }
                  footer={
                    hasFooterItems ? (
                      <HStack gap={0.5} align="center">
                        <span className="jord-msg-model">
                          {!showAvatar ? <ProviderLogo model={resolvedModel} size={14} /> : null}
                          {friendlyModelName(resolvedModel)}
                        </span>
                        {quotaText ? (
                          <span
                            className={`jord-msg-quota is-${quotaDeltaSeverity(turn.quotaDelta)}`}
                            title={quotaDeltaTooltip(turn.quotaDelta)}
                          >
                            <span className="jord-msg-quota-dot" aria-hidden="true">·</span>
                            {quotaText}
                          </span>
                        ) : null}
                        {actionButtons}
                      </HStack>
                    ) : undefined
                  }
                />
              )
            ) : undefined
          }
        >
        <VStack gap={2} className="jord-assistant-turn">
          {turn.routineTitle ? (
            <Badge
              label={turn.routineTitle}
              variant="info"
              icon={<Clock size={12} />}
            />
          ) : null}

          {hasWork || prompt || liveToolStream || (!compactMobile && turn.streaming && !turn.content) ? (
            <WorkedFor
              desktop={!compactMobile}
              turn={turn}
              liveActivity={liveActivity}
              liveToolStream={liveToolStream}
              prompt={prompt}
              onRespondPrompt={onRespondPrompt}
            />
          ) : null}

          {turn.content ? (
            <ChatMarkdown
              isStreaming={turn.streaming}
              autolink="gfm"
              density="default"
              headingLevelStart={3}
              contentWidth="100%"
              plugins={MARKDOWN_PLUGINS}
              components={mdComponents}
            >
              {turn.content}
            </ChatMarkdown>
          ) : compactMobile && turn.streaming && !hasWork && !liveToolStream ? (
            <HStack gap={2} align="center">
              <Spinner size="sm" />
              <span
                className="jord-status-shimmer"
                style={{ fontSize: "12.5px", fontWeight: 500, lineHeight: 1.3 }}
              >
                Thinking…
              </span>
            </HStack>
          ) : null}

          {turn.turnStatus && !turn.streaming ? (
            <div
              className={`jord-turn-status ${
                turn.turnStatus.kind === "error"
                  ? "jord-turn-status-error"
                  : "jord-turn-status-interrupted"
              }`}
              role="status"
            >
              {turn.turnStatus.kind === "error" ? (
                <AlertCircle size={13} className="jord-turn-status-icon" />
              ) : (
                <Square size={10} className="jord-turn-status-icon" />
              )}
              <span className="jord-turn-status-body">
                <span className="jord-turn-status-label">{turn.turnStatus.label}</span>
                {turn.turnStatus.detail ? (
                  <span className="jord-turn-status-detail"> · {turn.turnStatus.detail}</span>
                ) : null}
              </span>
            </div>
          ) : null}

          {turn.images.length > 0 ? (
            <div className="jord-assistant-media-list">
              {turn.images.map((rawUrl, i) => {
                const resolved = resolveMediaUrl(rawUrl);
                if (isVideoUrl(rawUrl)) {
                  return (
                    <video
                      key={`${turn.id}-vid-${i}`}
                      src={resolved}
                      controls
                      playsInline
                      preload="metadata"
                      className="jord-chat-video"
                    />
                  );
                }
                const caption = turn.captions[resolved];
                const imgBtn = (
                  <button
                    key={`${turn.id}-img-${i}`}
                    type="button"
                    className="jord-md-img-btn"
                    aria-label={caption ? `Open ${caption}` : "Open image"}
                    onClick={() => onOpenImage({ src: resolved, alt: caption || "Image", caption })}
                  >
                    <img src={resolved} alt={caption || "Shared media"} loading="lazy" />
                  </button>
                );
                if (!caption) return imgBtn;
                return (
                  <figure key={`${turn.id}-fig-${i}`} className="jord-media-figure">
                    {imgBtn}
                    <figcaption className="jord-media-caption">↳ {caption}</figcaption>
                  </figure>
                );
              })}
            </div>
          ) : null}
        </VStack>
      </ChatMessageBubble>
    </ChatMessage>
  );
},
  (prev, next) =>
    !prev.turn.streaming &&
    !next.turn.streaming &&
    prev.turn.id === next.turn.id &&
    prev.turn.content === next.turn.content &&
    prev.turn.totalTools === next.turn.totalTools &&
    prev.turn.totalThoughts === next.turn.totalThoughts &&
    workEntriesSig(prev.turn.workEntries) === workEntriesSig(next.turn.workEntries) &&
    prev.turn.images.length === next.turn.images.length &&
    prev.turn.images.every((u, i) => u === next.turn.images[i]) &&
    prev.turn.model === next.turn.model &&
    prev.turn.routineTitle === next.turn.routineTitle &&
    prev.turn.turnStatus?.kind === next.turn.turnStatus?.kind &&
    prev.turn.turnStatus?.label === next.turn.turnStatus?.label &&
    prev.turn.turnStatus?.detail === next.turn.turnStatus?.detail &&
    formatTurnQuotaDelta(prev.turn.quotaDelta) === formatTurnQuotaDelta(next.turn.quotaDelta) &&
    prev.fallbackModel === next.fallbackModel &&
    prev.turn.timestamp === next.turn.timestamp &&
    prev.turn.startTs === next.turn.startTs &&
    prev.showAvatar === next.showAvatar &&
    prev.compactMobile === next.compactMobile &&
    prev.hideTimestamp === next.hideTimestamp &&
    prev.hideModel === next.hideModel &&
    prev.agentBot === next.agentBot &&
    prev.liveActivity === next.liveActivity &&
    prev.liveToolStream === next.liveToolStream &&
    prev.prompt === next.prompt &&
    prev.onRespondPrompt === next.onRespondPrompt &&
    prev.retryPrompt === next.retryPrompt &&
    prev.models === next.models &&
    prev.onRetry === next.onRetry &&
    prev.onForkChat === next.onForkChat &&
    prev.mdComponents === next.mdComponents &&
    prev.onOpenImage === next.onOpenImage,
);

function resolveNoteBot(
  note: NonNullable<ChatMessageItem["eventNote"]>,
  bots?: BotProfile[],
): BotProfile | null {
  if (!bots || bots.length === 0) return null;
  const wantHandle = (note.handle || "").trim().replace(/^@/, "").toLowerCase();
  const wantActor = (note.actor || "").trim().toLowerCase();
  for (const b of bots) {
    const id = (b.id || "").toLowerCase();
    const prof = (b.profile || "").toLowerCase();
    const handle = (b.handle || "").toLowerCase();
    const name = (b.name || "").toLowerCase();
    if (
      (wantHandle &&
        (wantHandle === handle ||
          wantHandle === id ||
          wantHandle === prof ||
          (wantHandle === "hermes" && (id === "jord" || prof === "default")))) ||
      (wantActor && (wantActor === name || wantActor === id))
    ) {
      return b;
    }
  }
  return null;
}

const UserMessageRow = memo(function UserMessageRow({
  message,
  mdComponents,
  onOpenImage,
  bots,
  hideTimestamp,
  onEditResend,
  onForkWithPrompt,
}: {
  message: ChatMessageItem;
  mdComponents: Partial<MarkdownComponents>;
  onOpenImage: (media: LightboxMedia) => void;
  bots?: BotProfile[];
  hideTimestamp?: boolean;
  onEditResend?: (text: string) => void;
  onForkWithPrompt?: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const note = message.eventNote;

  // Option D — Whisper Strip (soft full-width tint, no border, real bot avatar)
  if (note && (note.kind === "bot_reply" || note.kind === "system_note")) {
    const actorBot = note.kind === "bot_reply" ? resolveNoteBot(note, bots) : null;
    const actorName = actorBot?.name || note.actor;
    const restLabel =
      actorName && note.label.toLowerCase().startsWith(actorName.toLowerCase())
        ? note.label.slice(actorName.length).trim()
        : null;
    return (
      <div className="jord-whisper-row" data-jord-turn={message.id}>
        <div className="jord-whisper-strip" data-status={note.status || "ok"}>
          <span className="jord-whisper-left">
            {note.kind === "bot_reply" ? (
              <span className="jord-whisper-av">
                <BotAvatar
                  bot={
                    actorBot ??
                    ({
                      id: note.handle || "bot",
                      name: actorName || "Bot",
                      role: "",
                      status: "ready",
                      engine: "hermes",
                      color: "#6366f1",
                      description: "",
                    } as BotProfile)
                  }
                  size={22}
                  still
                />
              </span>
            ) : (
              <Check size={13} className="jord-whisper-icon" />
            )}
            <span className="jord-whisper-text">
              {actorName && restLabel ? (
                <>
                  <b>{actorName}</b> {restLabel}
                </>
              ) : (
                note.label
              )}
            </span>
          </span>
          {message.timestamp ? (
            <span className="jord-whisper-time">
              <Timestamp value={toIsoTimestamp(message.timestamp)} format="time" />
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  if (note && note.kind === "bot_dm") {
    const actorBot = resolveNoteBot(note, bots);
    const actorName = actorBot?.name || note.actor || "Bot";
    const restLabel = note.label.toLowerCase().startsWith(actorName.toLowerCase())
      ? note.label.slice(actorName.length).trim()
      : "messaged";
    return (
      <div className="jord-whisper-row" data-jord-turn={message.id}>
        <div className="jord-whisper-dm">
          <div className="jord-whisper-dm-head">
            <span className="jord-whisper-left">
              <span className="jord-whisper-av">
                <BotAvatar
                  bot={
                    actorBot ??
                    ({
                      id: note.handle || "bot",
                      name: actorName,
                      role: "",
                      status: "ready",
                      engine: "hermes",
                      color: "#3B82F6",
                      description: "",
                    } as BotProfile)
                  }
                  size={22}
                  still
                />
              </span>
              <span className="jord-whisper-text">
                <b>{actorName}</b> {restLabel}
                {note.handle ? <span className="jord-whisper-handle">@{note.handle}</span> : null}
              </span>
            </span>
            {message.timestamp ? (
              <span className="jord-whisper-time">
                <Timestamp value={toIsoTimestamp(message.timestamp)} format="time" />
              </span>
            ) : null}
          </div>
          {note.body || message.content ? (
            <div className="jord-whisper-dm-body">
              <ChatMarkdown
                autolink="gfm"
                density="compact"
                contentWidth="100%"
                plugins={MARKDOWN_PLUGINS}
                components={mdComponents}
              >
                {note.body || message.content}
              </ChatMarkdown>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const submitEdit = (forkBranch = false) => {
    const trimmed = editText.trim();
    if (!trimmed) return;
    setEditing(false);
    if (forkBranch && onForkWithPrompt) onForkWithPrompt(trimmed);
    else onEditResend?.(trimmed);
  };

  return (
    <ChatMessage sender="user" data-jord-turn={message.id}>
      <ChatMessageBubble
        variant="ghost"
        metadata={
          hideTimestamp && !message.steered && !onEditResend ? undefined : (
            <ChatMessageMetadata
              timestamp={
                hideTimestamp && !message.steered ? undefined : message.steered ? (
                  <span className="jord-steer-meta">
                    <span className="jord-steer-tag">Steered</span>
                    <span aria-hidden="true">·</span>
                    <Timestamp value={toIsoTimestamp(message.timestamp)} format="time" />
                  </span>
                ) : (
                  <Timestamp value={toIsoTimestamp(message.timestamp)} format="time" />
                )
              }
              footer={
                onEditResend && message.content && !editing ? (
                  <span className="jord-user-actions">
                    <IconButton
                      label="Edit & resend"
                      variant="ghost"
                      size="sm"
                      icon={<Pencil size={12.5} />}
                      onClick={() => {
                        setEditText(message.content);
                        setEditing(true);
                      }}
                    />
                  </span>
                ) : undefined
              }
            />
          )
        }
      >
        <VStack gap={1.5} align="end">
          {message.images && message.images.length > 0 ? (
            <div className="jord-attachment-grid">
              {message.images.map((uri, i) => {
                const resolved = resolveMediaUrl(uri);
                return (
                  <img
                    key={i}
                    src={resolved}
                    alt="Attachment"
                    className="jord-attachment-img"
                    onClick={() => onOpenImage({ src: resolved, alt: "Attachment" })}
                  />
                );
              })}
            </div>
          ) : null}

          {message.attachments && message.attachments.length > 0 ? (
            <div className="jord-attachment-grid">
              {message.attachments.map((att) => {
                if (att.isImage) {
                  const src = att.localUri || resolveMediaUrl(att.previewUrl);
                  return (
                    <img
                      key={att.id}
                      src={src}
                      alt={att.name}
                      className="jord-attachment-img"
                      onClick={() => onOpenImage({ src, alt: att.name, caption: att.name })}
                    />
                  );
                }
                return <Token key={att.id} label={att.name} size="sm" />;
              })}
            </div>
          ) : null}

          {editing ? (
            <div className="jord-user-edit-box">
              <textarea
                className="jord-user-edit-input"
                rows={Math.min(8, Math.max(2, editText.split("\n").length))}
                value={editText}
                autoFocus
                onChange={(e) => setEditText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setEditing(false);
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    submitEdit(false);
                  }
                }}
              />
              <div className="jord-user-edit-actions">
                <button
                  type="button"
                  className="jord-user-edit-btn"
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </button>
                {onForkWithPrompt ? (
                  <button
                    type="button"
                    className="jord-user-edit-btn"
                    disabled={!editText.trim()}
                    onClick={() => submitEdit(true)}
                  >
                    <GitFork size={12} /> Fork &amp; send
                  </button>
                ) : null}
                <button
                  type="button"
                  className="jord-user-edit-btn is-primary"
                  disabled={!editText.trim()}
                  onClick={() => submitEdit(false)}
                >
                  Resend
                </button>
              </div>
            </div>
          ) : message.content ? (
            <div className="jord-user-turn-text">
              <ChatMarkdown
                kind="user"
                autolink="gfm"
                density="compact"
                contentWidth="100%"
                plugins={MARKDOWN_PLUGINS}
                components={mdComponents}
              >
                {message.content}
              </ChatMarkdown>
            </div>
          ) : null}
        </VStack>
      </ChatMessageBubble>
    </ChatMessage>
  );
});

function LandingView({
  composer,
  model,
  onPick,
}: {
  composer: React.ReactNode;
  model: string;
  onPick: (prompt: string) => void;
}) {
  const [category, setCategory] = useState<string | null>(null);
  const suggestions = category ? LANDING_SUGGESTIONS[category] : null;
  return (
    <div className="jord-landing">
      <div className="jord-landing-inner">
        <VStack gap={1}>
          <HStack gap={2} align="center">
            <ProviderLogo model={model} size={20} />
            <Text type="large" as="h2">
              {greetingForNow()}
            </Text>
          </HStack>
          <Text type="display-2" as="h1">
            Where should we start?
          </Text>
        </VStack>

        <div className="jord-landing-composer">{composer}</div>

        <VStack gap={5} style={{ paddingInline: "var(--spacing-3)" }}>
          <div className="jord-landing-cats">
            <ToggleButtonGroup label="Category" value={category} onChange={setCategory} size="lg">
              {LANDING_CATEGORIES.map((cat) => (
                <ToggleButton
                  key={cat.key}
                  value={cat.key}
                  label={cat.label}
                  icon={<cat.icon size={15} />}
                />
              ))}
            </ToggleButtonGroup>
          </div>
          {suggestions ? (
            <Grid columns={{ minWidth: 240 }} gap={3}>
              {suggestions.map((sg) => (
                <ClickableCard
                  key={sg.heading}
                  label={sg.heading}
                  variant="muted"
                  padding={3}
                  onClick={() => onPick(sg.prompt)}
                >
                  <VStack gap={0.5}>
                    <Heading level={4}>{sg.heading}</Heading>
                    <Text type="body" color="secondary" size="xsm">
                      {sg.body}
                    </Text>
                  </VStack>
                </ClickableCard>
              ))}
            </Grid>
          ) : null}
        </VStack>
      </div>
    </div>
  );
}

const REASONING_SHORT: Record<string, string> = {
  default: "Auto",
  none: "Off",
  minimal: "Min",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "XHigh",
  max: "Max",
  ultra: "Ultra",
};

const REASONING_FULL: Record<string, string> = {
  default: "Default",
  none: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  ultra: "Ultra",
};

function formatWakeupCountdown(fireAtSec: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.round(fireAtSec - nowMs / 1000));
  if (diffSec < 60) return `in ${diffSec}s`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  if (hrs < 24) return remM > 0 ? `in ${hrs}h ${remM}m` : `in ${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `in ${days}d`;
}

function formatWakeupMeta(w: SessionWakeup): string {
  const parts: string[] = [];
  if (w.everyMinutes && w.everyMinutes > 0) {
    const em = w.everyMinutes;
    const lbl = em >= 60 && em % 60 === 0 ? `${Math.round(em / 60)}h` : `${Math.round(em)}m`;
    const until = w.untilAtLocal ? ` until ${w.untilAtLocal.replace(/\s+[A-Z]{2,5}$/, "")}` : "";
    parts.push(`Every ${lbl}${until}`);
  }
  if (w.cancelOnReplyAfterLocal) {
    parts.push(`Cancels if reply ≥ ${w.cancelOnReplyAfterLocal.replace(/\s+[A-Z]{2,5}$/, "")}`);
  } else if (w.cancelOnUserReply) {
    parts.push("Cancels on reply");
  }
  if ((w.retryCount ?? 0) > 0) {
    parts.push(`Retry ${w.retryCount}/${w.maxRetries ?? 2}`);
  }
  if (w.everyMinutes || w.hopCount > 1) {
    parts.push(`hop ${w.hopCount}/${w.maxHops}`);
  }
  return parts.length > 0 ? parts.join(" · ") : `One-shot · hop ${w.hopCount}/${w.maxHops}`;
}

export interface WakeupUpdatePayload {
  at?: string;
  fire_at?: number;
  reason?: string;
  every_minutes?: number;
  until?: string;
  cancel_on_reply_after?: string;
}

export interface WakeupCreatePayload {
  at?: string;
  reason: string;
  every_minutes?: number;
}

const WakeupStrip = memo(function WakeupStrip({
  wakeups,
  onCreate,
  onUpdate,
  onCancel,
}: {
  wakeups: SessionWakeup[];
  onCreate?: (body: WakeupCreatePayload) => Promise<void> | void;
  onUpdate?: (id: string, body: WakeupUpdatePayload) => Promise<void> | void;
  onCancel?: (id: string) => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [addingNew, setAddingNew] = useState(false);
  const [editTime, setEditTime] = useState("");
  const [editReason, setEditReason] = useState("");
  const [newTime, setNewTime] = useState("30m");
  const [newReason, setNewReason] = useState("");
  const [newEvery, setNewEvery] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (wakeups.length === 0) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, [wakeups.length]);

  useEffect(() => {
    if (expandedId && !wakeups.some((w) => w.id === expandedId)) {
      setExpandedId(null);
      setEditingId(null);
    }
  }, [wakeups, expandedId]);

  if (wakeups.length === 0) return null;

  const visible = showAll ? wakeups : wakeups.slice(0, 1);
  const extraCount = wakeups.length - visible.length;

  const startEdit = (w: SessionWakeup) => {
    setExpandedId(w.id);
    setEditingId(w.id);
    setEditTime(w.fireAtLocal.replace(/\s+[A-Z]{2,5}$/, ""));
    setEditReason(w.reason);
  };

  const commitEdit = async (w: SessionWakeup) => {
    if (!onUpdate || busy) return;
    const nextReason = editReason.trim();
    const nextTime = editTime.trim();
    const origTime = w.fireAtLocal.replace(/\s+[A-Z]{2,5}$/, "");
    const payload: WakeupUpdatePayload = {};
    if (nextReason && nextReason !== w.reason) payload.reason = nextReason;
    if (nextTime && nextTime !== origTime) payload.at = nextTime;
    if (!payload.reason && !payload.at) {
      setEditingId(null);
      return;
    }
    setBusy(true);
    try {
      await onUpdate(w.id, payload);
      setEditingId(null);
    } finally {
      setBusy(false);
    }
  };

  const commitSnooze = async (w: SessionWakeup, mins: number) => {
    if (!onUpdate || busy) return;
    setBusy(true);
    try {
      const baseSec = Math.max(Date.now() / 1000 + 15, w.fireAt);
      await onUpdate(w.id, { fire_at: baseSec + mins * 60 });
    } finally {
      setBusy(false);
    }
  };

  const commitNew = async () => {
    if (!onCreate || busy) return;
    const r = newReason.trim();
    const t = newTime.trim();
    if (!r || !t) return;
    const payload: WakeupCreatePayload = { at: t, reason: r };
    const everyTrim = newEvery.trim().toLowerCase();
    if (everyTrim) {
      const hm = everyTrim.match(/^(\d+(?:\.\d+)?)\s*h$/);
      const mm = everyTrim.match(/^(\d+(?:\.\d+)?)\s*m?$/);
      if (hm) payload.every_minutes = parseFloat(hm[1]) * 60;
      else if (mm) payload.every_minutes = parseFloat(mm[1]);
    }
    setBusy(true);
    try {
      await onCreate(payload);
      setNewReason("");
      setNewEvery("");
      setAddingNew(false);
      setShowAll(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="jord-wakeup-strip" role="status" aria-live="polite">
      {visible.map((w, idx) => {
        const rel = formatWakeupCountdown(w.fireAt, nowMs);
        const isOpen = expandedId === w.id;
        const isEdit = editingId === w.id;
        return (
          <div key={w.id} className="jord-wakeup-item">
            <div
              className="jord-wakeup-row"
              onClick={() => {
                setEditingId(null);
                setExpandedId((prev) => (prev === w.id ? null : w.id));
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setEditingId(null);
                  setExpandedId((prev) => (prev === w.id ? null : w.id));
                }
              }}
              aria-expanded={isOpen}
            >
              <Clock size={12.5} className="jord-wakeup-icon" aria-hidden="true" />
              <span className="jord-wakeup-time">{w.fireAtLocal.replace(/\s+[A-Z]{2,5}$/, "")}</span>
              <span className="jord-wakeup-rel">{rel}</span>
              <span className="jord-wakeup-sep" aria-hidden="true">·</span>
              <span className="jord-wakeup-reason" title={w.reason}>
                {w.reason}
              </span>
              {idx === 0 && extraCount > 0 ? (
                <button
                  type="button"
                  className="jord-wakeup-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAll(true);
                  }}
                >
                  +{extraCount} ▾
                </button>
              ) : null}
              {idx === 0 && showAll && wakeups.length > 1 ? (
                <button
                  type="button"
                  className="jord-wakeup-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAll(false);
                  }}
                >
                  less ▴
                </button>
              ) : null}
              {idx === 0 && onCreate ? (
                <button
                  type="button"
                  className="jord-wakeup-btn jord-wakeup-btn--sky"
                  onClick={(e) => {
                    e.stopPropagation();
                    setAddingNew((prev) => !prev);
                  }}
                  title="Arm a wakeup timer in this chat"
                  aria-label="Arm a new wakeup timer"
                >
                  +
                </button>
              ) : null}
              {!isOpen && !onCreate && onCancel ? (
                <button
                  type="button"
                  className="jord-wakeup-cancel"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCancel(w.id);
                  }}
                  aria-label={`Cancel wakeup: ${w.reason}`}
                >
                  Cancel
                </button>
              ) : null}
            </div>

            {isOpen ? (
              <div className="jord-wakeup-drawer">
                {isEdit ? (
                  <form
                    className="jord-wakeup-edit-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void commitEdit(w);
                    }}
                  >
                    <input
                      type="text"
                      className="jord-wakeup-input jord-wakeup-input--time"
                      value={editTime}
                      onChange={(e) => setEditTime(e.target.value)}
                      placeholder="8:15 AM / 30m"
                      aria-label="Wakeup time"
                    />
                    <input
                      type="text"
                      className="jord-wakeup-input jord-wakeup-input--reason"
                      value={editReason}
                      onChange={(e) => setEditReason(e.target.value)}
                      placeholder="Reason"
                      aria-label="Wakeup reason"
                    />
                    <button type="submit" className="jord-wakeup-btn jord-wakeup-btn--sky" disabled={busy}>
                      Save
                    </button>
                    <button
                      type="button"
                      className="jord-wakeup-btn"
                      onClick={() => setEditingId(null)}
                    >
                      Done
                    </button>
                  </form>
                ) : (
                  <>
                    <span className="jord-wakeup-meta">{formatWakeupMeta(w)}</span>
                    <span className="jord-wakeup-actions">
                      {onUpdate ? (
                        <>
                          <button
                            type="button"
                            className="jord-wakeup-btn"
                            disabled={busy}
                            onClick={() => void commitSnooze(w, 15)}
                          >
                            +15m
                          </button>
                          <button
                            type="button"
                            className="jord-wakeup-btn"
                            disabled={busy}
                            onClick={() => void commitSnooze(w, 60)}
                          >
                            +1h
                          </button>
                          <button
                            type="button"
                            className="jord-wakeup-btn"
                            disabled={busy}
                            onClick={() => startEdit(w)}
                          >
                            Edit
                          </button>
                        </>
                      ) : null}
                      {onCancel ? (
                        <button
                          type="button"
                          className="jord-wakeup-cancel"
                          disabled={busy}
                          onClick={() => onCancel(w.id)}
                        >
                          Cancel
                        </button>
                      ) : null}
                    </span>
                  </>
                )}
              </div>
            ) : null}
          </div>
        );
      })}

      {addingNew && onCreate ? (
        <div className="jord-wakeup-drawer">
          <form
            className="jord-wakeup-edit-form"
            onSubmit={(e) => {
              e.preventDefault();
              void commitNew();
            }}
          >
            <input
              type="text"
              className="jord-wakeup-input jord-wakeup-input--time"
              value={newTime}
              onChange={(e) => setNewTime(e.target.value)}
              placeholder="30m / 8:15a"
              aria-label="When to wake up"
            />
            <input
              type="text"
              className="jord-wakeup-input jord-wakeup-input--reason"
              value={newReason}
              onChange={(e) => setNewReason(e.target.value)}
              placeholder="What should Jord do?"
              aria-label="Wakeup reason"
              autoFocus
            />
            <input
              type="text"
              className="jord-wakeup-input jord-wakeup-input--every"
              value={newEvery}
              onChange={(e) => setNewEvery(e.target.value)}
              placeholder="every 1h"
              title="Optional repeat interval (e.g. 60m or 1h)"
              aria-label="Repeat interval"
            />
            <button
              type="submit"
              className="jord-wakeup-btn jord-wakeup-btn--sky"
              disabled={busy || !newReason.trim() || !newTime.trim()}
            >
              Arm
            </button>
            <button
              type="button"
              className="jord-wakeup-btn"
              onClick={() => setAddingNew(false)}
            >
              Cancel
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
});

interface ComposerBarHandle {
  setDraft: (text: string) => void;
  uploadFiles: (files: File[], fromClipboard?: boolean) => void;
}

const normalizePastedFile = (file: File, index: number): File => {
  const rawName = (file.name || "").trim();
  const isGeneric = !rawName || /^(image|blob)(\.[a-z0-9]+)?$/i.test(rawName);
  if (!isGeneric) return file;
  const mime = (file.type || "image/png").toLowerCase();
  const ext =
    mime === "image/jpeg" || mime === "image/jpg"
      ? "jpg"
      : mime === "image/webp"
        ? "webp"
        : mime === "image/gif"
          ? "gif"
          : mime.startsWith("image/")
            ? mime.slice("image/".length).replace(/[^a-z0-9]/g, "") || "png"
            : "bin";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(11, 19);
  const suffix = index > 0 ? `-${index + 1}` : "";
  return new File([file], `pasted-image-${stamp}${suffix}.${ext}`, {
    type: file.type || "image/png",
    lastModified: file.lastModified || Date.now(),
  });
};

const extractClipboardFiles = (data: DataTransfer | null): File[] => {
  if (!data) return [];
  const fromFiles = Array.from(data.files || []);
  if (fromFiles.length > 0) return fromFiles;
  const fromItems: File[] = [];
  for (const item of Array.from(data.items || [])) {
    if (item.kind === "file") {
      const f = item.getAsFile();
      if (f) fromItems.push(f);
    }
  }
  return fromItems;
};

function revokeAttachmentUrls(list: UploadedAttachment[]) {
  for (const att of list) {
    if (att.localUri && att.localUri.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(att.localUri);
      } catch {
        // ignore
      }
    }
  }
}

const draftBySession = new Map<string, string>();

const ChatComposerBar = memo(function ChatComposerBar({
  apiRef,
  botName,
  session,
  defaultModel,
  defaultReasoning,
  defaultReasoningOptions,
  models,
  isDesktop,
  showLanding,
  streaming,
  compressingNow,
  activePrompt,
  promptInTurn,
  onRespondRequest,
  wakeups,
  onCreateWakeup,
  onUpdateWakeup,
  onCancelWakeup,
  approvalsToInbox,
  onToggleApprovals,
  onSend,
  onStop,
  onOpenControls,
  onSelectModel,
  onSelectReasoning,
  onAppCommand,
  onSteer,
  onMidrunCommand,
}: {
  apiRef: MutableRefObject<ComposerBarHandle | null>;
  botName: string;
  session: ChatSummary | null;
  defaultModel: string;
  defaultReasoning: string;
  defaultReasoningOptions: string[];
  models: ModelOption[];
  isDesktop: boolean;
  showLanding: boolean;
  streaming: boolean;
  compressingNow: boolean;
  activePrompt: GatewayServerRequest | null;
  promptInTurn: boolean;
  onRespondRequest?: (requestId: string, result: Record<string, unknown>) => void;
  wakeups: SessionWakeup[];
  onCreateWakeup?: (payload: WakeupCreatePayload) => void | Promise<void>;
  onUpdateWakeup?: (wakeupId: string, payload: WakeupUpdatePayload) => void | Promise<void>;
  onCancelWakeup?: (wakeupId: string) => void | Promise<void>;
  approvalsToInbox: boolean;
  onToggleApprovals?: (next: boolean) => void;
  onSend: (text: string, attachments: UploadedAttachment[]) => void;
  onStop: () => void;
  onOpenControls: () => void;
  onSelectModel?: (modelId: string, setAsDefault: boolean) => Promise<void>;
  onSelectReasoning?: (effort: string, setAsDefault?: boolean) => Promise<void>;
  onAppCommand?: (name: string, args: string) => boolean;
  onSteer?: (text: string) => void;
  onMidrunCommand?: (text: string) => void;
}) {
  const showToast = useToast();
  const sessionId = session?.id || "__none__";
  const [draft, setDraftState] = useState(() => draftBySession.get(sessionId) || "");
  const [savingReasoning, setSavingReasoning] = useState(false);
  const [autoMenuOpen, setAutoMenuOpen] = useState(false);
  const [mobileTuneOpen, setMobileTuneOpen] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const attachmentsRef = useRef<UploadedAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const [uploadingCount, setUploadingCount] = useState(0);
  const uploading = uploadingCount > 0;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerWrapRef = useRef<HTMLDivElement | null>(null);
  const [slashCommands, setSlashCommands] = useState<SlashCommand[]>([]);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const prevSessionRef = useRef(sessionId);
  const [lowQuotaTip, setLowQuotaTip] = useState<SiblingAccountSuggestion | null>(null);
  const [dismissedQuotaModel, setDismissedQuotaModel] = useState<string | null>(null);
  const [switchingAccount, setSwitchingAccount] = useState(false);

  const activeModelId = session?.model || defaultModel;

  // Watch active model quota and surface a 1-click switch pill when a sibling account has headroom
  useEffect(() => {
    let alive = true;
    const check = (force = false) => {
      if (!activeModelId || models.length === 0) {
        setLowQuotaTip(null);
        return;
      }
      void fetchUsageProviders(force)
        .then((cards) => {
          if (!alive) return;
          setLowQuotaTip(findBetterSiblingAccount(activeModelId, models, cards, 5));
        })
        .catch(() => {});
    };
    check(false);
    const onQuota = () => check(true);
    window.addEventListener("jord:quota-updated", onQuota);
    return () => {
      alive = false;
      window.removeEventListener("jord:quota-updated", onQuota);
    };
  }, [activeModelId, models]);

  const setDraft = useCallback(
    (next: string | ((prev: string) => string)) => {
      setDraftState((prev) => {
        const val = typeof next === "function" ? next(prev) : next;
        if (val) draftBySession.set(sessionId, val);
        else draftBySession.delete(sessionId);
        if (!val) setSlashDismissed(null);
        return val;
      });
    },
    [sessionId],
  );

  // Switch drafts cleanly per chat & clear/revoke attachments when switching sessions
  useEffect(() => {
    if (prevSessionRef.current === sessionId) return;
    prevSessionRef.current = sessionId;
    setDraftState(draftBySession.get(sessionId) || "");
    setSlashDismissed(null);
    setAutoMenuOpen(false);
    setMobileTuneOpen(false);
    if (attachmentsRef.current.length > 0) {
      revokeAttachmentUrls(attachmentsRef.current);
      setAttachments([]);
    }
  }, [sessionId]);

  useEffect(() => {
    return () => {
      revokeAttachmentUrls(attachmentsRef.current);
    };
  }, []);

  const dictation = useChatDictation({
    onResult: (transcript) =>
      setDraft((prev) => (prev ? `${prev} ${transcript}` : transcript)),
  });

  const uploadIncomingFiles = useCallback(
    async (rawFiles: File[], fromClipboard = false) => {
      if (!rawFiles.length) return;
      const startSession = prevSessionRef.current;
      setUploadingCount((c) => c + 1);
      try {
        const uploaded: UploadedAttachment[] = [];
        for (let i = 0; i < rawFiles.length; i++) {
          const f = fromClipboard ? normalizePastedFile(rawFiles[i], i) : rawFiles[i];
          uploaded.push(await api.uploadFile(f));
        }
        if (prevSessionRef.current !== startSession) {
          revokeAttachmentUrls(uploaded);
          return;
        }
        setAttachments((prev) => [...prev, ...uploaded]);
      } catch (err) {
        showToast({
          body: err instanceof Error ? err.message : "Upload failed",
          type: "error",
        });
      } finally {
        setUploadingCount((c) => Math.max(0, c - 1));
      }
    },
    [showToast],
  );

  useEffect(() => {
    apiRef.current = {
      setDraft: (text: string) => setDraft(text),
      uploadFiles: (files: File[], fromClipboard = false) => {
        void uploadIncomingFiles(files, fromClipboard);
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, setDraft, uploadIncomingFiles]);

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (!files.length) return;
    await uploadIncomingFiles(files, false);
    e.target.value = "";
  };

  useEffect(() => {
    const onWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && composerWrapRef.current?.contains(target)) return;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const files = extractClipboardFiles(e.clipboardData);
      const imageFiles = files.filter((f) => f.type.startsWith("image/") || !f.type);
      if (imageFiles.length === 0) return;
      e.preventDefault();
      void uploadIncomingFiles(imageFiles, true);
      window.requestAnimationFrame(() => {
        const el = composerWrapRef.current?.querySelector<HTMLElement>("textarea, [contenteditable='true']");
        el?.focus();
      });
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [uploadIncomingFiles]);

  useEffect(() => {
    void loadSlashCommands().then(setSlashCommands);
  }, []);

  const slashQuery = /^\/[\w-]*$/.test(draft) ? draft.slice(1) : null;
  const slashOpen = slashQuery !== null && slashCommands.length > 0 && slashDismissed !== draft;
  const slashItems = useMemo(
    () => (slashOpen ? filterSlashCommands(slashCommands, slashQuery ?? "") : []),
    [slashOpen, slashCommands, slashQuery],
  );

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  const focusComposer = () => {
    window.requestAnimationFrame(() => {
      const el = composerWrapRef.current?.querySelector<HTMLElement>("textarea, [contenteditable='true']");
      if (!el) return;
      el.focus();
      if (el instanceof HTMLTextAreaElement) {
        el.setSelectionRange(el.value.length, el.value.length);
      } else {
        const sel = window.getSelection();
        sel?.selectAllChildren(el);
        sel?.collapseToEnd();
      }
    });
  };

  const restoreDraft = (raw: string) => {
    window.requestAnimationFrame(() => setDraft(raw));
  };

  const handleSubmit = (val: string) => {
    const text = val.trim();
    const cmd = text.match(/^\/([\w-]+)(?:\s+([\s\S]*))?$/);
    if (cmd && attachments.length === 0) {
      const name = cmd[1].toLowerCase();
      const args = (cmd[2] || "").trim();
      if (onAppCommand?.(name, args)) {
        setDraft("");
        setSlashDismissed(null);
        return;
      }
      if (name === "steer") {
        if (!args) {
          showToast({ body: "Usage: /steer <guidance>", type: "info" });
          restoreDraft(val);
          return;
        }
        setDraft("");
        setSlashDismissed(null);
        if (streaming && onSteer) {
          onSteer(args);
        } else {
          onSend(args, []);
        }
        return;
      }
      const matchedCmd = slashCommands.find((c) => c.name === name);
      const isMidrun = name === "queue" || name === "btw" || Boolean(matchedCmd?.midrun);
      if (streaming && isMidrun && onMidrunCommand) {
        setDraft("");
        setSlashDismissed(null);
        onMidrunCommand(text);
        return;
      }
      if (streaming && matchedCmd && matchedCmd.kind === "command" && !isMidrun) {
        showToast({ body: `Finish or stop the current turn to run /${name}`, type: "info" });
        restoreDraft(val);
        return;
      }
    }
    if ((!text && attachments.length === 0) || uploading) {
      if (val && uploading) restoreDraft(val);
      return;
    }
    if (streaming) {
      if (text && attachments.length === 0 && onSteer) {
        setDraft("");
        setSlashDismissed(null);
        onSteer(text);
        return;
      }
      showToast({ body: "Finish or stop the current turn to send attachments", type: "info" });
      if (val) restoreDraft(val);
      return;
    }
    const outAtts = [...attachments];
    setDraft("");
    setSlashDismissed(null);
    setAttachments([]);
    onSend(text, outAtts);
  };

  const pickSlash = (item: SlashCommand) => {
    if (streaming && item.kind === "command" && !item.midrun) return;
    if (!item.args) {
      handleSubmit(`/${item.name}`);
      return;
    }
    setDraft(`/${item.name} `);
    focusComposer();
  };

  const onComposerKeyDownCapture = (e: React.KeyboardEvent) => {
    if (!slashOpen || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const n = slashItems.length;
    if (e.key === "ArrowDown" && n) {
      e.preventDefault();
      e.stopPropagation();
      setSlashIndex((i) => (i + 1) % n);
    } else if (e.key === "ArrowUp" && n) {
      e.preventDefault();
      e.stopPropagation();
      setSlashIndex((i) => (i - 1 + n) % n);
    } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      const item = slashItems[slashIndex];
      if (!item) return;
      if (streaming && item.kind === "command" && !item.midrun) {
        e.preventDefault();
        e.stopPropagation();
        showToast({ body: `Finish or stop the current turn to run /${item.name}`, type: "info" });
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Tab") {
        setDraft(`/${item.name}${item.args ? " " : ""}`);
        focusComposer();
      } else {
        pickSlash(item);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setSlashDismissed(draft);
    }
  };

  const hasDraftToSteer = streaming && draft.trim().length > 0 && attachments.length === 0 && !uploading;
  const canSendNow = !uploading && (draft.trim().length > 0 || attachments.length > 0);

  const handleComposerFiles = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      void uploadIncomingFiles(files, false);
    },
    [uploadIncomingFiles],
  );

  const handleComposerPaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const files = extractClipboardFiles(e.clipboardData);
      if (files.length > 0) {
        void uploadIncomingFiles(files, true);
        return true;
      }
      return false;
    },
    [uploadIncomingFiles],
  );

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !draft.trim() &&
      attachments.length > 0 &&
      !uploading &&
      !streaming
    ) {
      e.preventDefault();
      handleSubmit("");
    }
  };

  const used = Math.max(0, session?.usedTokens || 0);
  const maxCtx = Math.max(1, session?.contextWindow || 200_000);
  const clampedUsed = Math.min(used, maxCtx);
  const pct = Math.min(100, Math.round((clampedUsed / maxCtx) * 100));

  return (
    <div className="jord-composer-wrap" ref={composerWrapRef} onKeyDownCapture={onComposerKeyDownCapture}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={handleFiles}
      />
      {activePrompt && onRespondRequest && !promptInTurn ? (
        <PromptCard request={activePrompt} onRespond={onRespondRequest} />
      ) : null}
      {wakeups.length > 0 ? (
        <WakeupStrip
          wakeups={wakeups}
          onCreate={onCreateWakeup}
          onUpdate={onUpdateWakeup}
          onCancel={onCancelWakeup}
        />
      ) : null}
      {lowQuotaTip && dismissedQuotaModel !== activeModelId && onSelectModel && !streaming ? (
        <div className="jord-quota-failover" role="status">
          <span className="jord-quota-failover-text">
            <Zap size={12.5} aria-hidden="true" />
            <span>
              <strong>{lowQuotaTip.currentLabel}</strong> at {lowQuotaTip.currentRem}%
            </span>
          </span>
          <span className="jord-quota-failover-actions">
            <button
              type="button"
              className="jord-quota-failover-btn"
              disabled={switchingAccount}
              onClick={async () => {
                setSwitchingAccount(true);
                try {
                  await onSelectModel(lowQuotaTip.targetModelId, false);
                  setLowQuotaTip(null);
                  showToast({
                    body: `Switched to ${lowQuotaTip.targetLabel} (${lowQuotaTip.targetRem}%)`,
                    type: "info",
                  });
                } finally {
                  setSwitchingAccount(false);
                }
              }}
            >
              Switch to #{lowQuotaTip.targetBadge} ({lowQuotaTip.targetRem}%)
            </button>
            <button
              type="button"
              className="jord-quota-failover-close"
              aria-label="Dismiss account suggestion"
              onClick={() => setDismissedQuotaModel(activeModelId)}
            >
              ×
            </button>
          </span>
        </div>
      ) : null}
      {slashOpen ? (
        <SlashMenu
          items={slashItems}
          activeIndex={slashIndex}
          streaming={streaming}
          onHover={setSlashIndex}
          onPick={pickSlash}
        />
      ) : null}
      <ChatComposer
        value={draft}
        onChange={setDraft}
        onSubmit={handleSubmit}
        onStop={onStop}
        isStopShown={streaming && !hasDraftToSteer}
        placeholder={showLanding ? "Ask anything" : streaming ? `Steer ${botName}…` : `Message ${botName}…`}
        density="balanced"
        elevation="none"
        input={
          <ChatComposerInput
            onFiles={handleComposerFiles}
            onPaste={handleComposerPaste}
            onKeyDown={handleComposerKeyDown}
          />
        }
        sendButton={
          <ChatSendButton
            isStopShown={streaming && !hasDraftToSteer}
            isDisabled={!canSendNow}
            onSend={() => handleSubmit(draft)}
            onStop={onStop}
          />
        }
        drawer={
          attachments.length > 0 ? (
            <ChatComposerDrawer count={attachments.length} label="Attachments">
              <HStack gap={2} wrap="wrap" align="center">
                {attachments.map((att) =>
                  att.isImage ? (
                    <HStack key={att.id} gap={1} align="center">
                      <img
                        src={att.localUri || resolveMediaUrl(att.previewUrl)}
                        alt={att.name}
                        className="jord-composer-thumb"
                      />
                      <Token
                        label={att.name}
                        size="sm"
                        onRemove={() => {
                          revokeAttachmentUrls([att]);
                          setAttachments((prev) => prev.filter((x) => x.id !== att.id));
                        }}
                      />
                    </HStack>
                  ) : (
                    <Token
                      key={att.id}
                      label={att.name}
                      size="sm"
                      onRemove={() => {
                        revokeAttachmentUrls([att]);
                        setAttachments((prev) => prev.filter((x) => x.id !== att.id));
                      }}
                    />
                  ),
                )}
              </HStack>
            </ChatComposerDrawer>
          ) : undefined
        }
        footerActions={
          <HStack gap={1} align="center" className="jord-composer-left">
            <IconButton
              label="Attach file or photo"
              variant="ghost"
              size="md"
              isLoading={uploading}
              icon={<Paperclip size={17} />}
              onClick={() => fileInputRef.current?.click()}
            />
            <div className="jord-model-split">
              <ModelPickerPopover
                activeModel={session?.model || defaultModel}
                models={models}
                isDesktop={isDesktop}
                onSelectModel={onSelectModel}
                onFallbackOpenControls={onOpenControls}
              />
              <span className="jord-model-split-sep" aria-hidden="true" />
              {!isDesktop ? (
                (() => {
                  const eff = (session?.reasoningEffort || defaultReasoning || "medium").toLowerCase();
                  const opts = session?.reasoningOptions?.length
                    ? session.reasoningOptions
                    : defaultReasoningOptions;
                  return (
                    <Popover
                      placement="above"
                      alignment="start"
                      padding={1.5}
                      label="Reasoning and approval settings"
                      isOpen={mobileTuneOpen}
                      onOpenChange={setMobileTuneOpen}
                      content={
                        <div className="jord-tune-menu" role="menu" aria-label="Reasoning and approval settings">
                          <div className="jord-tune-section-label">Reasoning effort</div>
                          <div className="jord-tune-effort-list">
                            {opts.map((opt) => {
                              const selected = opt.toLowerCase() === eff;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={selected}
                                  disabled={savingReasoning}
                                  className={`jord-tune-opt${selected ? " is-selected" : ""}`}
                                  onClick={async () => {
                                    if (!onSelectReasoning || selected) {
                                      setMobileTuneOpen(false);
                                      return;
                                    }
                                    setMobileTuneOpen(false);
                                    setSavingReasoning(true);
                                    try {
                                      await onSelectReasoning(opt, false);
                                      showToast({
                                        body: `Reasoning set to ${REASONING_FULL[opt] || opt}`,
                                        type: "info",
                                      });
                                    } catch {
                                      showToast({ body: "Failed to change reasoning effort", type: "error" });
                                    } finally {
                                      setSavingReasoning(false);
                                    }
                                  }}
                                >
                                  <span>{REASONING_FULL[opt] || opt}</span>
                                  {selected ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                                </button>
                              );
                            })}
                          </div>
                          {onToggleApprovals ? (
                            <>
                              <div className="jord-tune-divider" />
                              <div className="jord-tune-section-label">Approval mode</div>
                              <button
                                type="button"
                                role="menuitemradio"
                                aria-checked={!approvalsToInbox}
                                className={`jord-auto-item${!approvalsToInbox ? " is-selected" : ""}`}
                                onClick={() => {
                                  setMobileTuneOpen(false);
                                  if (approvalsToInbox) {
                                    onToggleApprovals(false);
                                    showToast({ body: "Auto mode on", type: "info" });
                                  }
                                }}
                              >
                                <Zap size={13.5} fill="currentColor" className="jord-auto-item-ic is-auto" />
                                <span className="jord-auto-item-body">
                                  <span className="jord-auto-item-title">Auto</span>
                                  <span className="jord-auto-item-desc">
                                    Run commands &amp; edits without asking.
                                  </span>
                                </span>
                                {!approvalsToInbox ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                              </button>
                              <button
                                type="button"
                                role="menuitemradio"
                                aria-checked={approvalsToInbox}
                                className={`jord-auto-item${approvalsToInbox ? " is-selected" : ""}`}
                                onClick={() => {
                                  setMobileTuneOpen(false);
                                  if (!approvalsToInbox) {
                                    onToggleApprovals(true);
                                    showToast({ body: "Ask before risky commands", type: "info" });
                                  }
                                }}
                              >
                                <Shield size={13.5} className="jord-auto-item-ic is-ask" />
                                <span className="jord-auto-item-body">
                                  <span className="jord-auto-item-title">Ask first</span>
                                  <span className="jord-auto-item-desc">
                                    Send flagged commands to your inbox.
                                  </span>
                                </span>
                                {approvalsToInbox ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                              </button>
                            </>
                          ) : null}
                        </div>
                      }
                    >
                      <button
                        type="button"
                        className="jord-mobile-tune-btn"
                        aria-label={`Reasoning ${REASONING_FULL[eff] || eff}${onToggleApprovals ? `, ${approvalsToInbox ? "Ask mode" : "Auto mode"}` : ""}`}
                      >
                        <span>{REASONING_SHORT[eff] || eff}</span>
                        {onToggleApprovals ? (
                          <>
                            <span className="jord-mobile-tune-dot" aria-hidden="true">·</span>
                            <span className={approvalsToInbox ? "jord-mobile-tune-ic is-ask" : "jord-mobile-tune-ic is-auto"}>
                              {approvalsToInbox ? (
                                <Shield size={12} strokeWidth={2.1} />
                              ) : (
                                <Zap size={12} fill="currentColor" strokeWidth={1.8} />
                              )}
                            </span>
                          </>
                        ) : (
                          <ChevronDown size={11.5} className="jord-effort-chev" />
                        )}
                      </button>
                    </Popover>
                  );
                })()
              ) : (
                <>
                  <DropdownMenu
                    placement="above"
                    alignment="start"
                    menuWidth={168}
                    renderTrigger={(triggerProps) => {
                      const eff = (session?.reasoningEffort || defaultReasoning || "medium").toLowerCase();
                      return (
                        <button
                          type="button"
                          {...triggerProps}
                          className="jord-effort-pill"
                          disabled={savingReasoning}
                          aria-label={`Reasoning effort: ${REASONING_FULL[eff] || eff}`}
                          title={`Reasoning effort: ${REASONING_FULL[eff] || eff}`}
                        >
                          <span>{REASONING_SHORT[eff] || eff}</span>
                          <ChevronDown size={12} className="jord-effort-chev" />
                        </button>
                      );
                    }}
                  >
                    <DropdownMenuRadioGroup
                      label="Reasoning effort"
                      value={(session?.reasoningEffort || defaultReasoning || "medium").toLowerCase()}
                      onChange={async (val) => {
                        if (!onSelectReasoning) return;
                        setSavingReasoning(true);
                        try {
                          await onSelectReasoning(val, false);
                          showToast({
                            body: `Reasoning set to ${REASONING_FULL[val] || val}`,
                            type: "info",
                          });
                        } catch {
                          showToast({ body: "Failed to change reasoning effort", type: "error" });
                        } finally {
                          setSavingReasoning(false);
                        }
                      }}
                    >
                      {(session?.reasoningOptions?.length
                        ? session.reasoningOptions
                        : defaultReasoningOptions
                      ).map((opt) => (
                        <DropdownMenuRadioItem
                          key={opt}
                          value={opt.toLowerCase()}
                          label={REASONING_FULL[opt] || opt}
                        />
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenu>
                  {onToggleApprovals ? (
                    <>
                      <span className="jord-model-split-sep" aria-hidden="true" />
                      <Popover
                        placement="above"
                        alignment="start"
                        padding={1.5}
                        label="Approval mode"
                        isOpen={autoMenuOpen}
                        onOpenChange={setAutoMenuOpen}
                        content={
                          <div className="jord-auto-menu" role="menu" aria-label="Approval mode">
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={!approvalsToInbox}
                              className={`jord-auto-item${!approvalsToInbox ? " is-selected" : ""}`}
                              onClick={() => {
                                setAutoMenuOpen(false);
                                if (approvalsToInbox) {
                                  onToggleApprovals(false);
                                  showToast({ body: "Auto mode on", type: "info" });
                                }
                              }}
                            >
                              <Zap size={13.5} fill="currentColor" className="jord-auto-item-ic is-auto" />
                              <span className="jord-auto-item-body">
                                <span className="jord-auto-item-title">Auto</span>
                                <span className="jord-auto-item-desc">
                                  Run commands &amp; edits without asking. Still pauses for questions &amp; 2FA codes.
                                </span>
                              </span>
                              {!approvalsToInbox ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                            </button>
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={approvalsToInbox}
                              className={`jord-auto-item${approvalsToInbox ? " is-selected" : ""}`}
                              onClick={() => {
                                setAutoMenuOpen(false);
                                if (!approvalsToInbox) {
                                  onToggleApprovals(true);
                                  showToast({ body: "Ask before risky commands", type: "info" });
                                }
                              }}
                            >
                              <Shield size={13.5} className="jord-auto-item-ic is-ask" />
                              <span className="jord-auto-item-body">
                                <span className="jord-auto-item-title">Ask before risky commands</span>
                                <span className="jord-auto-item-desc">
                                  Send approval prompts to your inbox before running flagged commands.
                                </span>
                              </span>
                              {approvalsToInbox ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                            </button>
                          </div>
                        }
                      >
                        <button
                          type="button"
                          className={`jord-auto-pill ${approvalsToInbox ? "is-ask" : "is-auto"}`}
                          aria-label={
                            approvalsToInbox
                              ? "Approval mode: Ask before risky commands"
                              : "Approval mode: Auto"
                          }
                          title={
                            approvalsToInbox
                              ? "Ask before risky commands (click to switch to Auto)"
                              : "Auto mode: runs commands without asking (click to change)"
                          }
                        >
                          {approvalsToInbox ? (
                            <Shield size={12.5} strokeWidth={2.1} />
                          ) : (
                            <Zap size={12.5} fill="currentColor" strokeWidth={1.8} />
                          )}
                          <span className="jord-auto-label">{approvalsToInbox ? "Ask" : "Auto"}</span>
                          <ChevronDown size={12} className="jord-effort-chev" />
                        </button>
                      </Popover>
                    </>
                  ) : null}
                </>
              )}
            </div>
          </HStack>
        }
        sendActions={
          <HStack gap={1.5} align="center">
            {isDesktop && clampedUsed > 0 ? (
              <ContextPct
                sessionId={session?.id}
                pct={pct}
                compressing={compressingNow}
                onClick={onOpenControls}
                ariaLabel={`Context window ${formatTokens(clampedUsed)} of ${formatTokens(maxCtx)}, ${pct} percent`}
                title={`${formatTokens(clampedUsed)} / ${formatTokens(maxCtx)} tokens`}
              />
            ) : null}
            {hasDraftToSteer ? (
              <button
                type="button"
                className="jord-stop-inline"
                onClick={onStop}
                aria-label="Stop current turn"
                title="Stop current turn"
              >
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <ChatDictationButton dictation={dictation} size="md" />
            )}
          </HStack>
        }
      />
    </div>
  );
});

export const ChatView = memo(function ChatView({
  botName,
  session,
  defaultModel,
  defaultReasoning = "medium",
  defaultReasoningOptions = ["none", "low", "medium", "high", "xhigh", "max"],
  messages,
  loadingMessages,
  streaming,
  onSend,
  onStop,
  onOpenControls,
  models = [],
  onSelectModel,
  onSelectReasoning,
  isDesktop = false,
  onAppCommand,
  onSteer,
  onMidrunCommand,
  pendingRequests = [],
  onRespondRequest,
  wakeups = [],
  onCreateWakeup,
  onUpdateWakeup,
  onCancelWakeup,
  approvalsToInbox = false,
  onToggleApprovals,
  onForkChat,
  bot,
  bots,
  liveStatus,
  liveActivity = "idle",
  liveToolStream = null,
  compression = null,
}: {
  /** Whether Hermes command/edit approvals pause for confirmation (false = Auto mode). */
  approvalsToInbox?: boolean;
  onToggleApprovals?: (next: boolean) => void;
  /** Fork current chat into a new independent branch (optionally switching model / sending prompt). */
  onForkChat?: (opts?: { modelId?: string; promptText?: string }) => Promise<void> | void;
  /** Context compression running/just finished in this chat (bridge "compression" events). */
  compression?: CompressionState | null;
  /** Narrator phrase for the running turn ("Tests · 31/42 (74%)"), shown in top bar & fallback on non-reasoning models. */
  liveStatus?: string | null;
  /** Current stream phase ("thinking" | "casting" | "writing" | "idle"). */
  liveActivity?: StreamActivity;
  /** Live tool-call argument stream (code/command tokens as the model writes them). */
  liveToolStream?: LiveToolStream | null;
  /** The bot this chat belongs to (its look appears behind the laptop). */
  bot?: BotProfile | null;
  /** All configured bots, used to render real avatars on teammate event notes. */
  bots?: BotProfile[];
  isDesktop?: boolean;
  /** App-side handling for a slash command (e.g. /new, /stop); return true when handled. */
  onAppCommand?: (name: string, args: string) => boolean;
  /** Steer the active running turn (either via /steer or sending a new message while working). */
  onSteer?: (text: string) => void;
  /** /steer, /queue, /btw while a reply streams (sent without cancelling it). */
  onMidrunCommand?: (text: string) => void;
  /** Active Hermes server->client prompts (secret, sudo, vault, clarify, approval). */
  pendingRequests?: GatewayServerRequest[];
  onRespondRequest?: (requestId: string, result: Record<string, unknown>) => void;
  /** Armed self-scheduled session wakeups for this chat. */
  wakeups?: SessionWakeup[];
  onCreateWakeup?: (body: WakeupCreatePayload) => Promise<void> | void;
  onUpdateWakeup?: (wakeupId: string, body: WakeupUpdatePayload) => Promise<void> | void;
  onCancelWakeup?: (wakeupId: string) => void;
  botName: string;
  session: ChatSummary | null;
  defaultModel: string;
  defaultReasoning?: string;
  defaultReasoningOptions?: string[];
  messages: ChatMessageItem[];
  loadingMessages: boolean;
  streaming: boolean;
  onSend: (text: string, attachments: UploadedAttachment[]) => void;
  onStop: () => void;
  onOpenControls: () => void;
  models?: ModelOption[];
  onSelectModel?: (modelId: string, setAsDefault: boolean) => Promise<void>;
  onSelectReasoning?: (effort: string, setAsDefault?: boolean) => Promise<void>;
}) {
  const showToast = useToast();
  const [lightboxMedia, setLightboxMedia] = useState<LightboxMedia | null>(null);
  const chatHostRef = useRef<HTMLDivElement | null>(null);
  const composerApiRef = useRef<ComposerBarHandle | null>(null);
  const showLanding = !loadingMessages && messages.length === 0;

  // Touch-only iOS Safari keyboard glide (never runs on desktop so Astryx useChatStreamScroll isn't fought)
  useEffect(() => {
    const isTouch =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    if (!isTouch) return;
    const host = chatHostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    const scroller = host.querySelector<HTMLElement>(".astryx-chat-layout");
    if (!scroller) return;

    const KB_EASING = "cubic-bezier(0.38, 0.7, 0.125, 1)";
    const KB_TRAVEL_PREFERENCE = "jord_ios_kb_travel_v1";
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const viewportApi = (
      window as unknown as {
        __jordViewport?: {
          sync: () => void;
          setDefer: (next: boolean) => void;
          getFullHeight: () => number;
        };
      }
    ).__jordViewport;

    const readSavedTravel = () => {
      try {
        const raw = Number(window.localStorage.getItem(KB_TRAVEL_PREFERENCE));
        if (Number.isFinite(raw) && raw >= 200 && raw <= 440) return raw;
      } catch {
        // ignore storage errors
      }
      return 316;
    };

    let prevHeight = scroller.clientHeight;
    let lastScrollTop = scroller.scrollTop;
    let activeAnims: Animation[] = [];
    let openingInFlight = false;
    let openCommitTimer: number | null = null;
    let openRunId = 0;

    const cancelAnims = () => {
      for (const a of activeAnims) a.cancel();
      activeAnims = [];
    };

    const getParts = () => {
      const messagesEl = scroller.firstElementChild as HTMLElement | null;
      const dockEl = scroller.lastElementChild as HTMLElement | null;
      return {
        messagesEl,
        dockEl: dockEl && dockEl !== messagesEl ? dockEl : null,
      };
    };

    const onScroll = () => {
      lastScrollTop = scroller.scrollTop;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });

    const onFocusIn = (e: FocusEvent) => {
      if (reducedMotion) return;
      const target = e.target as HTMLElement | null;
      if (
        !target ||
        !(
          target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.isContentEditable
        )
      ) {
        return;
      }
      if (document.documentElement.getAttribute("data-keyboard-open") === "true") {
        return;
      }
      const { messagesEl, dockEl } = getParts();
      if (!dockEl || typeof dockEl.animate !== "function") return;

      cancelAnims();
      if (openCommitTimer !== null) {
        window.clearTimeout(openCommitTimer);
        openCommitTimer = null;
      }

      const runId = ++openRunId;
      openingInFlight = true;
      const predictedTravel = readSavedTravel();
      const startClientH = scroller.clientHeight;
      const startScrollH = scroller.scrollHeight;
      const startScrollTop = scroller.scrollTop;
      const startDockTop = dockEl.getBoundingClientRect().top;

      // Predict exact message scroll shift (so short chats don't overshoot past the top)
      const projectedMaxScroll = Math.max(0, startScrollH - (startClientH - predictedTravel));
      const projectedMsgShift = Math.max(
        0,
        Math.min(predictedTravel, projectedMaxScroll - startScrollTop),
      );

      viewportApi?.setDefer(true);

      const opts: KeyframeAnimationOptions = {
        duration: 250,
        easing: KB_EASING,
        fill: "forwards",
      };
      const dockAnim = dockEl.animate(
        [
          { transform: "translate3d(0, 0, 0)" },
          { transform: `translate3d(0, ${-predictedTravel}px, 0)` },
        ],
        opts,
      );
      activeAnims.push(dockAnim);

      if (messagesEl && projectedMsgShift > 0 && typeof messagesEl.animate === "function") {
        activeAnims.push(
          messagesEl.animate(
            [
              { transform: "translate3d(0, 0, 0)" },
              { transform: `translate3d(0, ${-projectedMsgShift}px, 0)` },
            ],
            opts,
          ),
        );
      }

      const finalizeOpen = () => {
        if (runId !== openRunId || !openingInFlight) return;
        if (openCommitTimer !== null) {
          window.clearTimeout(openCommitTimer);
          openCommitTimer = null;
        }
        // Apply actual visualViewport height in one synchronous pass
        viewportApi?.setDefer(false);

        const actualClientH = scroller.clientHeight;
        const actualHeightDelta = startClientH - actualClientH;

        if (actualHeightDelta > 100) {
          const maxScroll = Math.max(0, scroller.scrollHeight - actualClientH);
          const nextScrollTop = Math.min(maxScroll, startScrollTop + actualHeightDelta);
          scroller.scrollTop = nextScrollTop;
          prevHeight = actualClientH;
          lastScrollTop = scroller.scrollTop;

          // Clear forward-held transforms and measure exact final dock travel
          cancelAnims();
          const finalDockTop = dockEl.getBoundingClientRect().top;
          const exactDockTravel = Math.max(0, startDockTop - finalDockTop);
          if (exactDockTravel >= 200 && exactDockTravel <= 440) {
            try {
              window.localStorage.setItem(KB_TRAVEL_PREFERENCE, String(Math.round(exactDockTravel)));
            } catch {
              // ignore
            }
          }

          // Smoothly absorb any tiny difference between predicted & measured keyboard height
          const dockResidual = exactDockTravel - predictedTravel;
          const actualMsgShift = scroller.scrollTop - startScrollTop;
          const msgResidual = actualMsgShift - projectedMsgShift;
          const settleOpts: KeyframeAnimationOptions = {
            duration: 95,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          };
          if (Math.abs(dockResidual) > 2) {
            activeAnims.push(
              dockEl.animate(
                [
                  { transform: `translate3d(0, ${dockResidual}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                settleOpts,
              ),
            );
          }
          if (messagesEl && Math.abs(msgResidual) > 2 && typeof messagesEl.animate === "function") {
            activeAnims.push(
              messagesEl.animate(
                [
                  { transform: `translate3d(0, ${msgResidual}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                settleOpts,
              ),
            );
          }
        } else {
          // No software keyboard appeared (e.g. hardware keyboard): glide gently back to rest
          cancelAnims();
          const backOpts: KeyframeAnimationOptions = {
            duration: 150,
            easing: KB_EASING,
          };
          activeAnims.push(
            dockEl.animate(
              [
                { transform: `translate3d(0, ${-predictedTravel}px, 0)` },
                { transform: "translate3d(0, 0, 0)" },
              ],
              backOpts,
            ),
          );
          if (messagesEl && projectedMsgShift > 0 && typeof messagesEl.animate === "function") {
            activeAnims.push(
              messagesEl.animate(
                [
                  { transform: `translate3d(0, ${-projectedMsgShift}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                backOpts,
              ),
            );
          }
        }

        // Release guard on next frame so ResizeObserver ignores the synchronous commit we just handled
        window.requestAnimationFrame(() => {
          if (runId === openRunId) {
            openingInFlight = false;
          }
        });
      };

      const commitOpen = () => {
        if (runId !== openRunId || !openingInFlight) return;
        const vv = window.visualViewport;
        const fullH = viewportApi?.getFullHeight() ?? window.innerHeight;
        if (vv && fullH - vv.height <= 120) {
          const onLateResize = () => {
            vv.removeEventListener("resize", onLateResize);
            finalizeOpen();
          };
          vv.addEventListener("resize", onLateResize, { once: true });
          openCommitTimer = window.setTimeout(() => {
            vv.removeEventListener("resize", onLateResize);
            finalizeOpen();
          }, 220);
          return;
        }
        finalizeOpen();
      };

      dockAnim.finished.then(commitOpen).catch(() => {});
      openCommitTimer = window.setTimeout(commitOpen, 270);
    };

    const onFocusOut = () => {
      if (!openingInFlight) return;
      openRunId += 1;
      openingInFlight = false;
      if (openCommitTimer !== null) {
        window.clearTimeout(openCommitTimer);
        openCommitTimer = null;
      }
      cancelAnims();
      viewportApi?.setDefer(false);
    };

    host.addEventListener("focusin", onFocusIn);
    host.addEventListener("focusout", onFocusOut);

    const ro = new ResizeObserver(() => {
      const nextHeight = scroller.clientHeight;
      const delta = prevHeight - nextHeight;
      if (openingInFlight) {
        prevHeight = nextHeight;
        return;
      }
      // Only intervene on actual software keyboard open/close (>100px), never on small composer resizes
      if (prevHeight > 0 && nextHeight > 0 && Math.abs(delta) > 100) {
        const beforeScrollTop = lastScrollTop;
        const maxScroll = Math.max(0, scroller.scrollHeight - nextHeight);
        if (maxScroll > 0 && delta > 100) {
          scroller.scrollTop = Math.min(maxScroll, scroller.scrollTop + delta);
          lastScrollTop = scroller.scrollTop;
        } else if (maxScroll > 0 && delta < -100) {
          const atBottom = maxScroll - scroller.scrollTop <= 36;
          if (atBottom) scroller.scrollTop = maxScroll;
          lastScrollTop = scroller.scrollTop;
        }

        if (!reducedMotion && delta < -100) {
          cancelAnims();
          const { messagesEl, dockEl } = getParts();
          const dockDrop = Math.min(-delta, 420);
          const msgDrop = Math.max(0, beforeScrollTop - scroller.scrollTop);
          const opts: KeyframeAnimationOptions = {
            duration: 240,
            easing: KB_EASING,
          };
          if (dockEl && typeof dockEl.animate === "function") {
            activeAnims.push(
              dockEl.animate(
                [
                  { transform: `translate3d(0, ${-dockDrop}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                opts,
              ),
            );
          }
          if (messagesEl && msgDrop > 0 && typeof messagesEl.animate === "function") {
            activeAnims.push(
              messagesEl.animate(
                [
                  { transform: `translate3d(0, ${-msgDrop}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                opts,
              ),
            );
          }
        }
      }
      prevHeight = nextHeight;
    });
    ro.observe(scroller);
    return () => {
      openRunId += 1;
      if (openCommitTimer !== null) window.clearTimeout(openCommitTimer);
      cancelAnims();
      viewportApi?.setDefer(false);
      host.removeEventListener("focusin", onFocusIn);
      host.removeEventListener("focusout", onFocusOut);
      scroller.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [showLanding, session?.id]);

  const allTurns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
  // "hide earlier" on a compaction line hides everything above that line.
  const [hideBeforeId, setHideBeforeId] = useState<string | null>(null);
  useEffect(() => setHideBeforeId(null), [session?.id]);
  const handleToggleEarlier = useCallback((id: string) => {
    setHideBeforeId((cur) => (cur === id ? null : id));
  }, []);
  const turns = useMemo(() => {
    if (!hideBeforeId) return allTurns;
    const at = allTurns.findIndex((t) => t.id === hideBeforeId);
    return at > 0 ? allTurns.slice(at) : allTurns;
  }, [allTurns, hideBeforeId]);
  const compressingNow = compression?.state === "running";

  const lastAsstIdx = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].kind === "assistant") return i;
    }
    return -1;
  }, [turns]);

  const tickerItems = useMemo<TickerItem[]>(
    () =>
      turns.map((t) => {
        if (t.kind === "compaction") {
          return { id: t.id, kind: "assistant" as const, label: "Context compressed" };
        }
        if (t.kind === "user" && t.message.eventNote) {
          return {
            id: t.id,
            kind: t.kind,
            label: t.message.eventNote.label,
          };
        }
        const text = (t.kind === "user" ? t.message.content : t.content) || "";
        const snippet = text.length > 240 ? text.slice(0, 240) : text;
        const flat = snippet.replace(/[#*_`>|-]+/g, " ").replace(/\s+/g, " ").trim();
        return {
          id: t.id,
          kind: t.kind,
          label: flat ? (flat.length > 80 ? `${flat.slice(0, 79)}…` : flat) : t.kind === "user" ? "Attachment" : "Worked",
        };
      }),
    [turns],
  );

  const copyPath = useMemo(
    () => (path: string) => {
      if (nativeBridge.copy(path)) {
        showToast({ body: `Copied ${path}`, type: "info" });
        return;
      }
      void navigator.clipboard
        ?.writeText(path)
        .then(() => showToast({ body: `Copied ${path}`, type: "info" }))
        .catch(() => showToast({ body: path, type: "info" }));
    },
    [showToast],
  );

  const handleCopyCode = useCallback(() => {
    showToast({ body: "Copied code", type: "info" });
  }, [showToast]);

  const mdComponents = useMemo<Partial<MarkdownComponents>>(
    () => ({
      code: ({ code, language }) => {
        const lang = (language || "plaintext").toLowerCase();
        const isDiff = lang === "diff" || lang === "patch";
        return (
          <CodeBlock
            code={code}
            language={isDiff ? "plaintext" : lang}
            isDiff={isDiff}
            width="100%"
            size="sm"
            hasLanguageLabel
            hasCopyButton
            hasLineNumbers={code.split("\n").length > 3}
            isCollapsible
            collapsibleThreshold={20}
            onCopy={handleCopyCode}
          />
        );
      },
      inlineCode: ({ children }) =>
        looksLikePath(children) ? (
          <FilePathChip path={children} onActivate={copyPath} />
        ) : (
          <Code size="inherit">{children}</Code>
        ),
      link: ({ href, children }) => {
        if (href && isLocalMediaHref(href) && isImageUrl(href)) {
          const resolved = resolveMediaUrl(href);
          const label = typeof children === "string" ? children : "Image";
          return (
            <button
              type="button"
              className="jord-md-link jord-md-link-btn"
              onClick={() => setLightboxMedia({ src: resolved, alt: label, caption: label })}
            >
              {children}
            </button>
          );
        }
        const isFileScheme = Boolean(href && /^file:\/\//i.test(href));
        const isLocal =
          Boolean(href) &&
          (isFileScheme || (!/^[a-z][a-z0-9+.-]*:/i.test(href!) && /^(\/|~\/|\.{1,2}\/)/.test(href!)));
        if (isLocal && href) {
          const label = typeof children === "string" ? children : undefined;
          const cleanPath = safeDecodeURI(isFileScheme ? href.replace(/^file:\/\//i, "") : href);
          return <FilePathChip path={cleanPath} label={label} onActivate={copyPath} />;
        }
        return <SiteLink href={href}>{children}</SiteLink>;
      },
      blockquote: ({ children }) => <Blockquote>{children}</Blockquote>,
      image: ({ src, alt }) => {
        const resolved = resolveMediaUrl(src);
        return (
          <button
            type="button"
            className="jord-md-img-btn"
            aria-label={alt || "Open image"}
            onClick={() => setLightboxMedia({ src: resolved, alt: alt || "Image", caption: alt })}
          >
            <img src={resolved} alt={alt || ""} />
          </button>
        );
      },
    }),
    [copyPath, handleCopyCode],
  );

  const loadingNode = (
    <VStack gap={3} align="stretch" style={{ width: "100%", padding: "16px" }}>
      <Skeleton width="62%" height={18} index={0} />
      <Skeleton width="88%" height={14} index={1} />
      <Skeleton width="76%" height={14} index={2} />
      <HStack justify="end" style={{ marginTop: "8px" }}>
        <Skeleton width="44%" height={34} radius={3} index={3} />
      </HStack>
      <Skeleton width="82%" height={14} index={4} />
      <Skeleton width="68%" height={14} index={5} />
    </VStack>
  );

  const activePrompt = pendingRequests.length > 0 ? pendingRequests[0] : null;
  // While a reply is running, the request sits under its Working row; otherwise above the composer.
  const promptInTurn = Boolean(
    activePrompt && onRespondRequest && turns.some((t) => t.kind === "assistant" && t.streaming),
  );

  const handlePickLanding = useCallback((prompt: string) => {
    composerApiRef.current?.setDraft(prompt);
  }, []);

  const handleRetryPrompt = useCallback(
    async (promptText: string, modelId?: string) => {
      if (!promptText.trim() || streaming) return;
      if (modelId && onSelectModel) {
        try {
          await onSelectModel(modelId, false);
        } catch {
          return;
        }
      }
      onSend(promptText, []);
    },
    [onSelectModel, onSend, streaming],
  );

  const handleEditResend = useCallback(
    (text: string) => {
      if (!text.trim() || streaming) return;
      onSend(text, []);
    },
    [onSend, streaming],
  );

  const handleForkWithPrompt = useCallback(
    (text: string) => {
      if (!text.trim() || !onForkChat) return;
      void onForkChat({ promptText: text });
    },
    [onForkChat],
  );

  const composerNode = (
    <ChatComposerBar
      apiRef={composerApiRef}
      botName={botName}
      session={session}
      defaultModel={defaultModel}
      defaultReasoning={defaultReasoning}
      defaultReasoningOptions={defaultReasoningOptions}
      models={models}
      isDesktop={isDesktop}
      showLanding={showLanding}
      streaming={streaming}
      compressingNow={compressingNow}
      activePrompt={activePrompt}
      promptInTurn={promptInTurn}
      onRespondRequest={onRespondRequest}
      wakeups={wakeups}
      onCreateWakeup={onCreateWakeup}
      onUpdateWakeup={onUpdateWakeup}
      onCancelWakeup={onCancelWakeup}
      approvalsToInbox={approvalsToInbox}
      onToggleApprovals={onToggleApprovals}
      onSend={onSend}
      onStop={onStop}
      onOpenControls={onOpenControls}
      onSelectModel={onSelectModel}
      onSelectReasoning={onSelectReasoning}
      onAppCommand={onAppCommand}
      onSteer={onSteer}
      onMidrunCommand={onMidrunCommand}
    />
  );

  return (
    <div
      className="jord-chat-host"
      ref={chatHostRef}
      data-desktop={isDesktop ? "true" : undefined}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes("Files")) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (e.defaultPrevented) return;
        const files = Array.from(e.dataTransfer.files || []);
        if (!files.length) return;
        e.preventDefault();
        composerApiRef.current?.uploadFiles(files, false);
      }}
    >
      {showLanding ? (
        <LandingView
          composer={composerNode}
          model={session?.model || defaultModel}
          onPick={handlePickLanding}
        />
      ) : (
        <ChatLayout
          key={session?.id || "empty"}
          density={isDesktop ? "spacious" : "compact"}
          emptyState={turns.length === 0 ? loadingNode : undefined}
          composer={composerNode}
        >
          {turns.length > 0 ? (
            <ChatMessageList
              density={isDesktop ? "spacious" : "compact"}
              gap={isDesktop ? 5 : 3}
              isStreaming={streaming}
              style={{ paddingTop: isDesktop ? "20px" : "8px", paddingBottom: "2px" }}
            >
              {turns.map((turn, idx) => {
                const ts = turn.kind === "assistant" ? turn.timestamp : turn.message.timestamp;
                const prevTurn = idx > 0 ? turns[idx - 1] : null;
                const prevTs = prevTurn
                  ? prevTurn.kind === "assistant"
                    ? prevTurn.timestamp
                    : prevTurn.message.timestamp
                  : undefined;
                const curDay = dayKey(ts);
                const prevDay = dayKey(prevTs);
                const showDayDivider = Boolean(curDay && curDay !== prevDay);
                const tsMs = ts ? (ts > 1e12 ? ts : ts * 1000) : 0;
                const prevTsMs = prevTs ? (prevTs > 1e12 ? prevTs : prevTs * 1000) : 0;
                const BURST_MS = 5 * 60 * 1000;

                let hideUserTimestamp = false;
                if (!isDesktop && turn.kind === "user" && !showDayDivider && prevTsMs > 0 && tsMs > 0) {
                  hideUserTimestamp = Math.abs(tsMs - prevTsMs) < BURST_MS;
                }

                let hideAsstTimestamp = false;
                let hideAsstModel = false;
                if (!isDesktop && turn.kind === "assistant" && !turn.streaming) {
                  const fallback = session?.model || defaultModel;
                  const curModel = friendlyModelName(turn.model || fallback);
                  let prevAsst: GroupedAssistantTurn | null = null;
                  for (let j = idx - 1; j >= 0; j -= 1) {
                    const cand = turns[j];
                    if (cand.kind === "assistant") {
                      prevAsst = cand;
                      break;
                    }
                    if (cand.kind === "compaction") break;
                  }
                  const prevAsstMs = prevAsst?.timestamp
                    ? prevAsst.timestamp > 1e12
                      ? prevAsst.timestamp
                      : prevAsst.timestamp * 1000
                    : 0;
                  const inBurst =
                    !showDayDivider &&
                    prevAsst != null &&
                    prevAsstMs > 0 &&
                    tsMs > 0 &&
                    Math.abs(tsMs - prevAsstMs) < BURST_MS;
                  const hasQuota = Boolean(formatTurnQuotaDelta(turn.quotaDelta));
                  const isLastAsst = idx === lastAsstIdx;
                  if (inBurst && !hasQuota) {
                    if (friendlyModelName(prevAsst!.model || fallback) === curModel) {
                      hideAsstModel = true;
                    }
                    if (!isLastAsst) {
                      hideAsstTimestamp = true;
                    }
                  }
                }
                return (
                  <Fragment key={turn.id}>
                    {showDayDivider ? (
                      <ChatSystemMessage variant="divider">
                        {formatDayLabel(ts)}
                      </ChatSystemMessage>
                    ) : null}
                    {compressingNow && turn.kind === "assistant" && turn.streaming ? (
                      <CompressingLine state={compression as CompressionState} />
                    ) : null}
                    {turn.kind === "compaction" ? (
                      <CompactionLine
                        sessionId={session?.id}
                        messageId={turn.id}
                        stats={turn.message.compaction}
                        at={turn.message.timestamp}
                        earlierHidden={hideBeforeId === turn.id}
                        onToggleEarlier={handleToggleEarlier}
                      />
                    ) : turn.kind === "user" ? (
                      <div
                        className={[
                          turn.message.compacted ? "jord-turn-compacted" : "",
                          idx < turns.length - 8 ? "jord-turn-cv" : "",
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined}
                      >
                        <UserMessageRow
                          message={turn.message}
                          mdComponents={mdComponents}
                          onOpenImage={setLightboxMedia}
                          bots={bots}
                          hideTimestamp={hideUserTimestamp}
                          onEditResend={!streaming ? handleEditResend : undefined}
                          onForkWithPrompt={!streaming && onForkChat ? handleForkWithPrompt : undefined}
                        />
                      </div>
                    ) : (() => {
                      let prevPrompt: string | null = null;
                      for (let j = idx - 1; j >= 0; j -= 1) {
                        const cand = turns[j];
                        if (cand.kind === "user" && cand.message.content?.trim()) {
                          prevPrompt = cand.message.content.trim();
                          break;
                        }
                      }
                      const cvCls = [
                        turn.compacted ? "jord-turn-compacted" : "",
                        !turn.streaming && idx < turns.length - 8 ? "jord-turn-cv" : "",
                      ]
                        .filter(Boolean)
                        .join(" ");
                      const rowEl = (
                        <AssistantTurnRow
                          turn={turn}
                          fallbackModel={session?.model || defaultModel}
                          mdComponents={mdComponents}
                          onOpenImage={setLightboxMedia}
                          showAvatar={isDesktop}
                          compactMobile={!isDesktop}
                          hideTimestamp={hideAsstTimestamp}
                          hideModel={hideAsstModel}
                          agentBot={bot}
                          liveActivity={turn.streaming ? liveActivity : "idle"}
                          liveToolStream={turn.streaming ? liveToolStream : null}
                          prompt={turn.streaming && promptInTurn ? activePrompt : null}
                          onRespondPrompt={onRespondRequest}
                          retryPrompt={!turn.streaming && !streaming ? prevPrompt : null}
                          models={models}
                          onRetry={!turn.streaming && !streaming ? handleRetryPrompt : undefined}
                          onForkChat={!turn.streaming && !streaming && onForkChat ? onForkChat : undefined}
                        />
                      );
                      return cvCls ? <div className={cvCls}>{rowEl}</div> : rowEl;
                    })()}
                  </Fragment>
                );
              })}
              {compressingNow && !turns.some((t) => t.kind === "assistant" && t.streaming) ? (
                <CompressingLine state={compression as CompressionState} />
              ) : null}
            </ChatMessageList>
          ) : null}
        </ChatLayout>
      )}

      {isDesktop && !showLanding ? (
        <MessageTicker items={tickerItems} scrollerSelector=".jord-chat-host .astryx-chat-layout" />
      ) : null}

      {lightboxMedia ? (
        <Lightbox
          isOpen
          onOpenChange={(open) => {
            if (!open) setLightboxMedia(null);
          }}
          media={lightboxMedia}
          hasZoom
        />
      ) : null}
    </div>
  );
});
