import { extensions } from "../extensions";
import type { MobileTab } from "./app/appHelpers";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Clock,
  Columns2,
  Droplet,
  FolderOpen,
  Gauge,
  Layers,
  MessageSquare,
  Monitor,
  Moon,
  PenSquare,
  Search,
  Settings,
  Sparkles,
  Sun,
  Terminal,
  Zap,
} from "lucide-react";
import { toMs } from "../api";
import type { ChatSummary, ModelOption, ProviderUsageCard } from "../types";
import { ProviderLogo, friendlyModelName } from "./chatParts";

function shortRelTime(ts?: number | null): string {
  if (!ts) return "";
  const diffMin = Math.max(0, Math.round((Date.now() - toMs(ts)) / 60_000));
  if (diffMin < 1) return "now";
  if (diffMin < 60) return `${diffMin}m`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.round(hrs / 24)}d`;
}
import {
  fetchUsageProviders,
  findBetterSiblingAccount,
  getQuotaForModel,
  type QuotaSummary,
} from "./ModelPickerPopover";
import { parseModel } from "./modelGrouping";

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  chats: ChatSummary[];
  activeChatId: string | null;
  unreadChatIds: Set<string>;
  models: ModelOption[];
  activeModel: string;
  isDesktop: boolean;
  splitScreen: boolean;
  isDarkMode: boolean;
  onSelectChat: (chatId: string) => void;
  onSelectModel: (modelId: string) => void;
  onNewChat: () => void;
  onNavigateTab: (tab: MobileTab) => void;
  onToggleSplitScreen: () => void;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
  onOpenControls: () => void;
  onToggleMode: () => void;
}

interface PaletteItem {
  id: string;
  section: "Suggested" | "Actions" | "Navigate" | "Chats" | "Models";
  title: string;
  subtitle?: string;
  rightText?: string;
  rightTone?: "hi" | "mid" | "lo" | "muted";
  icon: ReactNode;
  keywords?: string;
  run: () => void;
}

function quotaTone(q: QuotaSummary | null): "hi" | "mid" | "lo" | "muted" {
  if (!q) return "muted";
  if (q.tightestRem <= 15) return "lo";
  if (q.tightestRem <= 45) return "mid";
  return "hi";
}

function formatCompactQuota(q: QuotaSummary | null): string | undefined {
  if (!q) return undefined;
  if (q.shortRem !== null && q.weeklyRem !== null) return `${q.shortRem}% · ${q.weeklyRem}%w`;
  if (q.shortRem !== null) return `${q.shortRem}%`;
  if (q.weeklyRem !== null) return `${q.weeklyRem}%w`;
  if (q.singleRem !== null) return `${q.singleRem}%`;
  return undefined;
}

export const CommandPalette = memo(function CommandPalette({
  isOpen,
  onClose,
  chats,
  activeChatId,
  unreadChatIds,
  models,
  activeModel,
  isDesktop,
  splitScreen,
  isDarkMode,
  onSelectChat,
  onSelectModel,
  onNewChat,
  onNavigateTab,
  onToggleSplitScreen,
  onOpenFiles,
  onOpenTerminal,
  onOpenControls,
  onToggleMode,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [usageCards, setUsageCards] = useState<ProviderUsageCard[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActiveIdx(0);
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    let alive = true;
    void fetchUsageProviders(false)
      .then((cards) => {
        if (alive) setUsageCards(cards);
      })
      .catch(() => {});
    return () => {
      alive = false;
      window.cancelAnimationFrame(raf);
      prevFocusRef.current?.focus?.();
    };
  }, [isOpen]);

  const siblingSuggestion = useMemo(
    () => findBetterSiblingAccount(activeModel, models, usageCards, 15),
    [activeModel, models, usageCards],
  );

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const matches = (haystack: string) => {
      if (!tokens.length) return true;
      const lower = haystack.toLowerCase();
      return tokens.every((t) => lower.includes(t));
    };

    const out: PaletteItem[] = [];

    // 1. Smart suggested failover when active account is low
    if (siblingSuggestion) {
      const title = `Switch to ${siblingSuggestion.targetLabel} (${siblingSuggestion.targetRem}%)`;
      if (matches(`${title} quota account switch failover`)) {
        out.push({
          id: "act:best-account",
          section: "Suggested",
          title,
          subtitle: `${siblingSuggestion.currentLabel} is at ${siblingSuggestion.currentRem}%`,
          rightText: `${siblingSuggestion.targetRem}%`,
          rightTone: "hi",
          icon: <Zap size={15} />,
          run: () => onSelectModel(siblingSuggestion.targetModelId),
        });
      }
    }

    // 2. Quick Actions
    const actions: PaletteItem[] = [
      {
        id: "act:new-chat",
        section: "Actions",
        title: "New chat",
        subtitle: "Start a fresh Jord conversation",
        icon: <PenSquare size={15} />,
        keywords: "create conversation thread",
        run: onNewChat,
      },
      ...(isDesktop
        ? [
            {
              id: "act:split",
              section: "Actions" as const,
              title: splitScreen ? "Close split screen" : "Open split screen (Chat + Screen)",
              subtitle: "Side-by-side live browser & chat",
              icon: <Columns2 size={15} />,
              keywords: "split screen side by side vnc browser",
              run: onToggleSplitScreen,
            },
          ]
        : []),
      {
        id: "act:files",
        section: "Actions",
        title: "Workspace files",
        subtitle: "Browse files on the server",
        icon: <FolderOpen size={15} />,
        keywords: "explorer directory code",
        run: onOpenFiles,
      },
      {
        id: "act:terminal",
        section: "Actions",
        title: "Quick terminal",
        subtitle: "Run a command on the server",
        icon: <Terminal size={15} />,
        keywords: "shell bash command",
        run: onOpenTerminal,
      },
      {
        id: "act:mode",
        section: "Actions",
        title: isDarkMode ? "Switch to light mode" : "Switch to dark mode",
        subtitle: "Toggle color scheme",
        icon: isDarkMode ? <Sun size={15} /> : <Moon size={15} />,
        keywords: "theme appearance color dark light",
        run: onToggleMode,
      },
      {
        id: "act:controls",
        section: "Actions",
        title: "Appearance & settings",
        subtitle: "Theme, reasoning effort, server URL",
        icon: <Settings size={15} />,
        keywords: "preferences theme config",
        run: onOpenControls,
      },
    ];
    for (const a of actions) {
      if (matches(`${a.title} ${a.subtitle || ""} ${a.keywords || ""}`)) out.push(a);
    }

    // 3. Navigation tabs
    const navs: PaletteItem[] = [
      { id: "nav:chat", section: "Navigate", title: "Chat", icon: <MessageSquare size={15} />, run: () => onNavigateTab("chat") },
      { id: "nav:screen", section: "Navigate", title: "Live Screen", subtitle: "Full-screen VNC desktop", icon: <Monitor size={15} />, run: () => onNavigateTab("screen") },
      { id: "nav:routines", section: "Navigate", title: "Routines", subtitle: "Scheduled cron jobs", icon: <Clock size={15} />, run: () => onNavigateTab("routines") },
      ...extensions.panels.map(({id, title, subtitle, Icon}) => ({
        id: "nav:" + id, section: "Navigate" as const, title, subtitle,
        icon: <Icon size={15} />, run: () => onNavigateTab(id),
      })),
      { id: "nav:usage", section: "Navigate", title: "Usage & Quotas", subtitle: "Live provider limits & tokens", icon: <Gauge size={15} />, run: () => onNavigateTab("usage") },
      { id: "nav:hub", section: "Navigate", title: "Hub & Memory", subtitle: "Bots & Hindsight memory", icon: <Layers size={15} />, run: () => onNavigateTab("hub") },
    ];
    for (const n of navs) {
      if (matches(`${n.title} ${n.subtitle || ""}`)) out.push(n);
    }

    // 4. Chats
    const maxChats = q ? 12 : 6;
    let chatAdded = 0;
    for (const c of chats) {
      if (c.isSubagent) continue;
      if (!matches(`${c.title} ${c.preview || ""} ${c.liveStatus || ""} ${c.model || ""}`)) continue;
      const isUnread = unreadChatIds.has(c.id);
      const isCurrent = c.id === activeChatId;
      out.push({
        id: `chat:${c.id}`,
        section: "Chats",
        title: c.title || "New chat",
        subtitle: c.isRunning
          ? c.liveStatus || "Working…"
          : c.preview || (c.model ? friendlyModelName(c.model) : undefined),
        rightText: isCurrent ? "Current" : c.isRunning ? "Live" : isUnread ? "New" : shortRelTime(c.lastActivityAt),
        rightTone: c.isRunning || isUnread ? "hi" : "muted",
        icon: <ProviderLogo model={c.model} size={15} />,
        run: () => onSelectChat(c.id),
      });
      chatAdded += 1;
      if (chatAdded >= maxChats) break;
    }

    // 5. Models (show top 6 when empty, up to 24 when searching)
    const maxModels = q ? 24 : 6;
    let modelAdded = 0;
    for (const m of models) {
      const parsed = parseModel(m);
      const friendly = friendlyModelName(m.id);
      if (!matches(`${friendly} ${m.id} ${m.name} ${parsed.providerLabel}`)) continue;
      const qSum = getQuotaForModel(m.id, usageCards);
      out.push({
        id: `model:${m.id}`,
        section: "Models",
        title: friendly,
        subtitle: parsed.providerLabel,
        rightText: formatCompactQuota(qSum),
        rightTone: quotaTone(qSum),
        icon: <ProviderLogo model={m.id} size={15} />,
        run: () => onSelectModel(m.id),
      });
      modelAdded += 1;
      if (modelAdded >= maxModels) break;
    }

    return out;
  }, [
    activeChatId,
    chats,
    isDarkMode,
    isDesktop,
    models,
    onNavigateTab,
    onNewChat,
    onOpenControls,
    onOpenFiles,
    onOpenTerminal,
    onSelectChat,
    onSelectModel,
    onToggleMode,
    onToggleSplitScreen,
    query,
    siblingSuggestion,
    splitScreen,
    unreadChatIds,
    usageCards,
  ]);

  useEffect(() => {
    setActiveIdx((prev) => (items.length ? Math.min(prev, items.length - 1) : 0));
  }, [items.length]);

  useEffect(() => {
    if (!isOpen) return;
    const listEl = listRef.current;
    if (!listEl) return;
    const row = listEl.querySelector<HTMLElement>(`[data-pal-idx="${activeIdx}"]`);
    if (!row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < listEl.scrollTop) listEl.scrollTop = top - 6;
    else if (bottom > listEl.scrollTop + listEl.clientHeight) {
      listEl.scrollTop = bottom - listEl.clientHeight + 6;
    }
  }, [activeIdx, isOpen]);

  if (!isOpen) return null;

  const execute = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  let lastSection = "";

  return createPortal(
    <div
      className="jord-cmdk-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="jord-cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            if (items.length) setActiveIdx((i) => (i + 1) % items.length);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (items.length) setActiveIdx((i) => (i - 1 + items.length) % items.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            execute(items[activeIdx]);
          }
        }}
      >
        <div className="jord-cmdk-head">
          <Search size={15} className="jord-cmdk-ic" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="jord-cmdk-input"
            placeholder="Jump to chat, switch model or account, run action…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
          />
          <kbd className="jord-cmdk-esc">Esc</kbd>
        </div>

        <div ref={listRef} className="jord-cmdk-list" role="listbox" aria-label="Results">
          {items.length === 0 ? (
            <div className="jord-cmdk-empty">
              <Sparkles size={16} aria-hidden="true" />
              <span>No matching chats, models, or actions</span>
            </div>
          ) : (
            items.map((item, idx) => {
              const showHdr = item.section !== lastSection;
              lastSection = item.section;
              const active = idx === activeIdx;
              return (
                <div key={item.id}>
                  {showHdr ? <div className="jord-cmdk-sec">{item.section}</div> : null}
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-pal-idx={idx}
                    className={`jord-cmdk-row${active ? " is-active" : ""}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => execute(item)}
                  >
                    <span className="jord-cmdk-row-ic">{item.icon}</span>
                    <span className="jord-cmdk-row-body">
                      <span className="jord-cmdk-row-title">{item.title}</span>
                      {item.subtitle ? (
                        <span className="jord-cmdk-row-sub">{item.subtitle}</span>
                      ) : null}
                    </span>
                    {item.rightText ? (
                      <span className={`jord-cmdk-row-right is-${item.rightTone || "muted"}`}>
                        {item.rightText}
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="jord-cmdk-foot">
          <span>↑↓ navigate</span>
          <span>↵ select</span>
          <span>⌘K / Ctrl+K toggle</span>
        </div>
      </div>
    </div>,
    document.body,
  );
});
