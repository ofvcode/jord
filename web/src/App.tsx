import { MarkdownProvider } from "./components/markdown/ChatMarkdown";
import { Component, Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { Theme, type ThemeMode } from "@astryxdesign/core/theme";
import { SyntaxTheme } from "@astryxdesign/core/theme/syntax";
import { ToastViewport } from "@astryxdesign/core/Toast";
import { MobileNav } from "@astryxdesign/core/MobileNav";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Banner } from "@astryxdesign/core/Banner";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Columns2,
  CornerDownRight,
  Droplet,
  Gauge,
  Layers,
  Menu,
  MessageSquare,
  MoreHorizontal,
  Monitor,
  PenSquare,
  Search,
  Server,
  Settings,
  WifiOff,
  X,
} from "lucide-react";
import { api, getEventsUrl, getServerUrl, getWsUrl, onServerUrlChange, type InboxItem } from "./api";
import { ensureServiceWorker } from "./push";
import { initialChatId, rememberChat } from "./chatSelection";
import { FollowUps } from "./components/FollowUps";
import { InboxTray } from "./components/InboxTray";
import { CommandPalette } from "./components/CommandPalette";
import { CompressionStatus, type CompressionState } from "./components/CompressionStatus";
import { nativeBridge } from "./native";
import {
  ASTRYX_THEMES,
  getLoadedThemeDefinition,
  loadSavedMode,
  loadSavedTheme,
  loadThemeDefinition,
  saveMode,
  saveTheme,
  type AstryxThemeId,
} from "./themes";
import type {
  ActiveRunState,
  BotProfile,
  ChatMessageItem,
  ChatSummary,
  GatewayServerRequest,
  GrokBotSummary,
  LiveToolStream,
  ModelOption,
  RoutineItem,
  SessionWakeup,
  StreamActivity,
  ToolCallItem,
  UploadedAttachment,
} from "./types";
import { type MascotMode } from "./components/JordMascot";
import { AgentAtWork, BotAvatar } from "./components/BotAvatar";
import { ChatView } from "./components/ChatView";
import {
  GrokBotControlSheet,
  GrokBotView,
  grokBotToProfile,
  type GrokLiveStatusInfo,
} from "./components/GrokBotView";
import { ChatProviderStack, ChatSourceBadge, RunElapsed, getServerNowMs, syncServerClock } from "./components/chatParts";
import {
  ChatRowMenu,
  DeleteChatDialog,
  RenameRow,
  UndoToast,
  readSkipDeleteConfirm,
  type ChatAction,
} from "./components/ChatActions";
import { useToast } from "@astryxdesign/core/Toast";
import { BrowserRail, SCREEN_AUTOTAKEOVER_KEY } from "./components/BrowserRail";

const ScreenView = lazy(() => import("./components/ScreenView").then((m) => ({ default: m.ScreenView })));
const RoutinesView = lazy(() => import("./components/RoutinesView").then((m) => ({ default: m.RoutinesView })));
const HubView = lazy(() => import("./components/HubView").then((m) => ({ default: m.HubView })));
const UsageView = lazy(() => import("./components/UsageView").then((m) => ({ default: m.UsageView })));
import {
  AddBotBottomSheet,
  ControlBottomSheet,
  FilesBottomSheet,
  ServerBottomSheet,
  TerminalBottomSheet,
} from "./components/Sheets";

type MobileTab = "chat" | "screen" | "routines" | "usage" | "hub";

class ViewErrorBoundary extends Component<
  { resetKey: string; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[Jord] View render error:", error, info.componentStack);
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <VStack
          gap={3}
          align="stretch"
          justify="center"
          style={{ flex: 1, height: "100%", paddingInline: "20px", maxWidth: 520, marginInline: "auto" }}
        >
          <Banner
            status="error"
            title="Something went wrong rendering this view"
            description={this.state.error.message || "Unexpected render error"}
          />
          <HStack gap={2}>
            <Button label="Try again" variant="primary" onClick={() => this.setState({ error: null })} />
            <Button label="Reload app" variant="secondary" onClick={() => window.location.reload()} />
          </HStack>
        </VStack>
      );
    }
    return this.props.children;
  }
}

const MobileTopbarTelemetry = memo(function MobileTopbarTelemetry({
  usedTokens,
  contextWindow,
}: {
  usedTokens?: number;
  contextWindow?: number;
}) {
  const usedTok = Math.max(0, usedTokens || 0);
  const maxTok = Math.max(1, contextWindow || 200_000);
  const ctxPct = usedTok > 0 ? Math.min(100, Math.round((Math.min(usedTok, maxTok) / maxTok) * 100)) : 0;
  if (ctxPct <= 0) return null;
  const ctxLevel = ctxPct > 70 ? "danger" : ctxPct >= 30 ? "warn" : "ok";
  return (
    <span className="jord-topbar-telemetry">
      {ctxPct > 0 ? (
        <span className="jord-topbar-ctx" data-level={ctxLevel}>
          {ctxPct}%
        </span>
      ) : null}
    </span>
  );
});

function parseMascotMode(mood?: string | null): MascotMode | null {
  switch (mood) {
    case "thinking":
    case "search":
    case "execute":
    case "edit":
    case "browse":
    case "idle":
      return mood;
    default:
      return null;
  }
}

function mascotModeForTool(tool: ToolCallItem): MascotMode {
  const kind = (tool.kind || "").toLowerCase();
  const name = `${tool.name} ${tool.title || ""}`.toLowerCase();
  if (
    name.includes("browser") ||
    name.includes("computer_use") ||
    kind === "fetch" ||
    name.includes("web_extract")
  ) {
    return "browse";
  }
  if (
    kind === "edit" ||
    name.includes("write_file") ||
    name.includes("patch") ||
    name.includes("edit")
  ) {
    return "edit";
  }
  if (
    kind === "search" ||
    kind === "read" ||
    name.includes("search") ||
    name.includes("read") ||
    name.includes("skill_view") ||
    name.includes("vision")
  ) {
    return "search";
  }
  return "execute";
}

function overlayActiveRun(
  baseMessages: ChatMessageItem[],
  run: ActiveRunState,
  fallbackModel: string,
): ChatMessageItem[] {
  const startedAt = run.startedAt || Date.now() / 1000;
  // Subagents persist each intermediate thought & tool step directly to SQLite while running,
  // so keep their persisted assistant rows and attach a live streaming tail marker instead of dropping them.
  if (run.isSubagent) {
    const kept = baseMessages.filter((m) => !m.streaming && m.id !== run.runId);
    kept.push({
      id: run.runId,
      role: "assistant",
      content: run.content || "",
      reasoning: run.reasoning || "",
      toolCalls: run.toolCalls || [],
      timestamp: startedAt,
      model: run.model || fallbackModel,
      streaming: true,
    });
    return kept;
  }

  // Only drop stale streaming placeholders or intermediate SQLite assistant rows from THIS
  // active turn (strictly AFTER the latest user message), never earlier completed/interrupted turns.
  let lastUserIdx = -1;
  let lastUserTs = 0;
  for (let i = baseMessages.length - 1; i >= 0; i -= 1) {
    if (baseMessages[i].role === "user") {
      lastUserIdx = i;
      lastUserTs = baseMessages[i].timestamp || 0;
      break;
    }
  }
  const effectiveStartedAt = lastUserTs > 0 ? Math.max(startedAt, lastUserTs) : startedAt;
  const cleaned = baseMessages.filter((m, idx) => {
    if (m.streaming || m.id === run.runId) return false;
    if (idx > lastUserIdx && m.role === "assistant" && (m.timestamp || 0) >= effectiveStartedAt - 2) {
      return false;
    }
    return true;
  });

  // Ensure the active run's user message is visible even if SQLite hasn't flushed it yet
  if (run.userMessage) {
    const uText = (run.userMessage.content || "").trim();
    const hasAttachments = Boolean(run.userMessage.attachments && run.userMessage.attachments.length > 0);
    if (uText || hasAttachments) {
      const tail = cleaned.slice(-4);
      const alreadyPresent = tail.some(
        (m) =>
          m.role === "user" &&
          (uText
            ? (m.content || "").trim() === uText
            : Boolean(m.attachments && m.attachments.length > 0) &&
              m.id === run.userMessage?.id) &&
          Math.abs((m.timestamp || 0) - startedAt) < 120,
      );
      if (!alreadyPresent) {
        cleaned.push({
          id: run.userMessage.id || `user-${run.runId}`,
          role: "user",
          content: run.userMessage.content || "",
          attachments: run.userMessage.attachments,
          timestamp: run.userMessage.timestamp || startedAt,
        });
      }
    }
  }

  // Preserve any steers sent during this active run if SQLite hasn't persisted them yet
  if (run.steers && run.steers.length > 0) {
    for (const s of run.steers) {
      const sText = (s.text || "").trim();
      if (!sText) continue;
      const already = cleaned.some(
        (m) =>
          m.role === "user" &&
          (m.content || "").trim() === sText &&
          Math.abs((m.timestamp || 0) - (s.timestamp || startedAt)) < 120,
      );
      if (!already) {
        cleaned.push({
          id: s.id || `steer-${s.timestamp}`,
          role: "user",
          content: sText,
          timestamp: s.timestamp || startedAt,
          steered: true,
        });
      }
    }
  }

  cleaned.push({
    id: run.runId,
    role: "assistant",
    content: run.content || "",
    reasoning: run.reasoning || "",
    toolCalls: run.toolCalls || [],
    timestamp: effectiveStartedAt,
    model: run.model || fallbackModel,
    quotaDelta: run.quotaDelta ?? undefined,
    streaming: true,
  });

  return cleaned;
}

function JordAppInner({
  themeId,
  mode,
  onChangeTheme,
  onChangeMode,
}: {
  themeId: AstryxThemeId;
  mode: ThemeMode;
  onChangeTheme: (id: AstryxThemeId) => void;
  onChangeMode: (m: ThemeMode) => void;
}) {
  const isDesktop = useIsDesktop();
  const showToast = useToast();
  const [tab, setTab] = useState<MobileTab>("chat");
  const [booting, setBooting] = useState(true);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [bots, setBots] = useState<BotProfile[]>([]);
  const [grokBots, setGrokBots] = useState<GrokBotSummary[]>([]);
  const [activeGrokBotKey, setActiveGrokBotKey] = useState<string | null>(null);
  const [grokBotsOpen, setGrokBotsOpen] = useState<boolean>(false);
  // Resolve avatars for chat events across both bot rosters.
  const noteBots = useMemo<BotProfile[]>(
    () => [...bots, ...grokBots.map((gb) => ({ ...grokBotToProfile(gb), handle: gb.key }))],
    [bots, grokBots],
  );
  const [grokControlsOpen, setGrokControlsOpen] = useState<boolean>(false);
  const [grokLiveStatus, setGrokLiveStatus] = useState<GrokLiveStatusInfo>({
    botKey: "",
    working: false,
    status: "",
    startedAt: null,
  });
  const [models, setModels] = useState<ModelOption[]>([]);
  const [defaultModel, setDefaultModel] = useState("grok-4.7");
  const [defaultReasoning, setDefaultReasoning] = useState("medium");
  const [defaultReasoningOptions, setDefaultReasoningOptions] = useState<string[]>([
    "none",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  const [routines, setRoutines] = useState<RoutineItem[]>([]);

  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<ChatSummary | null>(null);
  const [activeBot, setActiveBot] = useState<BotProfile | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [activity, setActivity] = useState<StreamActivity>("idle");
  const [activeLiveStatus, setActiveLiveStatus] = useState<string | null>(null);
  const [activeLiveMood, setActiveLiveMood] = useState<MascotMode | null>(null);
  const [activeToolStream, setActiveToolStream] = useState<LiveToolStream | null>(null);
  const [pendingRequests, setPendingRequests] = useState<GatewayServerRequest[]>([]);
  const [sessionWakeups, setSessionWakeups] = useState<SessionWakeup[]>([]);
  // Approvals, codes and questions waiting on you across every chat (bridge /api/inbox).
  const [inboxItems, setInboxItems] = useState<InboxItem[]>([]);
  const [approvalsToInbox, setApprovalsToInbox] = useState(false);
  const inboxPollRef = useRef<() => void>(() => {});
  // Context compression in the open chat (bridge "compression" events): drives the top-bar mascot.
  const [compression, setCompression] = useState<CompressionState | null>(null);
  const compressionClearRef = useRef<number | undefined>(undefined);
  const [wsState, setWsState] = useState<"connected" | "reconnecting">("connected");
  const streaming = activity !== "idle";

  useEffect(() => {
    if (!streaming) {
      setActiveLiveStatus(null);
      setActiveLiveMood(null);
      setActiveToolStream(null);
    }
  }, [streaming]);

  // Mobile navigation & sheets
  const [navOpen, setNavOpen] = useState(false);
  const [chatSearch, setChatSearch] = useState("");
  const [controlsOpen, setControlsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [addBotOpen, setAddBotOpen] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [splitScreen, setSplitScreen] = useState(false);
  const [splitDragging, setSplitDragging] = useState(false);
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("jord.split.ratio"));
      if (Number.isFinite(v) && v >= 0.3 && v <= 0.68) return v;
    } catch {
      /* ignore */
    }
    return 0.46;
  });
  const splitStageRef = useRef<HTMLDivElement | null>(null);
  const isDesktopRef = useRef(isDesktop);
  isDesktopRef.current = isDesktop;
  const [unreadChatIds, setUnreadChatIds] = useState<Set<string>>(() => new Set());

  const chatCacheRef = useRef<Map<string, { messages: ChatMessageItem[]; session: ChatSummary | null }>>(
    new Map(),
  );
  const prevRunningIdsRef = useRef<Set<string>>(new Set());
  const sseConnectedRef = useRef(false);
  const connectRef = useRef<(() => WebSocket) | null>(null);
  const wakeSocketRef = useRef<(() => void) | null>(null);
  const flushPendingRef = useRef<(() => void) | null>(null);
  const pendingSendQueueRef = useRef<Array<{ sessionId: string; payload: string }>>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const hiddenAtRef = useRef<number>(0);
  const streamingMsgIdRef = useRef<string | null>(null);
  const cancelledRunIdRef = useRef<string | null>(null);
  const messagesSessionIdRef = useRef<string | null>(null);
  const loadVersion = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const selectionGenRef = useRef(0);
  const bootstrappingRef = useRef(false);
  const lastChatsSigRef = useRef("");
  const lastGrokSigRef = useRef("");
  const chatsRef = useRef<ChatSummary[]>([]);
  chatsRef.current = chats;
  const activeChatIdRef = useRef<string | null>(null);
  activeChatIdRef.current = activeChatId;
  const activeSessionRef = useRef<ChatSummary | null>(null);
  activeSessionRef.current = activeSession;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const streamModel = useRef(defaultModel);
  streamModel.current = activeSession?.model || defaultModel;

  const refreshRoutines = useCallback(async () => {
    try {
      const res = await api.getRoutines();
      setRoutines(res.routines || []);
    } catch {
      // ignore transient errors
    }
  }, []);

  const refreshBots = useCallback(async () => {
    try {
      const res = await api.getBots();
      const list = res.bots || [];
      setBots(list);
      setActiveBot((prev) => prev || list[0] || null);
    } catch {
      // ignore
    }
  }, []);

  const refreshGrokBots = useCallback(async () => {
    try {
      const res = await api.getGrokBots();
      if (res.ok && Array.isArray(res.bots)) {
        const sig = JSON.stringify(res.bots);
        if (sig !== lastGrokSigRef.current) {
          lastGrokSigRef.current = sig;
          setGrokBots(res.bots);
        }
      }
    } catch {
      // ignore transient errors
    }
  }, []);

  const putChatCache = useCallback(
    (chatId: string, msgs: ChatMessageItem[], sess: ChatSummary | null) => {
      const map = chatCacheRef.current;
      map.delete(chatId);
      map.set(chatId, { messages: msgs, session: sess });
      if (map.size > 15) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
    },
    [],
  );

  const refreshChats = useCallback(async () => {
    const res = await api.listChats();
    const list = res.chats || [];
    // Detect background runs that just finished so we can show unread completion dots
    const nextRunning = new Set<string>();
    const newlyFinished: string[] = [];
    for (const c of list) {
      if (c.isRunning) {
        nextRunning.add(c.id);
      } else if (prevRunningIdsRef.current.has(c.id) && c.id !== activeChatIdRef.current) {
        newlyFinished.push(c.id);
      }
    }
    prevRunningIdsRef.current = nextRunning;
    if (newlyFinished.length > 0) {
      setUnreadChatIds((prev) => {
        const next = new Set(prev);
        for (const id of newlyFinished) next.add(id);
        return next;
      });
    }
    const sig = JSON.stringify(list);
    if (sig !== lastChatsSigRef.current) {
      lastChatsSigRef.current = sig;
      setChats(list);
    }
    return { chats: list, mainSessionId: res.mainSessionId };
  }, []);

  const loadChatMessages = useCallback(
    async (chatId: string, options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const version = ++loadVersion.current;
      loadAbortRef.current?.abort();
      const ctrl = new AbortController();
      loadAbortRef.current = ctrl;
      if (!silent) {
        setConnectionError(null);
        setLoadingMessages(true);
      }
      try {
        const res = await api.getMessages(chatId, true, ctrl.signal);
        if (version !== loadVersion.current) return;
        setConnectionError(null);
        messagesSessionIdRef.current = chatId;
        setActiveSession(res.session);
        const run = res.activeRun;
        if (run && run.running && run.runId !== cancelledRunIdRef.current) {
          streamingMsgIdRef.current = run.runId;
          setActivity(run.activity === "idle" ? "thinking" : run.activity);
          setActiveLiveStatus(run.liveStatus || null);
          setActiveLiveMood(parseMascotMode(run.liveMood));
          const merged = overlayActiveRun(res.messages || [], run, res.session?.model || streamModel.current);
          setMessages(merged);
          putChatCache(chatId, merged, res.session);
        } else {
          streamingMsgIdRef.current = null;
          setActivity("idle");
          setActiveLiveStatus(null);
          setActiveLiveMood(null);
          const loaded = res.messages || [];
          setMessages(loaded);
          putChatCache(chatId, loaded, res.session);
        }
      } catch (err: unknown) {
        if ((err as Error)?.name === "AbortError") return;
        if (!silent && version === loadVersion.current) {
          setConnectionError(err instanceof Error ? err.message : "Failed to load chat");
        }
      } finally {
        if (!silent && version === loadVersion.current) setLoadingMessages(false);
      }
    },
    [putChatCache],
  );

  const bootstrap = useCallback(async () => {
    if (bootstrappingRef.current) return;
    bootstrappingRef.current = true;
    const selection = selectionGenRef.current;
    const server = getServerUrl();
    setBooting(true);
    setConnectionError(null);
    try {
      const health = await api.health();
      syncServerClock(health.timestamp);
      if (health.defaultModel) setDefaultModel(health.defaultModel);
      if (health.defaultReasoningEffort) setDefaultReasoning(health.defaultReasoningEffort);

      const [initialChats] = await Promise.all([
        refreshChats(),
        refreshRoutines(),
        refreshBots(),
        refreshGrokBots(),
        api
          .getModels()
          .then((m) => {
            setModels(m.models || []);
            if (m.defaultModel) setDefaultModel(m.defaultModel);
            if (m.defaultReasoningEffort) setDefaultReasoning(m.defaultReasoningEffort);
            if (m.reasoningOptions?.length) setDefaultReasoningOptions(m.reasoningOptions);
          })
          .catch(() => {}),
      ]);

      if (selection !== selectionGenRef.current || server !== getServerUrl()) return;
      let targetSid = initialChatId(server, nativeBridge.isIOS(), initialChats);
      if (!targetSid) {
        const created = await api.createChat({ title: "Jord", isMain: true });
        targetSid = created.id;
        await refreshChats();
        if (selection !== selectionGenRef.current || server !== getServerUrl()) return;
      }
      setActiveChatId(targetSid);
      await loadChatMessages(targetSid);
    } catch (err: unknown) {
      setConnectionError(
        err instanceof Error ? err.message : "Could not reach Jord bridge on this network.",
      );
    } finally {
      bootstrappingRef.current = false;
      setBooting(false);
    }
  }, [loadChatMessages, refreshBots, refreshChats, refreshGrokBots, refreshRoutines]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // Wait until the session metadata belongs to the selected chat. A push or
  // a manual switch may change activeChatId while its messages are loading.
  useEffect(() => {
    if (activeSession && activeSession.id === activeChatId) {
      rememberChat(getServerUrl(), nativeBridge.isIOS(), activeSession);
    }
  }, [activeChatId, activeSession?.id, activeSession?.isBotChat, activeSession?.botId]);

  // Keep LRU chat cache synchronized with live turns on the active chat
  useEffect(() => {
    const sid = activeChatIdRef.current;
    if (sid && messagesSessionIdRef.current === sid && messages.length > 0 && activity === "idle") {
      putChatCache(sid, messages, activeSessionRef.current);
    }
  }, [activity, messages, putChatCache]);

  // Unified real-time SSE event stream: pushes sidebar, inbox, quota, and status changes instantaneously
  useEffect(() => {
    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let chatsDebounce: number | null = null;
    let closed = false;

    const scheduleChatsRefresh = () => {
      if (chatsDebounce !== null) return;
      chatsDebounce = window.setTimeout(() => {
        chatsDebounce = null;
        if (!document.hidden) void refreshChats().catch(() => {});
      }, 140);
    };

    const connect = () => {
      if (closed || document.hidden || typeof EventSource === "undefined") return;
      if (es) {
        es.close();
        es = null;
      }
      try {
        es = new EventSource(getEventsUrl());
      } catch {
        sseConnectedRef.current = false;
        return;
      }
      es.onopen = () => {
        sseConnectedRef.current = true;
      };
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type?: string; sessionId?: string; event?: string; text?: string };
          if (msg.type === "chats") {
            if (msg.event === "done" && msg.sessionId && msg.sessionId !== activeChatIdRef.current) {
              setUnreadChatIds((prev) => {
                if (prev.has(msg.sessionId!)) return prev;
                const next = new Set(prev);
                next.add(msg.sessionId!);
                return next;
              });
            }
            scheduleChatsRefresh();
          } else if (msg.type === "status" && msg.sessionId) {
            setChats((prev) => {
              let changed = false;
              const next = prev.map((c) => {
                if (c.id !== msg.sessionId) return c;
                if (c.liveStatus === (msg.text || null) && c.isRunning) return c;
                changed = true;
                return { ...c, isRunning: true, liveStatus: msg.text || null };
              });
              return changed ? next : prev;
            });
          } else if (msg.type === "inbox") {
            inboxPollRef.current();
          } else if (msg.type === "quota") {
            window.dispatchEvent(new CustomEvent("jord:quota-updated"));
          } else if (msg.type === "grok") {
            void refreshGrokBots();
          }
        } catch {
          /* ignore malformed event */
        }
      };
      es.onerror = () => {
        sseConnectedRef.current = false;
        if (es) {
          es.close();
          es = null;
        }
        if (!closed && !document.hidden && reconnectTimer === null) {
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connect();
          }, 4000);
        }
      };
    };

    connect();
    const onVis = () => {
      if (document.hidden) {
        sseConnectedRef.current = false;
        if (es) {
          es.close();
          es = null;
        }
      } else {
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    const unsubUrl = onServerUrlChange(() => connect());
    return () => {
      closed = true;
      sseConnectedRef.current = false;
      document.removeEventListener("visibilitychange", onVis);
      unsubUrl();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (chatsDebounce !== null) window.clearTimeout(chatsDebounce);
      if (es) es.close();
    };
  }, [refreshChats, refreshGrokBots]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshGrokBots();
    }, 10_000);
    return () => window.clearInterval(id);
  }, [refreshGrokBots]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshChats().catch(() => {});
    }, 30_000);
    return () => window.clearInterval(id);
  }, [refreshChats]);

  // Resilient WebSocket with auto-reconnect, ping/pong zombie detection, and live run_state hydration
  useEffect(() => {
    if (!activeChatId) return;
    setPendingRequests([]);
    setSessionWakeups([]);
    if (compressionClearRef.current) {
      window.clearTimeout(compressionClearRef.current);
      compressionClearRef.current = undefined;
    }
    setCompression(null);
    setWsState("connected");
    cancelledRunIdRef.current = null;
    let closed = false;
    let hasConnectedOnce = false;
    let lastOpenWasReconnect = false;
    let reconnectAttempt = 0;
    let reconnectTimer: number | null = null;
    let connectTimer: number | null = null;
    let reconnectingBadgeTimer: number | null = null;
    let pingInterval: number | null = null;
    let pongTimer: number | null = null;
    let postDoneSyncTimer: number | null = null;
    let lastWakeAt = 0;
    let pendingDelta = "";
    let pendingThought = "";
    let flushRafId = 0;

    const clearConnectTimer = () => {
      if (connectTimer !== null) {
        window.clearTimeout(connectTimer);
        connectTimer = null;
      }
    };

    const clearTimers = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      clearConnectTimer();
      if (reconnectingBadgeTimer !== null) {
        window.clearTimeout(reconnectingBadgeTimer);
        reconnectingBadgeTimer = null;
      }
      if (pingInterval !== null) {
        window.clearInterval(pingInterval);
        pingInterval = null;
      }
      if (pongTimer !== null) {
        window.clearTimeout(pongTimer);
        pongTimer = null;
      }
      if (postDoneSyncTimer !== null) {
        window.clearTimeout(postDoneSyncTimer);
        postDoneSyncTimer = null;
      }
      if (compressionClearRef.current) {
        window.clearTimeout(compressionClearRef.current);
        compressionClearRef.current = undefined;
      }
    };

    const clearPongTimer = () => {
      if (pongTimer !== null) {
        window.clearTimeout(pongTimer);
        pongTimer = null;
      }
    };

    const clearReconnectingBadge = () => {
      if (reconnectingBadgeTimer !== null) {
        window.clearTimeout(reconnectingBadgeTimer);
        reconnectingBadgeTimer = null;
      }
      setWsState("connected");
    };

    const flushPendingChunks = () => {
      if (flushRafId) {
        window.cancelAnimationFrame(flushRafId);
        flushRafId = 0;
      }
      const mid = streamingMsgIdRef.current;
      if (!mid || (!pendingDelta && !pendingThought)) {
        pendingDelta = "";
        pendingThought = "";
        return;
      }
      const d = pendingDelta;
      const t = pendingThought;
      pendingDelta = "";
      pendingThought = "";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === mid
            ? {
                ...m,
                content: d ? m.content + d : m.content,
                reasoning: t ? (m.reasoning || "") + t : m.reasoning,
              }
            : m,
        ),
      );
    };

    const scheduleFlush = () => {
      if (!flushRafId) {
        flushRafId = window.requestAnimationFrame(flushPendingChunks);
      }
    };

    const scheduleReconnect = (immediate = false) => {
      if (closed) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const delays = [250, 1000, 2200, 4000, 6000];
      const delay = immediate
        ? 0
        : delays[Math.min(reconnectAttempt, delays.length - 1)];
      reconnectAttempt += 1;
      // Grace period before flashing "Reconnecting…" so brief background resumes stay invisible
      if (reconnectingBadgeTimer === null) {
        reconnectingBadgeTimer = window.setTimeout(() => {
          reconnectingBadgeTimer = null;
          if (!closed && (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)) {
            setWsState("reconnecting");
          }
        }, 1600);
      }
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        if (!closed) connect();
      }, delay);
    };

    const abandonAndReconnect = (staleWs: WebSocket | null, resetBackoff = false) => {
      clearConnectTimer();
      clearPongTimer();
      if (pingInterval !== null) {
        window.clearInterval(pingInterval);
        pingInterval = null;
      }
      if (staleWs && wsRef.current === staleWs) {
        wsRef.current = null;
      }
      if (resetBackoff) {
        reconnectAttempt = 0;
        scheduleReconnect(true);
      } else {
        scheduleReconnect(false);
      }
      if (staleWs) {
        try {
          staleWs.close();
        } catch {
          // ignore
        }
      }
    };

    const sendProbe = (deadlineMs: number) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
          abandonAndReconnect(ws, false);
        }
        return;
      }
      try {
        ws.send(JSON.stringify({ type: "ping" }));
        clearPongTimer();
        pongTimer = window.setTimeout(() => {
          pongTimer = null;
          if (!closed && wsRef.current === ws) {
            abandonAndReconnect(ws, false);
          }
        }, deadlineMs);
      } catch {
        abandonAndReconnect(ws, false);
      }
    };

    const connect = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const existing = wsRef.current;
      if (existing) {
        if (existing.readyState === WebSocket.CONNECTING || existing.readyState === WebSocket.OPEN) {
          return existing;
        }
        wsRef.current = null;
        try {
          existing.close();
        } catch {
          // ignore
        }
      }
      if (pingInterval !== null) {
        window.clearInterval(pingInterval);
        pingInterval = null;
      }
      const ws = new WebSocket(getWsUrl(`/api/ws/chat/${encodeURIComponent(activeChatId)}`));
      wsRef.current = ws;

      // Guard against iOS Safari / Tailscale handshakes wedged in CONNECTING for 60s+
      clearConnectTimer();
      connectTimer = window.setTimeout(() => {
        connectTimer = null;
        if (!closed && wsRef.current === ws && ws.readyState === WebSocket.CONNECTING) {
          abandonAndReconnect(ws, false);
        }
      }, 7000);

      ws.onopen = () => {
        if (closed || wsRef.current !== ws) return;
        clearConnectTimer();
        const wasReconnect = hasConnectedOnce;
        lastOpenWasReconnect = wasReconnect;
        hasConnectedOnce = true;
        reconnectAttempt = 0;
        clearReconnectingBadge();
        setConnectionError(null);

        // Flush only items queued for THIS sessionId; preserve all remaining unsent items on failure.
        if (pendingSendQueueRef.current.length > 0) {
          const allQueued = pendingSendQueueRef.current.splice(0);
          const forThis = allQueued.filter((q) => q.sessionId === activeChatId);
          const forOthers = allQueued.filter((q) => q.sessionId !== activeChatId);
          if (forOthers.length > 0) {
            pendingSendQueueRef.current.push(...forOthers);
          }
          for (let i = 0; i < forThis.length; i += 1) {
            try {
              ws.send(forThis[i].payload);
            } catch {
              pendingSendQueueRef.current.unshift(...forThis.slice(i));
              break;
            }
          }
        }

        // Start heartbeat to catch silent Tailscale / iOS zombie sockets
        if (pingInterval !== null) window.clearInterval(pingInterval);
        pingInterval = window.setInterval(() => {
          if (document.visibilityState === "visible") {
            sendProbe(5000);
          }
        }, 18_000);

        if (wasReconnect) {
          void refreshChats().catch(() => {});
        }
      };

      ws.onmessage = (evt) => {
        if (closed || wsRef.current !== ws) return;
        clearPongTimer();
        try {
          const data = JSON.parse(String(evt.data));
          const type = data.type;

          if (type === "pong") {
            return;
          }

          if (type === "run_state") {
            const wasReconnecting = lastOpenWasReconnect;
            lastOpenWasReconnect = false;
            if (data.running && data.runId && data.runId !== cancelledRunIdRef.current) {
              flushPendingChunks();
              const run = data as ActiveRunState;
              streamingMsgIdRef.current = run.runId;
              setActivity(run.activity === "idle" ? "thinking" : run.activity);
              setActiveLiveStatus(run.liveStatus || null);
              setActiveLiveMood(parseMascotMode(run.liveMood));
              setActiveToolStream(run.toolStream || null);
              // Only overlay onto messages if messages already belong to this chat; otherwise
              // loadChatMessages() will hydrate with activeRun once it resolves.
              if (messagesSessionIdRef.current === activeChatId) {
                setMessages((prev) => overlayActiveRun(prev, run, streamModel.current));
              }
              if (run.usedTokens || run.contextWindow || run.model) {
                setActiveSession((prev) =>
                  prev && prev.id === activeChatId
                    ? {
                        ...prev,
                        usedTokens: run.usedTokens ?? prev.usedTokens,
                        contextWindow: run.contextWindow ?? prev.contextWindow,
                        model: run.model ?? prev.model,
                      }
                    : prev,
                );
              }
            } else {
              // Server says no run is active right now — if we reconnected or had a stale stream, pull missed messages silently!
              const hadStaleStream = Boolean(streamingMsgIdRef.current);
              if (hadStaleStream || wasReconnecting) {
                streamingMsgIdRef.current = null;
                setActivity("idle");
                void loadChatMessages(activeChatId, { silent: true });
              }
            }
            return;
          }

          const messageId = data.runId || streamingMsgIdRef.current;

          if (type === "turn_start") {
            if (postDoneSyncTimer !== null) {
              window.clearTimeout(postDoneSyncTimer);
              postDoneSyncTimer = null;
            }
            cancelledRunIdRef.current = null;
            flushPendingChunks();
            setActivity("thinking");
            setActiveLiveStatus(null);
            setActiveLiveMood(null);
            setActiveToolStream(null);
            const mid = data.runId || `stream-${Date.now()}`;
            streamingMsgIdRef.current = mid;
            messagesSessionIdRef.current = activeChatId;
            setMessages((prev) => {
              if (prev.some((m) => m.id === mid)) return prev;
              return [
                ...prev,
                {
                  id: mid,
                  role: "assistant",
                  content: "",
                  timestamp: data.timestamp || Date.now() / 1000,
                  toolCalls: [],
                  reasoning: "",
                  streaming: true,
                  model: data.model || streamModel.current,
                },
              ];
            });
          } else if (type === "delta") {
            const chunk = String(data.text || "");
            if (messageId && chunk && messageId !== cancelledRunIdRef.current) {
              streamingMsgIdRef.current = messageId;
              setActivity("writing");
              setActiveToolStream(null);
              pendingDelta += chunk;
              scheduleFlush();
            }
          } else if (type === "thought") {
            const chunk = String(data.text || "");
            if (messageId && chunk && messageId !== cancelledRunIdRef.current) {
              streamingMsgIdRef.current = messageId;
              setActivity("thinking");
              setActiveToolStream(null);
              pendingThought += chunk;
              scheduleFlush();
            }
          } else if (type === "tool_stream") {
            if (data.clear) {
              setActiveToolStream(null);
            } else if (!messageId || messageId !== cancelledRunIdRef.current) {
              if (messageId) {
                streamingMsgIdRef.current = messageId;
                setActivity("casting");
              }
              setActiveToolStream({
                tool: String(data.tool || ""),
                path: typeof data.path === "string" && data.path ? data.path : undefined,
                text: String(data.text || ""),
                mode: data.mode === "write" ? "write" : "cmd",
              });
            }
          } else if (type === "tool_start") {
            if (messageId && messageId === cancelledRunIdRef.current) return;
            flushPendingChunks();
            setActiveToolStream(null);
            if (messageId) {
              streamingMsgIdRef.current = messageId;
              setActivity("casting");
            }
            const tc: ToolCallItem = {
              id: data.toolCallId || `tc-${Date.now()}`,
              name: data.title || "tool",
              title: data.title || "Running tool",
              kind: data.kind,
              args: data.rawInput,
              status: data.status || "in_progress",
              startedAt: Date.now(),
            };
            setMessages((prev) =>
              prev.map((m) =>
                m.id === messageId
                  ? {
                      ...m,
                      toolCalls: (m.toolCalls || []).some((x) => x.id === tc.id)
                        ? m.toolCalls
                        : [...(m.toolCalls || []), tc],
                    }
                  : m,
              ),
            );
          } else if (type === "tool_update") {
            const outText =
              typeof data.rawOutput === "string"
                ? data.rawOutput
                : data.rawOutput
                  ? JSON.stringify(data.rawOutput, null, 2)
                  : undefined;
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== messageId) return m;
                const updated = (m.toolCalls || []).map((tc) =>
                  tc.id === data.toolCallId
                    ? {
                        ...tc,
                        title: data.title || tc.title,
                        status: data.status || tc.status,
                        output: outText ?? tc.output,
                        finishedAt:
                          tc.finishedAt ??
                          (data.status === "completed" || data.status === "failed"
                            ? Date.now()
                            : undefined),
                      }
                    : tc,
                );
                return { ...m, toolCalls: updated };
              }),
            );
          } else if (type === "status_update") {
            if (typeof data.status === "string" && data.status.trim()) {
              setActiveLiveStatus(data.status.trim());
            }
            const parsedMood = parseMascotMode(data.mood);
            if (parsedMood) {
              setActiveLiveMood(parsedMood);
            }
          } else if (type === "quota_delta" && data.quotaDelta) {
            const qd = data.quotaDelta;
            const targetId = data.runId || streamingMsgIdRef.current;
            const targetTs = typeof data.timestamp === "number" ? data.timestamp : 0;
            window.dispatchEvent(new CustomEvent("jord:quota-updated"));
            setMessages((prev) => {
              let matched = false;
              const next = prev.map((m) => {
                if (targetId && m.id === targetId) {
                  matched = true;
                  return { ...m, quotaDelta: qd };
                }
                return m;
              });
              if (matched) return next;
              // If the turn already reloaded from SQLite, attach to the latest assistant row near targetTs
              for (let i = next.length - 1; i >= 0; i -= 1) {
                const m = next[i];
                if (m.role !== "assistant" || m.compaction) continue;
                if (!targetTs || Math.abs((m.timestamp || 0) - targetTs) <= 30) {
                  next[i] = { ...m, quotaDelta: qd };
                  return next;
                }
                break;
              }
              return prev;
            });
          } else if (type === "steer_ack") {
            // Live turn accepted our steering guidance; keep streaming uninterrupted.
          } else if (type === "subagent_progress") {
            // Live subagent persisted a new thought or tool step in SQLite — pull silently so the UI stays live.
            void loadChatMessages(activeChatId, { silent: true });
          } else if (type === "compression") {
            const next = data as CompressionState;
            if (compressionClearRef.current) window.clearTimeout(compressionClearRef.current);
            setCompression(next);
            if (next.state === "done") {
              if (!next.noop) void loadChatMessages(activeChatId, { silent: true });
              const nowSec = getServerNowMs() / 1000;
              const shownFor = Math.max(0, 5000 - Math.max(0, nowSec - (next.doneAt || nowSec)) * 1000);
              compressionClearRef.current = window.setTimeout(() => setCompression(null), shownFor);
            }
          } else if (type === "server_request" && data.request?.id) {
            inboxPollRef.current();
            const req = data.request as GatewayServerRequest;
            setPendingRequests((prev) => {
              if (prev.some((r) => r.id === req.id)) {
                return prev.map((r) => (r.id === req.id ? req : r));
              }
              return [...prev, req];
            });
          } else if (type === "server_request_cancel" && data.id) {
            inboxPollRef.current();
            const cancelId = String(data.id);
            setPendingRequests((prev) => prev.filter((r) => r.id !== cancelId));
          } else if (type === "server_request_ack") {
            // Settled on gateway authority.
          } else if (type === "wakeups_updated" && Array.isArray(data.wakeups)) {
            const nextList = data.wakeups as SessionWakeup[];
            setSessionWakeups(nextList);
            const targetSid = String(data.sessionId || activeChatId);
            setChats((prev) =>
              prev.map((c) =>
                c.id === targetSid
                  ? { ...c, wakeupCount: nextList.length, nextWakeup: nextList[0] ?? null }
                  : c,
              ),
            );
          } else if (type === "wakeup_missed") {
            const wk = data.wakeup as SessionWakeup | undefined;
            showToastRef.current({
              body: `Missed wakeup: ${wk?.reason || "Scheduled wakeup"}`,
              type: "error",
            });
          } else if (type === "notice") {
            // e.g. "Sent /queue to the running turn" — the reply stream carries the result
          } else if (type === "usage") {
            setActiveSession((prev) =>
              prev && prev.id === activeChatId
                ? {
                    ...prev,
                    usedTokens: data.usedTokens ?? prev.usedTokens,
                    contextWindow: data.contextWindow ?? prev.contextWindow,
                  }
                : prev,
            );
          } else if (type === "done" || type === "cancelled") {
            const wasCancelled = type === "cancelled";
            flushPendingChunks();
            setActivity("idle");
            setMessages((prev) =>
              prev
                .map((m) =>
                  m.id === messageId
                    ? {
                        ...m,
                        streaming: false,
                        timestamp: data.timestamp || m.timestamp,
                        model: data.model || m.model,
                        ...(wasCancelled
                          ? {
                              interrupted: true,
                              turnStatus: { kind: "interrupted" as const, label: "Interrupted" },
                            }
                          : {}),
                      }
                    : m,
                )
                .filter(
                  (m) =>
                    m.id !== messageId ||
                    Boolean(
                      m.content?.trim() ||
                        m.reasoning?.trim() ||
                        (m.toolCalls && m.toolCalls.length > 0) ||
                        (m.images && m.images.length > 0) ||
                        m.turnStatus ||
                        m.interrupted,
                    ),
                ),
            );
            if (data.usedTokens || data.contextWindow || data.model) {
              setActiveSession((prev) =>
                prev && prev.id === activeChatId
                  ? {
                      ...prev,
                      usedTokens: data.usedTokens ?? prev.usedTokens,
                      contextWindow: data.contextWindow ?? prev.contextWindow,
                      model: data.model ?? prev.model,
                      messageCount: wasCancelled ? prev.messageCount : (prev.messageCount || 0) + 2,
                    }
                  : prev,
              );
            }
            streamingMsgIdRef.current = null;
            if (!wasCancelled) {
              window.dispatchEvent(new CustomEvent("jord:quota-updated"));
            }
            void refreshChats().catch(() => {});
            // Pull canonical persisted transcript (picks up MEDIA: images & exact final DB state)
            if (postDoneSyncTimer !== null) window.clearTimeout(postDoneSyncTimer);
            postDoneSyncTimer = window.setTimeout(() => {
              if (!closed && !streamingMsgIdRef.current) {
                void loadChatMessages(activeChatId, { silent: true });
              }
            }, 350);
          } else if (type === "error") {
            flushPendingChunks();
            setActivity("idle");
            setMessages((prev) =>
              prev.map((m) =>
                m.id === messageId
                  ? {
                      ...m,
                      streaming: false,
                      content: m.content
                        ? `${m.content}\n\n> Error: ${data.message}`
                        : `> Error: ${data.message}`,
                    }
                  : m,
              ),
            );
            streamingMsgIdRef.current = null;
            void refreshChats().catch(() => {});
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        // onclose always follows and schedules reconnect
      };

      ws.onclose = () => {
        if (closed || wsRef.current !== ws) return;
        clearConnectTimer();
        clearPongTimer();
        if (pingInterval !== null) {
          window.clearInterval(pingInterval);
          pingInterval = null;
        }
        // Keep visible chat & trigger automatic reconnect instead of dropping dead!
        scheduleReconnect(false);
      };
      return ws;
    };

    const wakeAndResync = () => {
      if (closed) return;
      const now = Date.now();
      // iOS fires visibilitychange + pageshow + focus back-to-back within ms — coalesce to 1 wake
      if (now - lastWakeAt < 650) return;
      lastWakeAt = now;

      const hiddenMs = hiddenAtRef.current > 0 ? now - hiddenAtRef.current : 0;
      hiddenAtRef.current = 0;

      const ws = wsRef.current;
      let recycled = false;
      if (
        !ws ||
        ws.readyState === WebSocket.CLOSED ||
        ws.readyState === WebSocket.CLOSING ||
        ws.readyState === WebSocket.CONNECTING
      ) {
        // Also abandon sockets stuck in CONNECTING across iOS sleep/Tailscale resume
        abandonAndReconnect(ws, true);
        recycled = true;
      } else if (ws.readyState === WebSocket.OPEN) {
        if (hiddenMs >= 12_000) {
          // iOS almost always kills backgrounded sockets after ~12-30s; recycle immediately
          // instead of waiting on a dead pong timeout.
          abandonAndReconnect(ws, true);
          recycled = true;
        } else {
          // Quick app switch: probe socket; if dead, abandonAndReconnect opens a fresh pipe
          sendProbe(1500);
          try {
            ws.send(JSON.stringify({ type: "sync" }));
          } catch {
            abandonAndReconnect(ws, true);
            recycled = true;
          }
        }
      }
      // If socket was recycled, run_state on open will trigger silent reload; otherwise fetch now.
      if (!recycled) {
        void loadChatMessages(activeChatId, { silent: true });
      }
      void refreshChats().catch(() => {});
    };

    connectRef.current = connect;
    wakeSocketRef.current = wakeAndResync;
    flushPendingRef.current = flushPendingChunks;
    connect();
    return () => {
      closed = true;
      clearTimers();
      if (flushRafId) window.cancelAnimationFrame(flushRafId);
      connectRef.current = null;
      wakeSocketRef.current = null;
      flushPendingRef.current = null;
      const ws = wsRef.current;
      wsRef.current = null;
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [activeChatId, loadChatMessages, refreshChats]);

  // Auto-recover immediately when returning to the app, unlocking iPhone, or Tailscale comes back online
  useEffect(() => {
    void ensureServiceWorker();
    const onSwMessage = (ev: MessageEvent) => {
      const msg = ev.data as { type?: string; sessionId?: string } | null;
      if (msg?.type === "jord_open_chat" && msg.sessionId) {
        ++selectionGenRef.current;
        setTab("chat");
        setNavOpen(false);
        setActiveChatId(msg.sessionId);
        void loadChatMessages(msg.sessionId);
      }
    };
    navigator.serviceWorker?.addEventListener?.("message", onSwMessage);
    return () => {
      navigator.serviceWorker?.removeEventListener?.("message", onSwMessage);
    };
  }, [loadChatMessages]);

  useEffect(() => {
    const handleWake = () => {
      if (document.visibilityState === "hidden") {
        if (!hiddenAtRef.current) hiddenAtRef.current = Date.now();
        return;
      }
      if (!activeChatId) {
        void bootstrap();
        return;
      }
      wakeSocketRef.current?.();
    };
    const handleOnline = () => {
      if (!activeChatId) {
        void bootstrap();
        return;
      }
      wakeSocketRef.current?.();
    };

    document.addEventListener("visibilitychange", handleWake);
    window.addEventListener("pageshow", handleWake);
    window.addEventListener("focus", handleWake);
    window.addEventListener("online", handleOnline);
    return () => {
      document.removeEventListener("visibilitychange", handleWake);
      window.removeEventListener("pageshow", handleWake);
      window.removeEventListener("focus", handleWake);
      window.removeEventListener("online", handleOnline);
    };
  }, [activeChatId, bootstrap]);

  // Notify native Swift iOS shell when mounted & subscribe to Quick Actions / foreground wake
  useEffect(() => {
    nativeBridge.ready();
  }, []);

  const handleNewChatRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    return nativeBridge.subscribe((ev) => {
      if (ev.type === "foreground") {
        if (!activeChatIdRef.current) {
          void bootstrap();
        } else {
          wakeSocketRef.current?.();
        }
      } else if (ev.type === "openNewChat") {
        setNavOpen(false);
        void handleNewChatRef.current();
      } else if (ev.type === "openTab" && ev.tab) {
        setNavOpen(false);
        setTab(ev.tab);
        if (ev.tab === "routines") void refreshRoutines();
        if (ev.tab === "hub") void refreshBots();
      } else if (ev.type === "openControls") {
        setNavOpen(false);
        setControlsOpen(true);
      }
    });
  }, [bootstrap, refreshBots, refreshRoutines]);

  const sendOrQueueWs = useCallback((sessionId: string, body: Record<string, unknown>) => {
    const payload = JSON.stringify(body);
    const socket = wsRef.current;
    if (socket?.readyState === WebSocket.OPEN && activeChatIdRef.current === sessionId) {
      try {
        socket.send(payload);
        return;
      } catch {
        // Fall through to queue + reconnect
      }
    }
    pendingSendQueueRef.current.push({ sessionId, payload });
    if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
      connectRef.current?.();
    }
  }, []);

  const handleSend = useCallback(
    (text: string, attachments: UploadedAttachment[]) => {
      const sid = activeChatIdRef.current;
      if (!sid) return;
      nativeBridge.haptic("light");
      cancelledRunIdRef.current = null;
      const now = Date.now() / 1000;
      messagesSessionIdRef.current = sid;
      setMessages((prev) => [
        ...prev,
        {
          id: `user-${Date.now()}`,
          role: "user",
          content: text,
          attachments,
          timestamp: now,
        },
      ]);
      sendOrQueueWs(sid, { type: "prompt", text, attachments });
    },
    [sendOrQueueWs],
  );

  const openControls = useCallback(() => setControlsOpen(true), []);

  const handleSteer = useCallback(
    (rawText: string) => {
      const cleaned = rawText.replace(/^\/steer\b\s*/i, "").trim();
      const sid = activeChatIdRef.current;
      if (!cleaned || !sid) return;
      nativeBridge.haptic("light");
      // Flush any buffered pre-steer deltas before splitting the live message
      flushPendingRef.current?.();
      const now = Date.now() / 1000;
      const steerMsg: ChatMessageItem = {
        id: `steer-${Date.now()}`,
        role: "user",
        content: cleaned,
        timestamp: now,
        steered: true,
      };
      const activeMid = streamingMsgIdRef.current;
      setMessages((prev) => {
        if (!activeMid) return [...prev, steerMsg];
        const idx = prev.findIndex((m) => m.id === activeMid);
        if (idx === -1) return [...prev, steerMsg];
        const liveMsg = prev[idx];
        const hasLiveWork = Boolean(
          (liveMsg.content && liveMsg.content.trim()) ||
            (liveMsg.reasoning && liveMsg.reasoning.trim()) ||
            (liveMsg.toolCalls && liveMsg.toolCalls.length > 0),
        );
        if (!hasLiveWork) {
          // Still thinking with no output yet: put the steer above the empty live placeholder
          // so the working spinner stays at the bottom.
          return [...prev.slice(0, idx), steerMsg, ...prev.slice(idx)];
        }
        // Freeze the pre-steer work above the steer message, and continue live streaming below it
        // so the live view matches the exact chronological order Hermes persists to SQLite.
        const frozenPre: ChatMessageItem = {
          ...liveMsg,
          id: `${activeMid}-pre-${Date.now()}`,
          streaming: false,
        };
        const continuation: ChatMessageItem = {
          id: activeMid,
          role: "assistant",
          content: "",
          reasoning: "",
          toolCalls: [],
          timestamp: now,
          model: liveMsg.model || streamModel.current,
          streaming: true,
        };
        return [...prev.slice(0, idx), frozenPre, steerMsg, continuation, ...prev.slice(idx + 1)];
      });

      sendOrQueueWs(sid, { type: "steer", text: cleaned });
    },
    [sendOrQueueWs],
  );

  const handleMidrunCommand = useCallback(
    (text: string) => {
      const sid = activeChatIdRef.current;
      if (!sid) return;
      if (/^\/steer\b/i.test(text.trim())) {
        handleSteer(text);
        return;
      }
      setMessages((prev) => [
        ...prev,
        { id: `user-${Date.now()}`, role: "user", content: text, timestamp: Date.now() / 1000 },
      ]);
      sendOrQueueWs(sid, { type: "midrun_command", text });
    },
    [handleSteer, sendOrQueueWs],
  );

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let forbidden = false;
    let inFlight = false;
    let rerunQueued = false;
    let lastItemsSig = "";
    let lastApprovals: boolean | null = null;
    let ctrl: AbortController | null = null;

    const schedule = (ms: number) => {
      if (!alive || forbidden || document.hidden) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => void poll(), ms);
    };

    const poll = async () => {
      if (!alive || forbidden || document.hidden) return;
      if (inFlight) {
        rerunQueued = true;
        return;
      }
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      inFlight = true;
      ctrl = new AbortController();
      let nextDelay = sseConnectedRef.current ? 15_000 : 4000;
      try {
        const res = await api.inbox(ctrl.signal);
        if (!alive) return;
        syncServerClock(res.now);
        const items = res.items || [];
        const sig = items.length === 0 ? "[]" : JSON.stringify(items);
        if (sig !== lastItemsSig) {
          lastItemsSig = sig;
          setInboxItems(items);
        }
        const approvals = Boolean(res.approvalsToInbox);
        if (approvals !== lastApprovals) {
          lastApprovals = approvals;
          setApprovalsToInbox(approvals);
        }
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        if (String(err).includes("owner-only")) forbidden = true;
        else nextDelay = 6000;
      } finally {
        inFlight = false;
        ctrl = null;
      }
      if (!alive || forbidden) return;
      if (rerunQueued) {
        rerunQueued = false;
        schedule(150);
      } else {
        schedule(nextDelay);
      }
    };
    inboxPollRef.current = () => void poll();
    if (!document.hidden) void poll();
    const onVis = () => {
      if (document.hidden) {
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
      } else {
        void poll();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive = false;
      ctrl?.abort();
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  useEffect(() => {
    const open = () => setTab("screen");
    window.addEventListener("jord:open-screen", open);
    return () => window.removeEventListener("jord:open-screen", open);
  }, []);

  const waitingChatIds = useMemo(() => new Set(inboxItems.map((i) => i.sessionId)), [inboxItems]);
  // The open chat shows its own card under the Working row, so the tray lists the other chats.
  const trayItems = useMemo(
    () =>
      inboxItems.filter(
        (i) => !(tab === "chat" && !activeGrokBotKey && i.sessionId === activeChatId),
      ),
    [inboxItems, tab, activeGrokBotKey, activeChatId],
  );

  const handleInboxRespond = useCallback((item: InboxItem, result: Record<string, unknown>) => {
    setInboxItems((prev) => prev.filter((i) => i.request.id !== item.request.id));
    setPendingRequests((prev) => prev.filter((r) => r.id !== item.request.id));
    nativeBridge.haptic("selection");
    void api
      .respondInbox(item.sessionId, item.request.id, result)
      .catch((err) => {
        showToastRef.current({
          body: err instanceof Error ? err.message : "Could not send response",
          type: "error",
        });
      })
      .finally(() => inboxPollRef.current());
  }, []);

  const handleToggleApprovals = useCallback((next: boolean) => {
    setApprovalsToInbox(next);
    void api.setInboxSettings(next).catch(() => setApprovalsToInbox(!next));
  }, []);

  const handleRespondServerRequest = useCallback(
    (requestId: string, result: Record<string, unknown>) => {
      const sid = activeChatIdRef.current;
      setPendingRequests((prev) => prev.filter((r) => r.id !== requestId));
      setInboxItems((prev) => prev.filter((i) => i.request.id !== requestId));
      if (!sid) return;
      sendOrQueueWs(sid, {
        type: "server_request_response",
        id: requestId,
        result,
      });
    },
    [sendOrQueueWs],
  );

  const openFiles = useCallback(() => setFilesOpen(true), []);
  const openTerminal = useCallback(() => setTerminalOpen(true), []);
  const openServer = useCallback(() => {
    if (nativeBridge.openServerSettings()) return;
    setServerOpen(true);
  }, []);
  const openAddBot = useCallback(() => setAddBotOpen(true), []);
  const handleBootstrap = useCallback(() => {
    void bootstrap();
  }, [bootstrap]);

  const handleStop = useCallback(() => {
    nativeBridge.haptic("medium");
    const sid = activeChatIdRef.current;
    if (sid) {
      sendOrQueueWs(sid, { type: "cancel" });
    }
    setActivity("idle");
    const messageId = streamingMsgIdRef.current;
    cancelledRunIdRef.current = messageId;
    streamingMsgIdRef.current = null;
    if (messageId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, streaming: false } : m)),
      );
    }
  }, [sendOrQueueWs]);

  const handleSelectChat = useCallback(
    async (chatId: string) => {
      const gen = ++selectionGenRef.current;
      nativeBridge.haptic("selection");
      setActiveGrokBotKey(null);
      streamingMsgIdRef.current = null;
      cancelledRunIdRef.current = null;
      setUnreadChatIds((prev) => {
        if (!prev.has(chatId)) return prev;
        const next = new Set(prev);
        next.delete(chatId);
        return next;
      });
      const hit = chatCacheRef.current.get(chatId);
      if (chatId !== activeChatIdRef.current) {
        if (hit) {
          // 0ms instant switch from LRU cache, then silently reconcile in background
          messagesSessionIdRef.current = chatId;
          setMessages(hit.messages);
          setActiveSession(hit.session ?? chatsRef.current.find((c) => c.id === chatId) ?? null);
          setLoadingMessages(false);
        } else {
          messagesSessionIdRef.current = null;
          setMessages([]);
          const cached = chatsRef.current.find((c) => c.id === chatId) ?? null;
          setActiveSession(cached);
        }
      }
      setActiveChatId(chatId);
      setActivity("idle");
      setTab("chat");
      await loadChatMessages(chatId, hit ? { silent: true } : undefined);
      if (gen !== selectionGenRef.current) return;
    },
    [loadChatMessages],
  );

  const handleNewChat = useCallback(async () => {
    const gen = ++selectionGenRef.current;
    nativeBridge.haptic("light");
    setActiveGrokBotKey(null);
    try {
      const created = await api.createChat({
        botId: "jord",
        isMain: false,
      });
      if (gen !== selectionGenRef.current) return;
      await refreshChats();
      if (gen !== selectionGenRef.current) return;
      ++loadVersion.current;
      loadAbortRef.current?.abort();
      setLoadingMessages(false);
      setActivity("idle");
      streamingMsgIdRef.current = null;
      cancelledRunIdRef.current = null;
      messagesSessionIdRef.current = created.id;
      setActiveChatId(created.id);
      setActiveSession(created);
      setMessages([]);
      setTab("chat");
    } catch (err: unknown) {
      if (gen !== selectionGenRef.current) return;
      setConnectionError(err instanceof Error ? err.message : "Could not create chat");
    }
  }, [refreshChats]);
  handleNewChatRef.current = handleNewChat;

  // ---- Chat row actions: ⋯ menu / right-click, rename, pin, archive, delete (confirm + Undo) ----
  const UNDO_MS = 6000;
  const [chatMenu, setChatMenu] = useState<{ chatId: string; x: number; y: number } | null>(null);
  const [renamingChatId, setRenamingChatId] = useState<string | null>(null);
  const [confirmDeleteChat, setConfirmDeleteChat] = useState<ChatSummary | null>(null);
  const [removedChatIds, setRemovedChatIds] = useState<Set<string>>(() => new Set());
  const [pendingRemoval, setPendingRemoval] = useState<{ chat: ChatSummary; kind: "delete" | "archive"; key: number } | null>(null);
  const pendingRef = useRef<{ chat: ChatSummary; kind: "delete" | "archive"; timer: number } | null>(null);

  const handleCloseChatMenu = useCallback(() => setChatMenu(null), []);
  const handleCancelDelete = useCallback(() => setConfirmDeleteChat(null), []);
  const handleToggleSplitScreen = useCallback(() => {
    setSplitScreen((prev) => {
      const next = !prev;
      if (next) setTab("chat");
      return next;
    });
  }, []);
  const handleOpenScreen = useCallback(() => {
    if (isDesktopRef.current) {
      setTab("chat");
      setSplitScreen(true);
      return;
    }
    setTab("screen");
  }, []);
  const handleInboxOpen = useCallback(
    (item: InboxItem) => {
      setActiveGrokBotKey(null);
      setTab("chat");
      void handleSelectChat(item.sessionId);
    },
    [handleSelectChat],
  );
  const handleInboxTakeOver = useCallback(async (item: InboxItem) => {
    try {
      await api.focusBrowserWindow(item.sessionId);
    } catch {
      /* browser window may have closed; still open screen */
    }
    try {
      sessionStorage.setItem(SCREEN_AUTOTAKEOVER_KEY, "1");
    } catch {
      /* ignore */
    }
    setActiveGrokBotKey(null);
    if (isDesktopRef.current) {
      setTab("chat");
      setSplitScreen(true);
      return;
    }
    setTab("screen");
  }, []);

  // Global Cmd+K / Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdkOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Persist split screen width ratio
  useEffect(() => {
    try {
      localStorage.setItem("jord.split.ratio", String(splitRatio));
    } catch {
      /* ignore */
    }
  }, [splitRatio]);

  const startSplitDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const stage = splitStageRef.current;
    if (!stage) return;
    e.preventDefault();
    setSplitDragging(true);
    const rect = stage.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      if (rect.width <= 0) return;
      const rightW = rect.right - ev.clientX;
      const ratio = Math.max(0.3, Math.min(0.68, rightW / rect.width));
      setSplitRatio(ratio);
    };
    const onUp = () => {
      setSplitDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, []);

  const handleForkChat = useCallback(
    async (opts?: { modelId?: string; promptText?: string }) => {
      const sid = activeChatIdRef.current;
      if (!sid) return;
      try {
        const forked = await api.forkChat(sid, opts?.modelId ? { modelId: opts.modelId } : undefined);
        await refreshChats();
        await handleSelectChat(forked.id);
        showToastRef.current({ type: "info", body: `Branched chat: ${forked.title}` });
        if (opts?.promptText && opts.promptText.trim()) {
          handleSend(opts.promptText.trim(), []);
        }
      } catch (err) {
        showToastRef.current({
          type: "error",
          body: err instanceof Error ? err.message : "Couldn't fork chat",
        });
      }
    },
    [handleSelectChat, handleSend, refreshChats],
  );

  const unhideChat = useCallback((id: string) => {
    setRemovedChatIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const commitRemoval = useCallback(
    async (p: { chat: ChatSummary; kind: "delete" | "archive" }, keepalive = false) => {
      try {
        if (p.kind === "delete") {
          if (keepalive) {
            void fetch(`${getServerUrl()}/api/chats/${encodeURIComponent(p.chat.id)}`, { method: "DELETE", keepalive: true });
            return;
          }
          await api.deleteChat(p.chat.id);
        } else {
          if (keepalive) {
            void api.patchChat(p.chat.id, { hidden: true }, { keepalive: true }).catch(() => {});
            return;
          }
          await api.patchChat(p.chat.id, { hidden: true });
        }
        await refreshChats();
        unhideChat(p.chat.id);
      } catch (err: unknown) {
        unhideChat(p.chat.id);
        let msg = err instanceof Error ? err.message : String(err);
        try {
          msg = (JSON.parse(msg) as { detail?: string }).detail || msg;
        } catch {
          // plain text error
        }
        showToastRef.current({ body: `Couldn't ${p.kind} “${p.chat.title}”: ${msg}`, type: "error" });
      }
    },
    [refreshChats, unhideChat],
  );

  const flushPendingRemoval = useCallback(
    (keepalive = false) => {
      const p = pendingRef.current;
      if (!p) return;
      window.clearTimeout(p.timer);
      pendingRef.current = null;
      setPendingRemoval(null);
      void commitRemoval(p, keepalive);
    },
    [commitRemoval],
  );

  // Closing the app inside the Undo window still finishes the removal.
  useEffect(() => {
    const onHide = () => flushPendingRemoval(true);
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [flushPendingRemoval]);

  const startChatRemoval = useCallback(
    (chat: ChatSummary, kind: "delete" | "archive") => {
      flushPendingRemoval();
      setRemovedChatIds((prev) => new Set(prev).add(chat.id));
      if (chat.id === activeChatIdRef.current) {
        const list = chatsRef.current;
        const next = list.find(
          (c) => c.id !== chat.id && !c.isMain && !c.isBotChat && !c.isSubagent && !removedChatIds.has(c.id),
        );
        const fallback =
          next?.id ||
          list.find((c) => c.id !== chat.id && c.isMain)?.id ||
          list.find((c) => c.id !== chat.id && !removedChatIds.has(c.id))?.id;
        if (fallback) {
          void handleSelectChat(fallback);
        } else {
          void handleNewChat();
        }
      }
      const timer = window.setTimeout(() => flushPendingRemoval(), UNDO_MS);
      pendingRef.current = { chat, kind, timer };
      setPendingRemoval({ chat, kind, key: Date.now() });
    },
    [flushPendingRemoval, handleNewChat, handleSelectChat, removedChatIds],
  );

  const undoChatRemoval = useCallback(() => {
    const p = pendingRef.current;
    if (!p) return;
    window.clearTimeout(p.timer);
    pendingRef.current = null;
    setPendingRemoval(null);
    unhideChat(p.chat.id);
  }, [unhideChat]);

  const requestDeleteChat = useCallback(
    (chat: ChatSummary) => {
      if (chat.isRunning) {
        showToastRef.current({ body: "That chat is still running. Stop it first.", type: "info" });
        return;
      }
      if (readSkipDeleteConfirm()) startChatRemoval(chat, "delete");
      else setConfirmDeleteChat(chat);
    },
    [startChatRemoval],
  );

  const handleChatAction = useCallback(
    async (chat: ChatSummary, action: ChatAction) => {
      if (action === "rename") setRenamingChatId(chat.id);
      else if (action === "delete") requestDeleteChat(chat);
      else if (action === "archive") startChatRemoval(chat, "archive");
      else if (action === "pin") {
        const pinned = !chat.pinned;
        setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, pinned } : c)));
        try {
          await api.patchChat(chat.id, { pinned });
        } catch {
          setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, pinned: !pinned } : c)));
          showToastRef.current({ body: "Couldn't update the pin.", type: "error" });
        }
      }
    },
    [requestDeleteChat, startChatRemoval],
  );

  const saveChatTitle = useCallback(
    async (chat: ChatSummary, title: string) => {
      setRenamingChatId(null);
      setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, title } : c)));
      if (activeSessionRef.current?.id === chat.id) {
        setActiveSession((s) => (s && s.id === chat.id ? { ...s, title } : s));
      }
      try {
        await api.patchChat(chat.id, { title });
      } catch {
        setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, title: chat.title } : c)));
        setActiveSession((s) => (s && s.id === chat.id ? { ...s, title: chat.title } : s));
        showToastRef.current({ body: "Couldn't rename the chat.", type: "error" });
      }
    },
    [],
  );

  const handleBotUpdated = useCallback((updated: BotProfile) => {
    setBots((prev) => prev.map((b) => (b.id === updated.id ? { ...b, ...updated } : b)));
    setActiveBot((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
  }, []);

  const handleSelectBot = useCallback(
    async (bot: BotProfile) => {
      const gen = ++selectionGenRef.current;
      nativeBridge.haptic("selection");
      setActiveGrokBotKey(null);
      setActiveBot(bot);
      setTab("chat");
      try {
        const botSession = await api.openBotSession(bot.id);
        if (gen !== selectionGenRef.current) return;
        streamingMsgIdRef.current = null;
        cancelledRunIdRef.current = null;
        if (botSession.id !== activeChatIdRef.current) {
          messagesSessionIdRef.current = null;
          setMessages([]);
        }
        setActiveChatId(botSession.id);
        setActiveSession(botSession);
        setActivity("idle");
        await Promise.all([
          loadChatMessages(botSession.id),
          refreshChats().catch(() => {}),
          refreshBots().catch(() => {}),
        ]);
      } catch (err: unknown) {
        if (gen !== selectionGenRef.current) return;
        setConnectionError(
          err instanceof Error ? err.message : `Could not open ${bot.name} bot chat`,
        );
      }
    },
    [loadChatMessages, refreshBots, refreshChats],
  );

  const handleCompactBot = useCallback(
    async (botId: string) => {
      const gen = selectionGenRef.current;
      try {
        const res = await api.compactBotSession(botId);
        if (res.session && gen === selectionGenRef.current && activeChatIdRef.current === res.session.id) {
          setActiveSession(res.session);
          await loadChatMessages(res.session.id, { silent: true });
        }
        await refreshChats().catch(() => {});
      } catch (err) {
        showToastRef.current({
          body: err instanceof Error ? err.message : "Could not compact bot session",
          type: "error",
        });
      }
    },
    [loadChatMessages, refreshChats],
  );

  useEffect(() => {
    const open = (ev: MessageEvent) => {
      if (ev.data?.type !== "jord_attention") return;
      const bot = bots.find(b => b.id === "jord");
      if (!bot) return;
      window.history.replaceState({}, "", "?attention=" + encodeURIComponent(ev.data.id));
      window.dispatchEvent(new Event("jord:follow-up"));
      void handleSelectBot(bot);
    };
    navigator.serviceWorker?.addEventListener?.("message", open);
    return () => navigator.serviceWorker?.removeEventListener?.("message", open);
  }, [bots, handleSelectBot]);

  const handleResetBot = useCallback(
    async (botId: string) => {
      const gen = ++selectionGenRef.current;
      try {
        const fresh = await api.resetBotSession(botId);
        if (gen !== selectionGenRef.current) return;
        ++loadVersion.current;
        loadAbortRef.current?.abort();
        setLoadingMessages(false);
        setActivity("idle");
        streamingMsgIdRef.current = null;
        cancelledRunIdRef.current = null;
        messagesSessionIdRef.current = fresh.id;
        setActiveChatId(fresh.id);
        setActiveSession(fresh);
        setMessages([]);
        setTab("chat");
        await Promise.all([refreshChats().catch(() => {}), refreshBots().catch(() => {})]);
      } catch (err) {
        showToastRef.current({
          body: err instanceof Error ? err.message : "Could not reset bot session",
          type: "error",
        });
      }
    },
    [refreshBots, refreshChats],
  );

  /** Slash commands that act inside the app instead of going to Hermes. */
  const handleAppCommand = useCallback(
    (name: string, args: string): boolean => {
      if (name === "new" || (name === "reset" && !args)) {
        const sess = activeSessionRef.current;
        if (sess?.isBotChat && sess.botId) {
          void handleResetBot(sess.botId);
        } else {
          void handleNewChat();
        }
        return true;
      }
      if (name === "stop") {
        handleStop();
        return true;
      }
      if (name === "model" && !args) {
        setControlsOpen(true);
        return true;
      }
      return false;
    },
    [handleNewChat, handleResetBot, handleStop],
  );

  const handleSelectModel = useCallback(async (modelId: string, setAsDefault: boolean) => {
    nativeBridge.haptic("selection");
    const sid = activeChatIdRef.current;
    try {
      const res = await api.selectModel(modelId, sid || undefined, setAsDefault);
      if (setAsDefault) setDefaultModel(modelId);
      if (res.reasoningOptions?.length) setDefaultReasoningOptions(res.reasoningOptions);
      setActiveSession((prev) =>
        prev && (!sid || prev.id === sid)
          ? {
              ...prev,
              model: modelId,
              reasoningEffort: res.reasoningEffort ?? prev.reasoningEffort,
              reasoningOptions: res.reasoningOptions ?? prev.reasoningOptions,
            }
          : prev,
      );
    } catch (err) {
      showToastRef.current({
        body: err instanceof Error ? err.message : "Could not switch model",
        type: "error",
      });
    }
  }, []);

  const handleSelectReasoning = useCallback(async (effort: string, setAsDefault = false) => {
    nativeBridge.haptic("selection");
    const sid = activeChatIdRef.current;
    try {
      const res = await api.selectReasoning(effort, sid || undefined, setAsDefault);
      const nextEffort = res.effort || effort;
      if (setAsDefault && nextEffort !== "default") setDefaultReasoning(nextEffort);
      setActiveSession((prev) =>
        prev && (!sid || prev.id === sid)
          ? {
              ...prev,
              reasoningEffort: nextEffort,
              reasoningOptions: res.reasoningOptions ?? prev.reasoningOptions,
            }
          : prev,
      );
    } catch (err) {
      showToastRef.current({
        body: err instanceof Error ? err.message : "Could not update reasoning effort",
        type: "error",
      });
    }
  }, []);

  const syncChatWakeups = useCallback((sid: string, nextList: SessionWakeup[]) => {
    setChats((cs) =>
      cs.map((c) =>
        c.id === sid ? { ...c, wakeupCount: nextList.length, nextWakeup: nextList[0] ?? null } : c,
      ),
    );
  }, []);

  const handleCreateWakeup = useCallback(
    async (payload: Parameters<typeof api.createWakeup>[0] extends infer P ? Omit<P, "session_id"> : never) => {
      const sid = activeChatIdRef.current;
      if (!sid) return;
      try {
        const res = await api.createWakeup({ session_id: sid, ...payload });
        const created = res.wakeup;
        let nextList: SessionWakeup[] = [];
        setSessionWakeups((prev) => {
          nextList = [...prev, created].sort((a, b) => a.fireAt - b.fireAt);
          return nextList;
        });
        syncChatWakeups(sid, nextList);
        showToastRef.current({ body: `Wakeup armed for ${created.fireAtLocal}`, type: "info" });
      } catch (err) {
        showToastRef.current({
          body: err instanceof Error ? err.message : "Could not arm wakeup",
          type: "error",
        });
      }
    },
    [syncChatWakeups],
  );

  const handleUpdateWakeup = useCallback(
    async (wakeupId: string, payload: Parameters<typeof api.updateWakeup>[1]) => {
      const sid = activeChatIdRef.current;
      if (!sid) return;
      try {
        const res = await api.updateWakeup(wakeupId, { session_id: sid, ...payload });
        const updated = res.wakeup;
        let nextList: SessionWakeup[] = [];
        setSessionWakeups((prev) => {
          nextList = prev.map((w) => (w.id === wakeupId ? updated : w)).sort((a, b) => a.fireAt - b.fireAt);
          return nextList;
        });
        syncChatWakeups(sid, nextList);
        showToastRef.current({ body: `Updated → ${updated.fireAtLocal}`, type: "info" });
      } catch (err) {
        showToastRef.current({
          body: err instanceof Error ? err.message : "Could not update wakeup",
          type: "error",
        });
      }
    },
    [syncChatWakeups],
  );

  const handleCancelWakeup = useCallback(
    async (wakeupId: string) => {
      const sid = activeChatIdRef.current;
      let nextList: SessionWakeup[] = [];
      setSessionWakeups((prev) => {
        nextList = prev.filter((w) => w.id !== wakeupId);
        return nextList;
      });
      if (sid) syncChatWakeups(sid, nextList);
      try {
        await api.cancelWakeup(wakeupId);
        showToastRef.current({ body: "Wakeup cancelled", type: "info" });
      } catch {
        showToastRef.current({ body: "Could not cancel wakeup", type: "error" });
        if (sid) {
          api
            .getWakeups(sid)
            .then((r) => {
              const restored = r.wakeups || [];
              setSessionWakeups(restored);
              syncChatWakeups(sid, restored);
            })
            .catch(() => {});
        }
      }
    },
    [syncChatWakeups],
  );

  const isBotModeChat = Boolean(activeSession?.isBotChat || activeSession?.isMain);
  const currentBot =
    (activeSession?.botId ? bots.find((b) => b.id === activeSession.botId) : undefined) ??
    (isBotModeChat ? activeBot : bots.find((b) => b.id === "jord") ?? activeBot);
  const headerName = currentBot?.name || "Jord";

  const activeMessage = streaming
    ? messages.find((m) => m.id === streamingMsgIdRef.current)
    : undefined;
  const activeTool = activeMessage?.toolCalls
    ?.filter((t) => t.status === "pending" || t.status === "in_progress")
    .at(-1);
  const mascotMode: MascotMode =
    streaming && activeLiveMood
      ? activeLiveMood
      : activeTool
        ? mascotModeForTool(activeTool)
        : activity === "thinking"
          ? "thinking"
          : activity === "writing"
            ? "edit"
            : activity === "casting"
              ? "execute"
              : "idle";

  const liveStatus =
    wsState === "reconnecting"
      ? "Reconnecting…"
      : streaming && activeLiveStatus
        ? activeLiveStatus
        : activeTool?.title
          ? activeTool.title
          : connectionError
            ? "Offline"
            : activity === "thinking"
              ? "Thinking…"
              : activity === "writing"
                ? "Writing…"
                : activity === "casting"
                  ? "Working…"
                  : null;

  const [expandedSubagents, setExpandedSubagents] = useState<Record<string, boolean>>({});

  const { filteredChats, subagentsByParent } = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    const byId = new Map<string, ChatSummary>();
    for (const c of chats) byId.set(c.id, c);

    // Group delegated subagents under their parent thread when the parent exists in the list.
    const childrenMap = new Map<string, ChatSummary[]>();
    const nestedIds = new Set<string>();
    for (const c of chats) {
      if (c.isSubagent && c.parentSessionId && byId.has(c.parentSessionId)) {
        const list = childrenMap.get(c.parentSessionId) || [];
        list.push(c);
        childrenMap.set(c.parentSessionId, list);
        nestedIds.add(c.id);
      }
    }
    for (const list of childrenMap.values()) {
      list.sort((a, b) => (b.lastActivityAt || 0) - (a.lastActivityAt || 0));
    }

    const topLevel = chats.filter((c) => {
      if (c.isMain || c.isBotChat || nestedIds.has(c.id) || removedChatIds.has(c.id)) return false;
      if (!q) return true;
      if (c.title.toLowerCase().includes(q)) return true;
      const kids = childrenMap.get(c.id);
      return Boolean(kids?.some((k) => k.title.toLowerCase().includes(q)));
    });

    return { filteredChats: topLevel, subagentsByParent: childrenMap };
  }, [chats, chatSearch, removedChatIds]);

  const activeParentChat = useMemo(() => {
    const pid = activeSession?.parentSessionId;
    if (!activeSession?.isSubagent || !pid) return null;
    return chats.find((c) => c.id === pid) || null;
  }, [activeSession, chats]);

  const groupedChats = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 86_400_000;
    const startOfWeek = startOfToday - 7 * 86_400_000;

    const buckets: { label: string; items: ChatSummary[] }[] = [
      { label: "Pinned", items: [] },
      { label: "Today", items: [] },
      { label: "Yesterday", items: [] },
      { label: "Previous 7 Days", items: [] },
      { label: "Older", items: [] },
    ];

    for (const chat of filteredChats) {
      const raw = chat.lastActivityAt || 0;
      const ms = raw > 0 && raw < 1e12 ? raw * 1000 : raw;
      if (chat.pinned) buckets[0].items.push(chat);
      else if (ms >= startOfToday) buckets[1].items.push(chat);
      else if (ms >= startOfYesterday) buckets[2].items.push(chat);
      else if (ms >= startOfWeek) buckets[3].items.push(chat);
      else buckets[4].items.push(chat);
    }

    return buckets.filter((b) => b.items.length > 0);
  }, [filteredChats]);

  const formatChatTime = (ts?: number) => {
    if (!ts) return "";
    const ms = ts < 1e12 ? ts * 1000 : ts;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "";
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (ms >= startOfToday) {
      return d
        .toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
        .replace(/\s?AM$/i, "a")
        .replace(/\s?PM$/i, "p");
    }
    if (ms >= startOfToday - 6 * 86_400_000) {
      return d.toLocaleDateString([], { weekday: "short" });
    }
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
  };

  const activeRoutineCount = routines.filter((r) => r.enabled).length;

  // 1:1 finger-tracked swipe-to-open and swipe-to-close for Astryx MobileNav
  const mobileNavRef = useRef<HTMLDialogElement | null>(null);
  const navOpenRef = useRef(navOpen);
  navOpenRef.current = navOpen;
  const swipeRef = useRef<{
    startX: number;
    startY: number;
    lastX: number;
    lastT: number;
    vx: number;
    mode: "open" | "close";
    dragging: boolean;
    progress: number;
  } | null>(null);

  useEffect(() => {
    if (isDesktop) return;
    const anyModalOpen =
      controlsOpen ||
      filesOpen ||
      terminalOpen ||
      addBotOpen ||
      serverOpen ||
      grokControlsOpen ||
      Boolean(confirmDeleteChat) ||
      Boolean(chatMenu) ||
      tab === "screen";

    const getDrawer = () => {
      const dialog = mobileNavRef.current;
      const drawer = dialog?.querySelector<HTMLElement>(".astryx-mobile-nav-drawer") ?? null;
      return { dialog, drawer };
    };

    const applyDragTransform = (mode: "open" | "close", dx: number) => {
      const { dialog, drawer } = getDrawer();
      if (!dialog || !drawer) return 0;
      const width = drawer.getBoundingClientRect().width || Math.min(320, window.innerWidth * 0.85);
      const offset =
        mode === "open"
          ? Math.min(0, Math.max(-width, -width + dx))
          : Math.min(0, Math.max(-width, dx));
      const progress = Math.max(0, Math.min(1, 1 + offset / width));
      dialog.setAttribute("data-dragging", "true");
      drawer.setAttribute("data-dragging", "true");
      drawer.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
      dialog.style.setProperty("--jord-nav-backdrop", progress.toFixed(3));
      return progress;
    };

    const clearDragTransform = () => {
      const { dialog, drawer } = getDrawer();
      if (dialog) {
        dialog.removeAttribute("data-dragging");
        dialog.style.removeProperty("--jord-nav-backdrop");
      }
      if (drawer) {
        drawer.removeAttribute("data-dragging");
        drawer.style.removeProperty("transform");
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || anyModalOpen) {
        swipeRef.current = null;
        return;
      }
      const touch = e.touches[0];
      const now = performance.now();
      if (navOpenRef.current) {
        swipeRef.current = {
          startX: touch.clientX,
          startY: touch.clientY,
          lastX: touch.clientX,
          lastT: now,
          vx: 0,
          mode: "close",
          dragging: false,
          progress: 1,
        };
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest("pre, table, input, textarea, [role='slider'], svg, .jord-vnc-stage, .jord-usage-chart-wrap")) {
        swipeRef.current = null;
        return;
      }
      if (touch.clientX <= Math.min(84, window.innerWidth * 0.25)) {
        swipeRef.current = {
          startX: touch.clientX,
          startY: touch.clientY,
          lastX: touch.clientX,
          lastT: now,
          vx: 0,
          mode: "open",
          dragging: false,
          progress: 0,
        };
      } else {
        swipeRef.current = null;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const s = swipeRef.current;
      if (!s || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const now = performance.now();
      const dx = touch.clientX - s.startX;
      const dy = touch.clientY - s.startY;
      const dt = Math.max(1, now - s.lastT);
      s.vx = (touch.clientX - s.lastX) / dt;
      s.lastX = touch.clientX;
      s.lastT = now;

      if (!s.dragging) {
        if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
          swipeRef.current = null;
          return;
        }
        if (s.mode === "open" && dx > 12 && dx > Math.abs(dy) * 1.25) {
          s.dragging = true;
          setNavOpen(true);
          s.progress = applyDragTransform("open", dx);
          window.requestAnimationFrame(() => {
            if (swipeRef.current === s && s.dragging) {
              s.progress = applyDragTransform("open", s.lastX - s.startX);
            }
          });
        } else if (s.mode === "close" && dx < -10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          s.dragging = true;
          s.progress = applyDragTransform("close", dx);
        }
        return;
      }

      e.preventDefault();
      s.progress = applyDragTransform(s.mode, dx);
    };

    const onTouchEnd = () => {
      const s = swipeRef.current;
      swipeRef.current = null;
      if (!s || !s.dragging) return;

      const shouldOpen =
        s.vx > 0.3 ? true : s.vx < -0.3 ? false : s.progress > 0.35;

      window.requestAnimationFrame(() => {
        clearDragTransform();
        setNavOpen(shouldOpen);
      });
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [isDesktop, controlsOpen, filesOpen, terminalOpen, addBotOpen, serverOpen, grokControlsOpen, confirmDeleteChat, chatMenu, tab]);

  const botChatByBotId = useMemo(() => {
    const map = new Map<string, ChatSummary>();
    for (const c of chats) {
      if ((c.isBotChat || c.isMain) && c.botId && !map.has(c.botId)) {
        map.set(c.botId, c);
      }
    }
    return map;
  }, [chats]);

  const activeGrokBot = useMemo<GrokBotSummary | null>(() => {
    if (!activeGrokBotKey) return null;
    return (
      grokBots.find((g) => g.key === activeGrokBotKey) || {
        name: activeGrokBotKey,
        key: activeGrokBotKey,
        aria: activeGrokBotKey,
      }
    );
  }, [activeGrokBotKey, grokBots]);

  const handleGrokRefreshList = useCallback(() => {
    void refreshGrokBots();
  }, [refreshGrokBots]);
  const handleGrokOpenControls = useCallback(() => setGrokControlsOpen(true), []);
  const handleGrokOpenScreen = useCallback(() => {
    setActiveGrokBotKey(null);
    setTab("screen");
  }, []);
  const handleGrokUpdated = useCallback((updated: GrokBotSummary) => {
    setGrokBots((prev) => prev.map((g) => (g.key === updated.key ? { ...g, ...updated } : g)));
  }, []);

  const renderSubagentDrawer = (parentId: string) => {
    const rawKids = subagentsByParent.get(parentId);
    if (!rawKids || rawKids.length === 0) return null;
    const q = chatSearch.trim().toLowerCase();
    const matchingKids = q ? rawKids.filter((k) => k.title.toLowerCase().includes(q)) : rawKids;
    const kids = matchingKids.length > 0 ? matchingKids : rawKids;
    const hasActiveKid = kids.some((k) => k.id === activeChatId && tab === "chat" && !activeGrokBotKey);
    const hasRunningKid = kids.some((k) => k.isRunning);
    const explicit = expandedSubagents[parentId];
    const isOpen =
      explicit !== undefined ? explicit : hasActiveKid || hasRunningKid || Boolean(q && matchingKids.length > 0);

    return (
      <div className="jord-sub-drawer">
        <button
          type="button"
          className={`jord-sub-toggle${isOpen ? " is-open" : ""}${hasActiveKid ? " has-active" : ""}`}
          aria-expanded={isOpen}
          onClick={() =>
            setExpandedSubagents((prev) => ({
              ...prev,
              [parentId]: !isOpen,
            }))
          }
        >
          {isOpen ? (
            <ChevronDown size={12} className="jord-sub-chev" />
          ) : (
            <ChevronRight size={12} className="jord-sub-chev" />
          )}
          <span className={`jord-sub-toggle-label${hasRunningKid ? " jord-title-shimmer" : ""}`}>
            {kids.length} {kids.length === 1 ? "subagent" : "subagents"}
          </span>
        </button>
        {isOpen ? (
          <div className="jord-sub-list">
            {kids.map((sub) => {
              const subSelected = sub.id === activeChatId && tab === "chat" && !activeGrokBotKey;
              return (
                <button
                  key={sub.id}
                  type="button"
                  className={`jord-sub-row${subSelected ? " is-active" : ""}`}
                  title={sub.title}
                  onClick={() => {
                    setNavOpen(false);
                    void handleSelectChat(sub.id);
                  }}
                >
                  <CornerDownRight size={12} className="jord-sub-branch" aria-hidden="true" />
                  <span className={`jord-drawer-row-title${sub.isRunning ? " jord-title-shimmer" : ""}`}>{sub.title}</span>
                  <ChatProviderStack models={sub.modelsUsed} />
                  {sub.isRunning ? (
                    <RunElapsed id={sub.id} startedAt={sub.runStartedAt} />
                  ) : (
                    <span className="jord-drawer-row-meta">
                      {formatChatTime(sub.lastActivityAt)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  const navPanel =
    isDesktop || navOpen ? (
      <div className="jord-drawer-split">
        {/* Left vertical icon rail */}
        <aside className="jord-drawer-rail" aria-label="App sections">
          <button
            type="button"
            className="jord-rail-brand"
            aria-label="Open Jord controls"
            onClick={() => {
              setNavOpen(false);
              openControls();
            }}
          >
            <img
              src="/apple-touch-icon.png?v=2"
              alt="Jord"
              width={30}
              height={30}
            />
          </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Chat"
            aria-current={tab === "chat" ? "page" : undefined}
            onClick={() => {
              setTab("chat");
              setNavOpen(false);
            }}
          >
            <MessageSquare size={18} strokeWidth={tab === "chat" ? 2.2 : 1.8} />
          </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Live Screen"
            aria-current={tab === "screen" ? "page" : undefined}
            onClick={() => {
              setTab("screen");
              setNavOpen(false);
            }}
          >
            <Monitor size={18} strokeWidth={tab === "screen" ? 2.2 : 1.8} />
          </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Routines"
            aria-current={tab === "routines" ? "page" : undefined}
            onClick={() => {
              void refreshRoutines();
              setTab("routines");
              setNavOpen(false);
            }}
          >
            <Clock size={18} strokeWidth={tab === "routines" ? 2.2 : 1.8} />
            {activeRoutineCount > 0 ? <span className="jord-rail-dot" aria-hidden="true" /> : null}
          </button>

            <button
              type="button"
              className="jord-rail-btn"
              aria-label="Usage"
              aria-current={tab === "usage" ? "page" : undefined}
              onClick={() => {
                setTab("usage");
                setNavOpen(false);
              }}
            >
              <Gauge size={18} strokeWidth={tab === "usage" ? 2.2 : 1.8} />
            </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Hub"
            aria-current={tab === "hub" ? "page" : undefined}
            onClick={() => {
              void refreshBots();
              setTab("hub");
              setNavOpen(false);
            }}
          >
            <Layers size={18} strokeWidth={tab === "hub" ? 2.2 : 1.8} />
          </button>

          <div className="jord-rail-spacer" />

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Jord controls"
            onClick={() => {
              setNavOpen(false);
              openControls();
            }}
          >
            <Settings size={17} strokeWidth={1.8} />
          </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Server connection"
            onClick={() => {
              setNavOpen(false);
              openServer();
            }}
          >
            <Server size={17} strokeWidth={1.8} />
            <span
              className={`jord-rail-status${connectionError ? " is-offline" : ""}`}
              aria-hidden="true"
            />
          </button>
        </aside>

        {/* Right pane: Option 3 pill search + compose row, plus grouped chats */}
        <div className="jord-drawer-main">
          <div className="jord-drawer-topbar">
            <div className="jord-drawer-search">
              <Search size={14} className="jord-drawer-search-icon" />
              <input
                type="search"
                aria-label="Search chats"
                placeholder="Search"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
              />
              {chatSearch ? (
                <button
                  type="button"
                  className="jord-drawer-search-clear"
                  aria-label="Clear search"
                  onClick={() => setChatSearch("")}
                >
                  <X size={13} />
                </button>
              ) : isDesktop ? (
                <button
                  type="button"
                  className="jord-drawer-cmdk-hint"
                  title="Open Command Palette (Ctrl+K)"
                  aria-label="Open Command Palette"
                  onClick={() => setCmdkOpen(true)}
                >
                  ⌘K
                </button>
              ) : null}
            </div>

            <button
              type="button"
              className="jord-drawer-compose"
              aria-label="New chat"
              onClick={() => {
                setNavOpen(false);
                void handleNewChat();
              }}
            >
              <PenSquare size={15} />
            </button>
          </div>

          <div className="jord-drawer-scroll">
            {bots.length > 0 && !chatSearch.trim() ? (
              <div className="jord-drawer-section">
                <div className="jord-drawer-sec-label">Bots</div>
                {bots.map((bot) => {
                  const isSelected =
                    isBotModeChat &&
                    bot.id === (activeSession?.botId || currentBot?.id || "jord") &&
                    tab === "chat" &&
                    !activeGrokBotKey;
                  const botChatSummary = botChatByBotId.get(bot.id);
                  const botRunning = Boolean(botChatSummary?.isRunning);
                  return (
                    <div key={bot.id} className="jord-drawer-thread-group">
                      <button
                        type="button"
                        className={`jord-drawer-row${isSelected ? " is-active" : ""}`}
                        onClick={() => {
                          setNavOpen(false);
                          void handleSelectBot(bot);
                        }}
                      >
                        <span className="jord-drawer-avatar">
                          <BotAvatar bot={bot} size={22} still={!botRunning} />
                        </span>
                        <span className={`jord-drawer-row-title${botRunning ? " jord-title-shimmer" : ""}`}>{bot.name}</span>
                        {botChatSummary && waitingChatIds.has(botChatSummary.id) ? (
                          <span className="jord-drawer-waiting" title="Waiting on you" aria-label="Waiting on you">?</span>
                        ) : botRunning ? (
                          <RunElapsed id={botChatSummary?.id || `bot-${bot.id}`} startedAt={botChatSummary?.runStartedAt} />
                        ) : (
                          <span className="jord-drawer-row-meta">
                            @{bot.handle || bot.id}
                          </span>
                        )}
                      </button>
                      {botChatSummary ? renderSubagentDrawer(botChatSummary.id) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {grokBots.length > 0 && !chatSearch.trim() ? (
              <div className="jord-drawer-section">
                <button
                  type="button"
                  className="jord-drawer-sec-toggle"
                  onClick={() => setGrokBotsOpen((v) => !v)}
                >
                  <span className="jord-drawer-sec-toggle-left">
                    {grokBotsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span className={grokBots.some((g) => g.working) ? "jord-title-shimmer" : undefined}>Grok Bots</span>
                    <span className="jord-drawer-sec-count">{grokBots.length}</span>
                  </span>
                  {grokBots.some((g) => g.working) ? null : grokBots.some((g) => g.unread) ? (
                    <span className="jord-drawer-unread-dot" aria-label="Unread Grok Bot activity" />
                  ) : null}
                </button>
                {grokBotsOpen ? (
                  <div className="jord-grok-sidebar-list">
                    {grokBots.map((gb) => {
                      const isSelected = tab === "chat" && activeGrokBotKey === gb.key;
                      const prof = grokBotToProfile(gb);
                      return (
                        <button
                          key={gb.key}
                          type="button"
                          className={`jord-drawer-row${isSelected ? " is-active" : ""}`}
                          onClick={() => {
                            nativeBridge.haptic("selection");
                            setNavOpen(false);
                            setActiveGrokBotKey(gb.key);
                            setTab("chat");
                          }}
                        >
                          <span className="jord-drawer-avatar">
                            <BotAvatar bot={prof} size={22} still />
                          </span>
                          <span className={`jord-drawer-row-title${gb.working ? " jord-title-shimmer" : ""}`}>{gb.displayName || gb.name}</span>
                          {gb.working ? (
                            <RunElapsed id={`grok-${gb.key}`} />
                          ) : gb.unread ? (
                            <span className="jord-drawer-unread-dot" aria-label="Unread" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}

            {groupedChats.length === 0 ? (
              <Text
                type="supporting"
                color="secondary"
                style={{ padding: "12px 10px", fontSize: "12.5px" }}
              >
                {chatSearch ? "No matching chats" : "No recent chats"}
              </Text>
            ) : (
              groupedChats.map((group) => (
                <div key={group.label} className="jord-drawer-section">
                  <div className="jord-drawer-sec-label">{group.label}</div>
                  {group.items.map((chat) => {
                    const isSelected = chat.id === activeChatId && tab === "chat" && !activeGrokBotKey;
                    if (renamingChatId === chat.id) {
                      return (
                        <div key={chat.id} className="jord-drawer-thread-group">
                          <RenameRow
                            initial={chat.title}
                            onSave={(t) => void saveChatTitle(chat, t)}
                            onCancel={() => setRenamingChatId(null)}
                          />
                        </div>
                      );
                    }
                    const menuOpen = chatMenu?.chatId === chat.id;
                    return (
                      <div key={chat.id} className="jord-drawer-thread-group">
                        <div className={`jord-drawer-row-wrap${menuOpen ? " is-menu-open" : ""}`}>
                          <button
                            type="button"
                            className={`jord-drawer-row${isSelected ? " is-active" : ""}`}
                            onClick={() => {
                              setNavOpen(false);
                              void handleSelectChat(chat.id);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setChatMenu({ chatId: chat.id, x: e.clientX, y: e.clientY });
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Delete") {
                                e.preventDefault();
                                requestDeleteChat(chat);
                              } else if (e.key === "F2") {
                                e.preventDefault();
                                setRenamingChatId(chat.id);
                              }
                            }}
                          >
                            {unreadChatIds.has(chat.id) && !chat.isRunning ? (
                              <span
                                className="jord-drawer-unread-dot is-chat"
                                title="Finished in background"
                                aria-label="New reply"
                              />
                            ) : null}
                            <span className="jord-drawer-row-main">
                              <span className={`jord-drawer-row-title${chat.isRunning ? " jord-title-shimmer" : ""}`}>
                                {chat.title}
                              </span>
                              {chat.isRunning && chat.liveStatus ? (
                                <span className="jord-drawer-row-sub is-live">{chat.liveStatus}</span>
                              ) : chat.title === "New chat" && chat.preview ? (
                                <span className="jord-drawer-row-sub">{chat.preview}</span>
                              ) : null}
                            </span>
                            <ChatSourceBadge source={chat.source} />
                            <ChatProviderStack models={chat.modelsUsed} max={1} />
                            {waitingChatIds.has(chat.id) ? (
                              <span className="jord-drawer-waiting" title="Waiting on you" aria-label="Waiting on you">?</span>
                            ) : chat.isRunning ? (
                              <RunElapsed id={chat.id} startedAt={chat.runStartedAt} />
                            ) : chat.nextWakeup ? (
                              <SidebarWakeupCountdown
                                wakeup={chat.nextWakeup}
                                count={chat.wakeupCount || 1}
                              />
                            ) : (
                              <span className="jord-drawer-row-meta">
                                {formatChatTime(chat.lastActivityAt)}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="jord-drawer-row-more"
                            aria-label={`More actions for ${chat.title}`}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            onClick={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setChatMenu(menuOpen ? null : { chatId: chat.id, x: r.left, y: r.bottom + 4 });
                            }}
                          >
                            <MoreHorizontal size={15} />
                          </button>
                        </div>
                        {renderSubagentDrawer(chat.id)}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    ) : null;

  const bgWorkers = useMemo(() => {
    type BgWorker = {
      id: string;
      label: string;
      bot: BotProfile;
      model: string;
      onClick: () => void;
    };
    const list: BgWorker[] = [];
    for (const gb of grokBots) {
      if (!gb.working) continue;
      if (tab === "chat" && activeGrokBotKey === gb.key) continue;
      const prof = grokBotToProfile(gb);
      const gbStatus =
        (gb.liveStatus && gb.liveStatus.trim()) ||
        (gb.preview && gb.preview.trim().length > 0 && gb.preview.trim().length <= 44
          ? gb.preview.trim()
          : "Working");
      list.push({
        id: `gb-${gb.key}`,
        label: `${prof.name} · ${gbStatus}`,
        bot: prof,
        model: "grok",
        onClick: () => {
          nativeBridge.haptic("selection");
          setActiveGrokBotKey(gb.key);
          setTab("chat");
        },
      });
    }
    for (const c of chats) {
      if (!c.isRunning) continue;
      if (tab === "chat" && !activeGrokBotKey && c.id === activeChatId) continue;
      const matchedBot =
        bots.find((b) => b.id === c.botId) ||
        bots.find((b) => b.id === "jord") ||
        bots[0] || {
          id: "jord",
          name: "Jord",
          role: "",
          status: "ready",
          engine: "hermes",
          color: "#3B82F6",
          description: "",
        };
      const statusText = c.liveStatus?.trim();
      const hasDistinctTitle = Boolean(c.title && c.title !== matchedBot.name);
      const workerLabel = statusText
        ? hasDistinctTitle
          ? `${matchedBot.name} · ${statusText} (${c.title})`
          : `${matchedBot.name} · ${statusText}`
        : `${matchedBot.name} working${hasDistinctTitle ? ` · ${c.title}` : ""}`;
      list.push({
        id: `chat-${c.id}`,
        label: workerLabel,
        bot: matchedBot,
        model: c.model || defaultModel,
        onClick: () => {
          void handleSelectChat(c.id);
        },
      });
    }
    return list;
  }, [grokBots, chats, bots, tab, activeGrokBotKey, activeChatId, defaultModel, handleSelectChat]);

  return (
    <MarkdownProvider desktop={isDesktop}>
    <div className={`jord-shell${isDesktop ? " is-desktop" : ""}`}>
      <ToastViewport position="topEnd" />
      {chatMenu ? (() => {
        const menuChat = chats.find((c) => c.id === chatMenu.chatId);
        return menuChat ? (
          <ChatRowMenu
            x={chatMenu.x}
            y={chatMenu.y}
            pinned={Boolean(menuChat.pinned)}
            running={Boolean(menuChat.isRunning)}
            onClose={handleCloseChatMenu}
            onPick={(a) => void handleChatAction(menuChat, a)}
          />
        ) : null;
      })() : null}
      {confirmDeleteChat ? (
        <DeleteChatDialog
          title={confirmDeleteChat.title}
          undoSeconds={UNDO_MS / 1000}
          onCancel={handleCancelDelete}
          onConfirm={() => {
            const c = confirmDeleteChat;
            setConfirmDeleteChat(null);
            startChatRemoval(c, "delete");
          }}
        />
      ) : null}
      {pendingRemoval ? (
        <UndoToast
          key={pendingRemoval.key}
          label={pendingRemoval.kind === "delete" ? "Chat deleted" : "Chat archived"}
          icon={pendingRemoval.kind}
          durationMs={UNDO_MS}
          onUndo={undoChatRemoval}
        />
      ) : null}

      {isDesktop ? (
        <aside className="jord-desk-sidebar" aria-label="Chats and navigation">
          {navPanel}
        </aside>
      ) : null}

      <div className="jord-stage">
      {/* Top App Bar */}
      <header className="jord-topbar">
        {isDesktop ? (
          <span className="jord-topbar-spacer" />
        ) : (
          <IconButton
            label="Open chats and navigation"
            variant="ghost"
            size="md"
            icon={<Menu size={20} />}
            onClick={() => setNavOpen(true)}
          />
        )}

        <div className="jord-topbar-center">
        {tab === "chat" && activeGrokBot ? (() => {
          const activeGb = activeGrokBot;
          const activeGbProfile = grokBotToProfile(activeGb);
          const isGrokWorking =
            (grokLiveStatus.botKey === activeGb.key && grokLiveStatus.working) ||
            Boolean(activeGb.working);
          const grokTopStatus =
            grokLiveStatus.botKey === activeGb.key && grokLiveStatus.working
              ? grokLiveStatus.status || "Working…"
              : activeGb.working
                ? "Working…"
                : "";
          return (
            <button
              type="button"
              className="jord-identity-trigger"
              aria-label={`Open ${activeGbProfile.name} settings and avatar`}
              onClick={handleGrokOpenControls}
            >
              <BotAvatar
                bot={activeGbProfile}
                mode={isGrokWorking ? "thinking" : "idle"}
                still={!isGrokWorking}
                size={36}
              />
              <VStack gap={0} align="start" style={{ minWidth: 0 }}>
                <HStack gap={1} align="center">
                  <Text
                    weight="semibold"
                    style={{
                      fontSize: "15.5px",
                      letterSpacing: "-0.01em",
                      lineHeight: 1.15,
                    }}
                  >
                    {activeGbProfile.name}
                  </Text>
                  <ChevronDown size={13} style={{ flexShrink: 0, opacity: 0.45 }} />
                </HStack>
                {grokTopStatus ? (
                  <span
                    className="jord-status-shimmer"
                    style={{
                      fontSize: "11px",
                      lineHeight: 1.2,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      maxWidth: "220px",
                      display: "block",
                    }}
                  >
                    {grokTopStatus}
                  </span>
                ) : (
                  <span
                    style={{
                      fontSize: "11px",
                      lineHeight: 1.2,
                      color: "var(--color-text-secondary)",
                    }}
                  >
                    {activeGbProfile.role || "Grok Bot"}
                  </span>
                )}
              </VStack>
            </button>
          );
        })() : (
        <div className="jord-identity-wrap">
        <button
          type="button"
          className="jord-identity-trigger"
          aria-label="Open Jord controls"
          onClick={openControls}
        >
          <span className={compression?.state === "running" ? "jord-mascot-press" : "jord-mascot-plain"}>
            <BotAvatar bot={currentBot} mode={mascotMode} still={mascotMode === "idle"} size={36} />
          </span>
          <VStack gap={0} align="start" style={{ minWidth: 0 }}>
            <HStack gap={1} align="center">
              <Text
                weight="semibold"
                style={{
                  fontSize: "15.5px",
                  letterSpacing: "-0.01em",
                  lineHeight: 1.15,
                }}
              >
                {headerName}
              </Text>
              <ChevronDown size={13} style={{ flexShrink: 0, opacity: 0.45 }} />
            </HStack>
            {compression && tab === "chat" && !activeGrokBotKey ? (
              <CompressionStatus state={compression} />
            ) : liveStatus ? (
              <span
                className={
                  connectionError ? "jord-status-offline" : "jord-status-shimmer"
                }
                style={{
                  fontSize: "11px",
                  lineHeight: 1.2,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  maxWidth: isDesktop ? "280px" : "210px",
                  display: "block",
                }}
              >
                {liveStatus}
              </span>
            ) : activeSession?.isSubagent && tab === "chat" && !activeParentChat ? (
              <span className="jord-topbar-sub-parent" title="Subagent session">
                <CornerDownRight size={10} style={{ flexShrink: 0, opacity: 0.7 }} />
                <span>Subagent</span>
              </span>
            ) : isBotModeChat && tab === "chat" ? (
              <span
                style={{
                  fontSize: "11px",
                  lineHeight: 1.2,
                  color: "var(--color-text-secondary)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  maxWidth: isDesktop ? "280px" : "210px",
                  display: "block",
                }}
              >
                Bot Chat · @{currentBot?.handle || currentBot?.id || "hermes"}
              </span>
            ) : !isDesktop && tab === "chat" && !(activeSession?.isSubagent && activeParentChat) ? (
              <MobileTopbarTelemetry
                usedTokens={activeSession?.usedTokens}
                contextWindow={activeSession?.contextWindow}
              />
            ) : null}
          </VStack>
        </button>
        {activeSession?.isSubagent && tab === "chat" && activeParentChat && !compression && !liveStatus ? (
          <button
            type="button"
            className="jord-topbar-sub-parent jord-topbar-sub-parent-btn"
            title={`Back to ${activeParentChat.title}`}
            onClick={() => void handleSelectChat(activeParentChat.id)}
          >
            <CornerDownRight size={10} style={{ flexShrink: 0, opacity: 0.7 }} />
            <span>{activeParentChat.title}</span>
          </button>
        ) : null}
        </div>
        )}

        {bgWorkers.length > 0 ? (() => {
          const visible = bgWorkers.slice(0, 4);
          const extra = bgWorkers.length - visible.length;
          return (
            <div className="jord-topbar-coworkers" aria-label="Other agents working">
              <span className="jord-topbar-coworkers-sep" aria-hidden="true" />
              {visible.map((w) => (
                <Tooltip key={w.id} content={w.label} placement="below">
                  <button
                    type="button"
                    className="jord-topbar-coworker-btn"
                    aria-label={w.label}
                    onClick={w.onClick}
                  >
                    <AgentAtWork bot={w.bot} model={w.model} size={24} working />
                  </button>
                </Tooltip>
              ))}
              {extra > 0 ? (
                <span className="jord-topbar-coworkers-more">+{extra}</span>
              ) : null}
            </div>
          );
        })() : null}
        <InboxTray
          items={trayItems}
          approvalsToInbox={approvalsToInbox}
          onRespond={handleInboxRespond}
          onOpen={handleInboxOpen}
          onTakeOver={handleInboxTakeOver}
          onToggleApprovals={handleToggleApprovals}
        />
        </div>

        <HStack gap={1} align="center" style={{ flexShrink: 0 }}>
          {isDesktop && tab === "chat" ? (
            <Tooltip content={splitScreen ? "Close split screen" : "Split screen (Chat + Live Screen)"} placement="below">
              <IconButton
                label={splitScreen ? "Close split screen" : "Open split screen"}
                variant={splitScreen ? "secondary" : "ghost"}
                size="md"
                icon={<Columns2 size={17} />}
                onClick={handleToggleSplitScreen}
              />
            </Tooltip>
          ) : null}
          <IconButton
            label="New chat"
            variant="ghost"
            size="md"
            icon={<PenSquare size={18} />}
            onClick={() => void handleNewChat()}
          />
        </HStack>
      </header>

      {/* Main Content Stage */}
      <main className="jord-main">
        {booting ? (
          <VStack
            gap={3}
            align="stretch"
            style={{ flex: 1, height: "100%", padding: "20px 16px" }}
          >
            <Skeleton width="55%" height={18} index={0} />
            <Skeleton width="90%" height={14} index={1} />
            <Skeleton width="78%" height={14} index={2} />
            <HStack justify="end" style={{ marginTop: "8px" }}>
              <Skeleton width="42%" height={34} radius={3} index={3} />
            </HStack>
            <Skeleton width="84%" height={14} index={4} />
            <Skeleton width="66%" height={14} index={5} />
          </VStack>
        ) : connectionError ? (
          <VStack
            gap={3}
            align="stretch"
            justify="center"
            style={{ flex: 1, height: "100%", paddingInline: "16px" }}
          >
            <Banner
              status="error"
              title="Can't reach Jord bridge"
              description={connectionError}
            />
            <EmptyState
              title="Bridge disconnected"
              description="Check the network on your phone or update the bridge URL."
              icon={<WifiOff size={26} />}
              actions={
                <HStack gap={2}>
                  <Button label="Retry" variant="primary" onClick={() => void bootstrap()} />
                  <Button
                    label="Server URL"
                    variant="secondary"
                    onClick={() => setServerOpen(true)}
                  />
                </HStack>
              }
            />
          </VStack>
        ) : tab === "chat" && activeGrokBot ? (
          <ViewErrorBoundary resetKey={`grok:${activeGrokBot.key}`}>
            <GrokBotView
              bot={activeGrokBot}
              isDesktop={isDesktop}
              onRefreshList={handleGrokRefreshList}
              onOpenControls={handleGrokOpenControls}
              onLiveStatusChange={setGrokLiveStatus}
              onOpenScreen={handleGrokOpenScreen}
            />
          </ViewErrorBoundary>
        ) : tab === "chat" ? (
          <div
            ref={splitStageRef}
            className={`jord-split-stage${isDesktop && splitScreen ? " is-split" : ""}${splitDragging ? " is-dragging" : ""}`}
          >
            <div className="jord-split-chat">
              {activeSession?.isBotChat && activeSession.botId === "jord" && activeSession.id === activeChatId ? (
                <FollowUps busy={streaming} discuss={(text) => {
                  if (activeChatIdRef.current === activeSession.id && !streaming) handleSend(text, []);
                }} />
              ) : null}
              <ViewErrorBoundary resetKey={`chat:${activeChatId || "none"}`}>
                <ChatView
                  botName={currentBot?.name || "Jord"}
                  session={activeSession}
                  defaultModel={defaultModel}
                  defaultReasoning={defaultReasoning}
                  defaultReasoningOptions={defaultReasoningOptions}
                  messages={messages}
                  loadingMessages={loadingMessages}
                  streaming={streaming}
                  onSend={handleSend}
                  onStop={handleStop}
                  onOpenControls={openControls}
                  models={models}
                  onSelectModel={handleSelectModel}
                  onSelectReasoning={handleSelectReasoning}
                  isDesktop={isDesktop}
                  onAppCommand={handleAppCommand}
                  bot={currentBot}
                  bots={noteBots}
                  liveStatus={streaming ? activeLiveStatus : null}
                  liveActivity={streaming ? activity : "idle"}
                  liveToolStream={streaming ? activeToolStream : null}
                  compression={compression}
                  onSteer={handleSteer}
                  onMidrunCommand={handleMidrunCommand}
                  pendingRequests={pendingRequests}
                  onRespondRequest={handleRespondServerRequest}
                  wakeups={sessionWakeups}
                  onCreateWakeup={handleCreateWakeup}
                  onUpdateWakeup={handleUpdateWakeup}
                  onCancelWakeup={handleCancelWakeup}
                  approvalsToInbox={approvalsToInbox}
                  onToggleApprovals={handleToggleApprovals}
                  onForkChat={handleForkChat}
                />
              </ViewErrorBoundary>
            </div>
            {isDesktop && splitScreen ? (
              <>
                <div
                  className="jord-split-handle"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize split screen"
                  onPointerDown={startSplitDrag}
                />
                <div
                  className="jord-split-screen"
                  style={{ width: `${Math.round(splitRatio * 1000) / 10}%` }}
                >
                  <Suspense
                    fallback={
                      <div className="jord-scroll-page" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                        <Skeleton height={180} width="80%" />
                      </div>
                    }
                  >
                    <ViewErrorBoundary resetKey="split-screen">
                      <ScreenView
                        active={true}
                        onOpenFiles={openFiles}
                        onOpenTerminal={openTerminal}
                      />
                    </ViewErrorBoundary>
                  </Suspense>
                </div>
              </>
            ) : null}
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="jord-scroll-page" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                <VStack gap={3} style={{ width: "100%", maxWidth: 640 }}>
                  <Skeleton height={28} width="38%" />
                  <Skeleton height={120} />
                  <Skeleton height={120} />
                </VStack>
              </div>
            }
          >
            {tab === "screen" ? (
              <ViewErrorBoundary resetKey="screen">
                <ScreenView
                  active={tab === "screen"}
                  onOpenFiles={openFiles}
                  onOpenTerminal={openTerminal}
                />
              </ViewErrorBoundary>
            ) : tab === "routines" ? (
              <ViewErrorBoundary resetKey="routines">
                <RoutinesView routines={routines} onRefresh={refreshRoutines} />
              </ViewErrorBoundary>
            ) : tab === "usage" ? (
              <ViewErrorBoundary resetKey="usage">
                <UsageView active={tab === "usage"} />
              </ViewErrorBoundary>
            ) : (
              <ViewErrorBoundary resetKey="hub">
                <HubView
                  active={tab === "hub"}
                  bots={bots}
                  activeBotId={currentBot?.id || "jord"}
                  onSelectBot={handleSelectBot}
                  onOpenAddBot={openAddBot}
                  onOpenFiles={openFiles}
                  onOpenTerminal={openTerminal}
                  onOpenServer={openServer}
                />
              </ViewErrorBoundary>
            )}
          </Suspense>
        )}
      </main>
      </div>

      {isDesktop && tab === "chat" && !splitScreen ? (
        <BrowserRail onOpenChat={handleSelectChat} onTakeOver={handleOpenScreen} />
      ) : null}

      <CommandPalette
        isOpen={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        chats={chats}
        activeChatId={activeChatId}
        unreadChatIds={unreadChatIds}
        models={models}
        activeModel={activeSession?.model || defaultModel}
        isDesktop={isDesktop}
        splitScreen={splitScreen}
        isDarkMode={mode !== "light"}
        onSelectChat={(id) => void handleSelectChat(id)}
        onSelectModel={(mid) => void handleSelectModel(mid, false)}
        onNewChat={() => void handleNewChat()}
        onNavigateTab={(t) => {
          setNavOpen(false);
          setActiveGrokBotKey(null);
          if (t === "screen") setSplitScreen(false);
          setTab(t);
          if (t === "routines") void refreshRoutines();
          if (t === "hub") void refreshBots();
        }}
        onToggleSplitScreen={handleToggleSplitScreen}
        onOpenFiles={openFiles}
        onOpenTerminal={openTerminal}
        onOpenControls={openControls}
        onToggleMode={() => onChangeMode(mode === "light" ? "dark" : "light")}
      />

      {/* Astryx MobileNav Slide-Out Drawer — Split Rail (Option 2) + Pill Search (Option 3) */}
      <MobileNav
        ref={mobileNavRef}
        isOpen={navOpen}
        onOpenChange={setNavOpen}
        label="Jord navigation"
        side="start"
      >
        {navOpen && !isDesktop ? navPanel : null}
      </MobileNav>

      {/* Native Astryx BottomSheets (stackable & swipe-to-dismiss) */}
      <GrokBotControlSheet
        isOpen={grokControlsOpen}
        onOpenChange={setGrokControlsOpen}
        bot={activeGrokBot}
        onUpdated={handleGrokUpdated}
        onOpenScreen={handleGrokOpenScreen}
      />

      <ControlBottomSheet
        isOpen={controlsOpen}
        onOpenChange={setControlsOpen}
        session={activeSession}
        models={models}
        defaultModel={defaultModel}
        defaultReasoning={defaultReasoning}
        defaultReasoningOptions={defaultReasoningOptions}
        bot={currentBot}
        onBotUpdated={handleBotUpdated}
        onCompactBot={handleCompactBot}
        onResetBot={handleResetBot}
        themeId={themeId}
        mode={mode}
        onChangeTheme={onChangeTheme}
        onChangeMode={onChangeMode}
        onSelectModel={handleSelectModel}
        onSelectReasoning={handleSelectReasoning}
        onOpenFiles={openFiles}
        onOpenTerminal={openTerminal}
        onOpenServer={openServer}
      />

      <FilesBottomSheet isOpen={filesOpen} onOpenChange={setFilesOpen} />
      <TerminalBottomSheet isOpen={terminalOpen} onOpenChange={setTerminalOpen} />
      <AddBotBottomSheet
        isOpen={addBotOpen}
        onOpenChange={setAddBotOpen}
        onAdded={refreshBots}
      />
      <ServerBottomSheet
        isOpen={serverOpen}
        onOpenChange={setServerOpen}
        onSaved={handleBootstrap}
      />
    </div>
    </MarkdownProvider>
  );
}

function useIsDesktop(): boolean {
  const query = "(min-width: 980px)";
  const [match, setMatch] = useState(
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const onChange = () => setMatch(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return match;
}

function formatCompactCountdown(fireAtSec: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.round(fireAtSec - nowMs / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.round(hrs / 24)}d`;
}

function SidebarWakeupCountdown({ wakeup, count }: { wakeup: SessionWakeup; count: number }) {
  const [nowMs, setNowMs] = useState(() => getServerNowMs());
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setNowMs(getServerNowMs());
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);
  const rel = formatCompactCountdown(wakeup.fireAt, nowMs);
  const title =
    count > 1
      ? `${wakeup.fireAtLocal} · ${wakeup.reason} (+${count - 1} more)`
      : `${wakeup.fireAtLocal} · ${wakeup.reason}`;
  return (
    <span className="jord-drawer-wakeup" title={title} aria-label={`Wakeup in ${rel}`}>
      <Clock size={10.5} aria-hidden="true" />
      <span>{rel}</span>
    </span>
  );
}

export default function App() {
  const [themeId, setThemeId] = useState<AstryxThemeId>(loadSavedTheme);
  const [mode, setMode] = useState<ThemeMode>(loadSavedMode);
  const [resolvedTheme, setResolvedTheme] = useState(() => getLoadedThemeDefinition(loadSavedTheme()));

  const activeEntry = ASTRYX_THEMES[themeId];
  const effectiveMode: ThemeMode = activeEntry.darkOnly ? "dark" : mode;

  useEffect(() => {
    let cancelled = false;
    const sync = getLoadedThemeDefinition(themeId);
    setResolvedTheme(sync);
    if (!activeEntry.theme) {
      void loadThemeDefinition(themeId).then((loaded) => {
        if (!cancelled) setResolvedTheme(loaded);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [activeEntry.theme, themeId]);

  useEffect(() => {
    const syncChrome = () => {
      const resolvedLight =
        effectiveMode === "light" ||
        (effectiveMode === "system" &&
          typeof window !== "undefined" &&
          window.matchMedia?.("(prefers-color-scheme: light)").matches);
      document.documentElement.setAttribute("data-jord-scheme", resolvedLight ? "light" : "dark");
      const bgColor = resolvedLight ? "#ffffff" : activeEntry.themeColor;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) {
        meta.setAttribute("content", bgColor);
      }
      nativeBridge.setTheme(resolvedLight ? "light" : "dark", bgColor);
    };
    syncChrome();
    if (effectiveMode !== "system" || typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    mq.addEventListener("change", syncChrome);
    return () => mq.removeEventListener("change", syncChrome);
  }, [activeEntry.themeColor, effectiveMode]);

  const handleChangeTheme = (id: AstryxThemeId) => {
    nativeBridge.haptic("selection");
    setThemeId(id);
    saveTheme(id);
  };

  const handleChangeMode = (m: ThemeMode) => {
    nativeBridge.haptic("selection");
    setMode(m);
    saveMode(m);
  };

  return (
    <Theme theme={resolvedTheme} mode={effectiveMode}>
      <SyntaxTheme theme={activeEntry.syntaxTheme}>
        <JordAppInner
          themeId={themeId}
          mode={effectiveMode}
          onChangeTheme={handleChangeTheme}
          onChangeMode={handleChangeMode}
        />
      </SyntaxTheme>
    </Theme>
  );
}
