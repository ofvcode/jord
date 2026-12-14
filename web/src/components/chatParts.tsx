import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { toMs } from "../api";
import {
  Braces,
  Clock,
  Monitor,
  File,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  Settings2,
  SquareTerminal,
} from "lucide-react";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import type { ToolCallItem } from "../types";

import antigravityUrl from "../assets/providers/antigravity.svg";
import claudeSvg from "../assets/providers/claude.svg?raw";
import geminiSvg from "../assets/providers/gemini.svg?raw";
import openaiSvg from "../assets/providers/openai.svg?raw";
import grokSvg from "../assets/providers/grok.svg?raw";
import deepseekSvg from "../assets/providers/deepseek.svg?raw";
import qwenSvg from "../assets/providers/qwen.svg?raw";
import kimiSvg from "../assets/providers/kimi.svg?raw";
import mistralSvg from "../assets/providers/mistral.svg?raw";
import metaSvg from "../assets/providers/meta.svg?raw";
import nvidiaSvg from "../assets/providers/nvidia.svg?raw";
import zhipuSvg from "../assets/providers/zhipu.svg?raw";
import minimaxSvg from "../assets/providers/minimax.svg?raw";
import perplexitySvg from "../assets/providers/perplexity.svg?raw";
import openrouterSvg from "../assets/providers/openrouter.svg?raw";
import nousSvg from "../assets/providers/nousresearch.svg?raw";
import ollamaSvg from "../assets/providers/ollama.svg?raw";
import groqSvg from "../assets/providers/groq.svg?raw";
import telegramSvg from "../assets/sources/telegram.svg?raw";
import discordSvg from "../assets/sources/discord.svg?raw";

// ---------------------------------------------------------------------------
// Provider logos + friendly model names
// ---------------------------------------------------------------------------

interface ProviderInfo {
  key: string;
  label: string;
  svg?: string;
  imgUrl?: string;
}

const PROVIDERS: Array<{ test: RegExp; info: ProviderInfo }> = [
  { test: /claude|opus|sonnet|haiku|fable|anthropic/, info: { key: "anthropic", label: "Anthropic", svg: claudeSvg } },
  { test: /antigravity/, info: { key: "antigravity", label: "Antigravity", imgUrl: antigravityUrl } },
  { test: /gemini|gemma|google/, info: { key: "google", label: "Google", svg: geminiSvg } },
  { test: /grok|xai/, info: { key: "xai", label: "xAI", svg: grokSvg } },
  { test: /deepseek/, info: { key: "deepseek", label: "DeepSeek", svg: deepseekSvg } },
  { test: /qwen|qwq/, info: { key: "qwen", label: "Qwen", svg: qwenSvg } },
  { test: /kimi|moonshot/, info: { key: "kimi", label: "Moonshot", svg: kimiSvg } },
  { test: /mistral|mixtral|codestral|devstral/, info: { key: "mistral", label: "Mistral", svg: mistralSvg } },
  { test: /llama|meta-/, info: { key: "meta", label: "Meta", svg: metaSvg } },
  { test: /nemotron|nvidia/, info: { key: "nvidia", label: "NVIDIA", svg: nvidiaSvg } },
  { test: /glm|zhipu|z-ai/, info: { key: "zhipu", label: "Zhipu", svg: zhipuSvg } },
  { test: /minimax/, info: { key: "minimax", label: "MiniMax", svg: minimaxSvg } },
  { test: /sonar|perplexity/, info: { key: "perplexity", label: "Perplexity", svg: perplexitySvg } },
  { test: /hermes|nous/, info: { key: "nous", label: "Nous", svg: nousSvg } },
  { test: /gpt|codex|\bo[1-9]\b|o[1-9]-|openai|chatgpt/, info: { key: "openai", label: "OpenAI", svg: openaiSvg } },
  { test: /groq/, info: { key: "groq", label: "Groq", svg: groqSvg } },
  { test: /ollama/, info: { key: "ollama", label: "Ollama", svg: ollamaSvg } },
  { test: /openrouter/, info: { key: "openrouter", label: "OpenRouter", svg: openrouterSvg } },
];

const ANTIGRAVITY: ProviderInfo = { key: "antigravity", label: "Antigravity", imgUrl: antigravityUrl };

export function providerFor(model?: string | null): ProviderInfo | null {
  const m = (model || "").toLowerCase();
  if (!m) return null;
  // Prefer the model family (the part after "provider:"), then the provider prefix.
  const bare = m.includes(":") ? m.slice(m.indexOf(":") + 1) : m;
  // Antigravity serves other families (gemini-4-neon, claude-…); show its own logo, not the family's.
  if (/^antigravity/.test(m)) return ANTIGRAVITY;
  for (const p of PROVIDERS) if (p.test.test(bare)) return p.info;
  for (const p of PROVIDERS) if (p.test.test(m)) return p.info;
  return null;
}

const UPPER_WORDS = new Set(["gpt", "glm", "ai", "v2", "v3", "v4", "r1", "qwq"]);

/** "anthropic:claude-opus-5-5" -> "Opus 5.5", "gemini-4-neon" -> "Gemini 4 Neon". */
export function friendlyModelName(model?: string | null): string {
  if (!model) return "Default";
  const agyAcctMatch = model.match(/^antigravity-acp-(\d+):/i);
  const agyAcctNum = agyAcctMatch ? agyAcctMatch[1] : null;
  let m = model.replace(/^custom:[^:]+:/i, "");
  m = m.includes(":") ? m.slice(m.indexOf(":") + 1) : m;
  m = m.split("/").pop() || m;
  m = m.replace(/:thinking$|:free$/i, "");
  const claude = m.match(/^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?/i);
  const label = claude
    ? `${claude[1][0].toUpperCase() + claude[1].slice(1).toLowerCase()} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`
    : m
        .split(/[-_]/)
        .filter(Boolean)
        .map((w) => {
          const lw = w.toLowerCase();
          if (UPPER_WORDS.has(lw)) return lw.toUpperCase();
          if (/^\d/.test(w)) return w;
          return w[0].toUpperCase() + w.slice(1);
        })
        .join(" ")
        .replace(/^GPT /, "GPT-");
  return agyAcctNum ? `${label} (${agyAcctNum})` : label;
}

export const ProviderLogo = memo(function ProviderLogo({
  model,
  size = 22,
  fallback,
}: {
  model?: string | null;
  size?: number;
  fallback?: ReactNode;
}) {
  const p = providerFor(model);
  return (
    <span
      className={`jord-provider-logo${size >= 24 ? " is-framed" : ""}`}
      style={{ width: size, height: size, fontSize: Math.round(size * (size >= 24 ? 0.58 : 0.92)) }}
      title={p ? `${p.label} · ${friendlyModelName(model)}` : friendlyModelName(model)}
      aria-hidden="true"
    >
      {p?.imgUrl ? (
        <img
          src={p.imgUrl}
          alt=""
          className="jord-provider-logo-svg"
          style={{ width: "1em", height: "1em", objectFit: "contain" }}
        />
      ) : p?.svg ? (
        <span className="jord-provider-logo-svg" dangerouslySetInnerHTML={{ __html: p.svg }} />
      ) : (
        fallback ?? <span className="jord-provider-logo-svg">✦</span>
      )}
    </span>
  );
});

const SOURCE_LABELS: Record<string, string> = {
  telegram: "From Telegram",
  discord: "From Discord",
  local: "From the Hermes CLI",
  cli: "From the Hermes CLI",
  tui: "From the Hermes CLI",
  cron: "From a routine",
  desktop: "From Hermes Desktop",
};

/** Where a chat came from (Telegram, Discord, CLI, routine); nothing for chats made in Jord. */
export const ChatSourceBadge = memo(function ChatSourceBadge({ source }: { source?: string | null }) {
  const s = (source || "").toLowerCase();
  if (!s || s === "acp" || s === "jord") return null;
  const label = SOURCE_LABELS[s] || `From ${s}`;
  let icon: ReactNode;
  if (s === "telegram") icon = <span className="jord-source-svg" dangerouslySetInnerHTML={{ __html: telegramSvg }} />;
  else if (s === "discord") icon = <span className="jord-source-svg" dangerouslySetInnerHTML={{ __html: discordSvg }} />;
  else if (s === "cron") icon = <Clock size={12} strokeWidth={2.2} />;
  else if (s === "local" || s === "cli" || s === "tui") icon = <SquareTerminal size={12} strokeWidth={2.2} />;
  else icon = <Monitor size={12} strokeWidth={2.2} />;
  return (
    <span className="jord-source-badge" title={label} aria-label={label}>
      {icon}
    </span>
  );
});

/** Primary provider logo (most recent) plus optional count for sidebar rows. */
export const ChatProviderStack = memo(function ChatProviderStack({
  models,
  max = 1,
}: {
  models?: string[] | null;
  max?: number;
}) {
  if (!models || models.length === 0) return null;
  const seen = new Map<string, string>();
  for (const m of models) {
    const p = providerFor(m);
    const key = p?.key ?? `unknown:${m}`;
    // Keep latest occurrence so the most recently used provider comes last
    seen.delete(key);
    seen.set(key, m);
  }
  const list = [...seen.values()];
  const shown = list.slice(-max);
  const extra = list.length - shown.length;
  return (
    <span
      className="jord-row-providers"
      title={models.map((m) => friendlyModelName(m)).join(" · ")}
    >
      {shown.map((m) => (
        <ProviderLogo key={m} model={m} size={13} />
      ))}
      {extra > 0 ? <span className="jord-row-providers-more">+{extra}</span> : null}
    </span>
  );
});

// ---------------------------------------------------------------------------
// Server clock offset: keeps elapsed timers accurate even if the client's
// local clock (Windows PC, phone) is skewed relative to the bridge server.
// ---------------------------------------------------------------------------

let serverClockOffsetMs = 0;
let serverClockSynced = false;

export function syncServerClock(serverTimeSec?: number | null): void {
  if (typeof serverTimeSec !== "number" || !Number.isFinite(serverTimeSec) || serverTimeSec <= 0) return;
  const serverMs = serverTimeSec > 1e12 ? serverTimeSec : serverTimeSec * 1000;
  const sample = serverMs - Date.now();
  // Jump immediately on first sample or large shift (>2s); otherwise gently smooth network jitter.
  if (!serverClockSynced || Math.abs(sample - serverClockOffsetMs) > 2000) {
    serverClockOffsetMs = sample;
    serverClockSynced = true;
  } else {
    serverClockOffsetMs = serverClockOffsetMs * 0.7 + sample * 0.3;
  }
}

export function getServerNowMs(): number {
  return Date.now() + serverClockOffsetMs;
}

// ---------------------------------------------------------------------------
// Sidebar "running" counter: elapsed time in place of the timestamp, colored by
// how long it's been going (blue < 1m, white < 5m, amber after).
// ---------------------------------------------------------------------------

// Fallback start for turns the bridge didn't start (Telegram, Grok Bots, subagents):
// the first time this client saw it running. Forgotten once unseen for 30s.
const runFirstSeen = new Map<string, { at: number; seen: number }>();

function readRunSinceMs(id: string, startedAt?: number | null): number {
  const startedMs = toMs(startedAt);
  if (startedMs > 0) return startedMs;
  const now = getServerNowMs();
  const prev = runFirstSeen.get(id);
  return prev && now - prev.seen < 30_000 ? prev.at : now;
}

export const RunElapsed = memo(function RunElapsed({ id, startedAt }: { id: string; startedAt?: number | null }) {
  const [fallbackSince, setFallbackSince] = useState(() => readRunSinceMs(id, startedAt));
  const startedMs = toMs(startedAt);
  const since = startedMs > 0 ? startedMs : fallbackSince;

  useEffect(() => {
    const now = getServerNowMs();
    const resolved = readRunSinceMs(id, startedAt);
    runFirstSeen.set(id, { at: resolved, seen: now });
    if (runFirstSeen.size > 200) {
      for (const [k, v] of runFirstSeen) {
        if (now - v.seen > 300_000) runFirstSeen.delete(k);
      }
    }
    if (startedMs <= 0) setFallbackSince(resolved);
  }, [id, startedAt, startedMs]);

  const ms = useElapsed(since, true);
  const s = Math.floor(ms / 1000);
  const text = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
  const tone = s < 60 ? "is-fresh" : s < 300 ? "is-mid" : "is-long";
  return (
    <span className={`jord-run-elapsed ${tone}`} title={`Working for ${formatDuration(ms) || "0s"}`}>
      {text}
    </span>
  );
});

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

export function formatDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s - m * 60);
  if (m < 60) return rem ? `${m}m ${rem}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m - h * 60}m`;
}

export function toolDurationMs(tc: ToolCallItem): number | undefined {
  if (typeof tc.durationMs === "number") return tc.durationMs;
  if (tc.startedAt && tc.finishedAt) return tc.finishedAt - tc.startedAt;
  return undefined;
}

/** Re-renders every second while `active`, returning elapsed ms since `sinceMs` (server-clock aligned). */
export function useElapsed(sinceMs: number | undefined, active: boolean): number {
  const [now, setNow] = useState(() => getServerNowMs());
  useEffect(() => {
    if (!active) return;
    setNow(getServerNowMs());
    const id = window.setInterval(() => {
      if (!document.hidden) setNow(getServerNowMs());
    }, 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return sinceMs ? Math.max(0, now - sinceMs) : 0;
}

// ---------------------------------------------------------------------------
// Tool call naming: "terminal" + "git status", "read_file" + "server.py", …
// ---------------------------------------------------------------------------

function parseArgs(args: ToolCallItem["args"]): Record<string, unknown> {
  if (!args) return {};
  if (typeof args === "object") return args as Record<string, unknown>;
  try {
    const v = JSON.parse(args);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

const TARGET_KEYS = [
  "command",
  "CommandLine",
  "path",
  "Path",
  "file_path",
  "url",
  "query",
  "pattern",
  "name",
  "image_url",
  "video_url",
  "action",
  "Action",
  "toolSummary",
  "question",
];

function oneLine(s: string, max = 90): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function toolNameAndTarget(tc: ToolCallItem): { name: string; target?: string } {
  const args = parseArgs(tc.args);
  let name = tc.name || "tool";
  let target: string | undefined;

  // Live ACP titles look like "terminal: git status" or "Read server.py"
  const title = tc.title || "";
  const colon = title.match(/^([a-z0-9_]+):\s*(.+)$/i);
  if (colon) {
    name = colon[1];
    target = colon[2];
  } else if (title && title !== "Running tool" && title !== name) {
    target = title;
  }

  for (const k of TARGET_KEYS) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) {
      target = v;
      break;
    }
  }
  if (!target && Array.isArray(args.urls) && typeof args.urls[0] === "string") target = args.urls[0];
  if (!target && typeof args.code === "string") target = args.code.split("\n").find((l) => l.trim()) || undefined;

  if (target && /(^|\s)(\/|~\/)\S+/.test(target) && !/\s/.test(target.trim())) {
    // Show just the file name for path targets — full path stays in the detail view
    target = target.trim().replace(/\/+$/, "").split("/").pop() || target;
  }
  return { name, target: target ? oneLine(target) : undefined };
}

// ---------------------------------------------------------------------------
// File path chips (T3-style: file-type icon + basename)
// ---------------------------------------------------------------------------

const EXT_STYLE: Record<string, { icon: typeof File; color: string }> = {
  py: { icon: FileCode2, color: "#4b8bbe" },
  ts: { icon: FileCode2, color: "#3178c6" },
  tsx: { icon: FileCode2, color: "#3178c6" },
  js: { icon: FileCode2, color: "#e5c03b" },
  jsx: { icon: FileCode2, color: "#e5c03b" },
  mjs: { icon: FileCode2, color: "#e5c03b" },
  cjs: { icon: FileCode2, color: "#e5c03b" },
  rs: { icon: FileCode2, color: "#dea584" },
  go: { icon: FileCode2, color: "#00add8" },
  swift: { icon: FileCode2, color: "#f05138" },
  css: { icon: FileCode2, color: "#663399" },
  html: { icon: FileCode2, color: "#e34c26" },
  json: { icon: Braces, color: "#cbcb41" },
  yaml: { icon: Settings2, color: "#cb171e" },
  yml: { icon: Settings2, color: "#cb171e" },
  toml: { icon: Settings2, color: "#9c4221" },
  env: { icon: Settings2, color: "#e5c03b" },
  service: { icon: Settings2, color: "#8b949e" },
  sh: { icon: SquareTerminal, color: "#89e051" },
  bash: { icon: SquareTerminal, color: "#89e051" },
  ps1: { icon: SquareTerminal, color: "#5391fe" },
  md: { icon: FileText, color: "#519aba" },
  txt: { icon: FileText, color: "#8b949e" },
  log: { icon: FileText, color: "#8b949e" },
  csv: { icon: FileText, color: "#89e051" },
  png: { icon: FileImage, color: "#a074c4" },
  jpg: { icon: FileImage, color: "#a074c4" },
  jpeg: { icon: FileImage, color: "#a074c4" },
  gif: { icon: FileImage, color: "#a074c4" },
  svg: { icon: FileImage, color: "#ffb13b" },
  webp: { icon: FileImage, color: "#a074c4" },
};

const PATH_RE = /^(?:~\/|\/|\.{1,2}\/|[A-Za-z]:\\)?(?:[\w.@+-]+[/\\])*[\w.@+-]+\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?$|^(?:~\/[\w.@+-]+|\/[\w.@+-]+\/[\w.@+-]+)(?:\/[\w.@+-]+)*\/?$|^\/[\w.@+-]+\/$/;

const NON_PATH_NAMES = new Set([
  "node.js",
  "next.js",
  "vue.js",
  "nuxt.js",
  "react.js",
  "three.js",
  "chart.js",
  "d3.js",
  "express.js",
  "nest.js",
  "alpine.js",
  "solid.js",
  "bun.sh",
]);

/** True for things like `server.py`, `~/.hermes/config.yaml`, `/opt/app/`, `src/App.tsx:42`. */
export function looksLikePath(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 260 || /\s/.test(t)) return false;
  if (/^https?:/i.test(t) || /^[\d.]+$/.test(t)) return false;
  if (NON_PATH_NAMES.has(t.toLowerCase())) return false;
  if (!PATH_RE.test(t)) return false;
  // Bare "name.ext" only counts if the extension is a known file type (avoid "e.g." / "v1.2").
  if (!/[/\\]/.test(t)) {
    const ext = t.replace(/:\d+(:\d+)?$/, "").split(".").pop()?.toLowerCase() || "";
    return ext in EXT_STYLE || ["lock", "conf", "ini", "db", "sql", "pdf", "zip", "xml"].includes(ext);
  }
  // Avoid short "/a/b" shorthand tokens that have neither a file extension nor a trailing slash
  if (t.startsWith("/") && !t.endsWith("/") && !/\.[A-Za-z0-9]{1,8}(?::\d+(?::\d+)?)?$/.test(t) && t.split("/").filter(Boolean).length < 3) {
    return false;
  }
  return true;
}

export const FilePathChip = memo(function FilePathChip({
  path,
  label,
  onActivate,
}: {
  path: string;
  label?: ReactNode;
  onActivate?: (path: string) => void;
}) {
  const clean = path.trim();
  const noLine = clean.replace(/:\d+(:\d+)?$/, "");
  const isDir = noLine.endsWith("/");
  const base = noLine.replace(/\/+$/, "").split(/[/\\]/).pop() || noLine;
  const lineSuffix = clean.slice(noLine.length);
  const ext = base.includes(".") ? base.split(".").pop()!.toLowerCase() : "";
  const style = isDir ? { icon: Folder, color: "#8b949e" } : EXT_STYLE[ext] || { icon: File, color: "#8b949e" };
  const Icon = style.icon;
  return (
    <Tooltip
      placement="above"
      delay={250}
      content={
        <span className="jord-file-tip">
          <Icon size={13} strokeWidth={2.1} style={{ color: style.color, flexShrink: 0 }} />
          <span>{clean}</span>
        </span>
      }
    >
    <button
      type="button"
      className="jord-file-chip"
      aria-label={clean}
      onClick={() => onActivate?.(clean)}
    >
      <Icon size={13} strokeWidth={2.1} style={{ color: style.color, flexShrink: 0 }} />
      <span className="jord-file-chip-name">
        {label ?? (
          <>
            {base}
            {lineSuffix ? <span className="jord-file-chip-line">{lineSuffix}</span> : null}
          </>
        )}
      </span>
    </button>
    </Tooltip>
  );
});

// ---------------------------------------------------------------------------
// Side ticker (T3-style dashed rail: one tick per turn, click to jump)
// ---------------------------------------------------------------------------

export interface TickerItem {
  id: string;
  kind: "user" | "assistant";
  label: string;
}

export const MessageTicker = memo(function MessageTicker({
  items,
  scrollerSelector,
}: {
  items: TickerItem[];
  scrollerSelector: string;
}) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState<Set<string>>(new Set());
  const [hover, setHover] = useState<{ label: string; top: number; left: number } | null>(null);

  const findEl = useCallback(
    (id: string) => document.querySelector<HTMLElement>(`[data-jord-turn="${CSS.escape(id)}"]`),
    [],
  );

  // Key the IntersectionObserver solely on the ordered turn IDs so streaming tokens
  // never tear down & recreate the observer or query the DOM at 60fps.
  const idsKey = useMemo(() => items.map((it) => it.id).join("\0"), [items]);

  useEffect(() => {
    const ids = idsKey ? idsKey.split("\0") : [];
    const validIds = new Set(ids);
    setVisible((prev) => {
      let changed = false;
      for (const id of prev) {
        if (!validIds.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set<string>();
      for (const id of prev) if (validIds.has(id)) next.add(id);
      return next;
    });

    const scroller = document.querySelector<HTMLElement>(scrollerSelector);
    if (!scroller || typeof IntersectionObserver === "undefined" || ids.length < 2) return;
    const io = new IntersectionObserver(
      (entries) => {
        setVisible((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const e of entries) {
            const id = (e.target as HTMLElement).dataset.jordTurn;
            if (!id) continue;
            if (e.isIntersecting) {
              if (!next.has(id)) {
                next.add(id);
                changed = true;
              }
            } else if (next.delete(id)) {
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root: scroller, threshold: 0.01 },
    );
    for (const id of ids) {
      const el = findEl(id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [idsKey, scrollerSelector, findEl]);

  if (items.length < 2) return null;

  return (
    <div
      className="jord-ticker"
      ref={railRef}
      aria-label="Conversation outline"
      onScroll={() => setHover(null)}
    >
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          className={`jord-tick is-${it.kind}${visible.has(it.id) ? " is-visible" : ""}`}
          aria-label={it.label}
          onMouseEnter={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const rail = railRef.current?.getBoundingClientRect();
            setHover({
              label: it.label,
              top: r.top + r.height / 2,
              left: (rail?.right ?? r.right) + 8,
            });
          }}
          onMouseLeave={() => setHover(null)}
          onClick={() => findEl(it.id)?.scrollIntoView({ behavior: "smooth", block: "start" })}
        />
      ))}
      {hover && typeof document !== "undefined"
        ? createPortal(
            <div className="jord-ticker-tip is-portal" style={{ top: hover.top, left: hover.left }}>
              {hover.label}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
});
