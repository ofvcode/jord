import { MarkdownProvider } from "./components/markdown/ChatMarkdown";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Theme, type ThemeMode } from "@astryxdesign/core/theme";
import { SyntaxTheme } from "@astryxdesign/core/theme/syntax";
import { ToastViewport } from "@astryxdesign/core/Toast";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Banner } from "@astryxdesign/core/Banner";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { WifiOff } from "lucide-react";
import { api, getServerUrl, type InboxItem } from "./api";
import { ensureServiceWorker } from "./push";
import { initialChatId, rememberChat } from "./chatSelection";
import { FollowUps } from "./components/FollowUps";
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
  BotProfile,
  ChatSummary,
  GrokBotSummary,
  ModelOption,
  RoutineItem,
} from "./types";
import { type MascotMode } from "./components/JordMascot";
import { ChatView } from "./components/ChatView";
import {
  GrokBotView,
  grokBotToProfile,
  type GrokLiveStatusInfo,
} from "./components/GrokBotView";
import { syncServerClock } from "./components/chatParts";
import {
  readSkipDeleteConfirm,
  type ChatAction,
} from "./components/ChatActions";
import { useToast } from "@astryxdesign/core/Toast";
import { BrowserRail, SCREEN_AUTOTAKEOVER_KEY } from "./components/BrowserRail";

const ScreenView = lazy(() => import("./components/ScreenView").then((m) => ({ default: m.ScreenView })));
const RoutinesView = lazy(() => import("./components/RoutinesView").then((m) => ({ default: m.RoutinesView })));
const HubView = lazy(() => import("./components/HubView").then((m) => ({ default: m.HubView })));
import { extensions, GROK_BOTS_ENABLED } from "./extensions";
const UsageView = lazy(() => import("./components/UsageView").then((m) => ({ default: m.UsageView })));

import {
  mascotModeForTool,
  useIsDesktop,
  type MobileTab,
} from "./components/app/appHelpers";
import {
  DesktopConnectionBanner,
  ViewErrorBoundary,
} from "./components/app/AppChrome";
import { useAppEvents } from "./components/app/useAppEvents";
import { useChatWakeups } from "./components/app/useChatWakeups";
import { useChatSession } from "./components/app/useChatSession";
import { useMobileDrawerSwipe } from "./components/app/useMobileDrawerSwipe";
import { AppSidebar } from "./components/app/AppSidebar";
import { AppTopbar } from "./components/app/AppTopbar";
import { AppBottomOverlays, AppTopOverlays } from "./components/app/AppOverlays";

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
  // Everyone who can show up in a chat event (pings, DMs): Hermes bots first, then Grok Bots
  // with their own looks (mascot cap/fur, image, emoji) so each notification
  // shows the bot’s avatar instead of a letter fallback.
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

  const [activeBot, setActiveBot] = useState<BotProfile | null>(null);
  // Approvals, codes and questions waiting on you across every chat (bridge /api/inbox).
  const [inboxItems, setInboxItems] = useState<InboxItem[]>([]);
  const [approvalsToInbox, setApprovalsToInbox] = useState(false);
  const inboxPollRef = useRef<() => void>(() => {});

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

  const prevRunningIdsRef = useRef<Set<string>>(new Set());
  const sseConnectedRef = useRef(false);
  const selectionGenRef = useRef(0);
  const bootstrappingRef = useRef(false);
  const lastChatsSigRef = useRef("");
  const lastGrokSigRef = useRef("");
  const chatsRef = useRef<ChatSummary[]>([]);
  chatsRef.current = chats;
  const activeChatIdRef = useRef<string | null>(null);
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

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
    if (!GROK_BOTS_ENABLED) return;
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

  const {
    activeChatId, activeSession, activeSessionRef, setActiveSession, messages, loadingMessages,
    activity, streaming, streamingMsgIdRef, activeLiveStatus, activeLiveMood, activeToolStream,
    pendingRequests, setPendingRequests, sessionWakeups, setSessionWakeups, compression, wsState,
    openChat, openFreshChat, loadChatMessages, sendOrQueueWs, wakeSocketRef,
    handleSend, handleSteer, handleMidrunCommand, handleStop,
  } = useChatSession({
    defaultModel, chatsRef, activeChatIdRef, showToastRef, inboxPollRef, refreshChats, setChats, setConnectionError,
  });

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
      await openChat(targetSid);
    } catch (err: unknown) {
      setConnectionError(
        err instanceof Error ? err.message : "Could not reach Jord bridge over Tailscale.",
      );
    } finally {
      bootstrappingRef.current = false;
      setBooting(false);
    }
  }, [openChat, refreshBots, refreshChats, refreshGrokBots, refreshRoutines]);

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

  useAppEvents({
    refreshChats,
    refreshGrokBots,
    activeChatIdRef,
    sseConnectedRef,
    inboxPollRef,
    setUnreadChatIds,
    setChats,
    unreadChatIds,
    inboxItems,
  });

  // Auto-recover immediately when returning to the app, unlocking iPhone, or Tailscale comes back online
  useEffect(() => {
    void ensureServiceWorker();
    const onSwMessage = (ev: MessageEvent) => {
      const msg = ev.data as { type?: string; sessionId?: string } | null;
      if (msg?.type === "jord_open_chat" && msg.sessionId) {
        ++selectionGenRef.current;
        setTab("chat");
        setNavOpen(false);
        setActiveGrokBotKey(null);
        void openChat(msg.sessionId);
      }
    };
    navigator.serviceWorker?.addEventListener?.("message", onSwMessage);
    return () => {
      navigator.serviceWorker?.removeEventListener?.("message", onSwMessage);
    };
  }, [openChat]);

  useEffect(() => {
    const handleWake = () => {
      if (document.hidden) return;
      if (!activeChatId) void bootstrap();
      else wakeSocketRef.current?.();
    };
    document.addEventListener("visibilitychange", handleWake);
    window.addEventListener("pageshow", handleWake);
    window.addEventListener("focus", handleWake);
    window.addEventListener("online", handleWake);
    return () => {
      document.removeEventListener("visibilitychange", handleWake);
      window.removeEventListener("pageshow", handleWake);
      window.removeEventListener("focus", handleWake);
      window.removeEventListener("online", handleWake);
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
      } else if (ev.type === "focusComposer") {
        setNavOpen(false);
        setTab("chat");
        window.requestAnimationFrame(() => {
          const el = document.querySelector<HTMLElement>(
            ".jord-composer-shell textarea, .jord-composer-shell [contenteditable='true']",
          );
          el?.focus();
        });
      }
    });
  }, [bootstrap, refreshBots, refreshRoutines]);

  const openControls = useCallback(() => setControlsOpen(true), []);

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

  const handleSelectChat = useCallback(
    async (chatId: string) => {
      ++selectionGenRef.current;
      nativeBridge.haptic("selection");
      setActiveGrokBotKey(null);
      setUnreadChatIds((prev) => {
        if (!prev.has(chatId)) return prev;
        const next = new Set(prev);
        next.delete(chatId);
        return next;
      });
      setTab("chat");
      await openChat(chatId);
    },
    [openChat],
  );

  const [creatingChat, setCreatingChat] = useState<number | null>(null);
  const creatingRef = useRef<number | null>(null);
  const handleNewChat = useCallback(async () => {
    if (creatingRef.current === selectionGenRef.current) return;
    const gen = ++selectionGenRef.current;
    creatingRef.current = gen;
    setCreatingChat(gen);
    setTab("chat");
    setNavOpen(false);
    nativeBridge.haptic("light");
    setActiveGrokBotKey(null);
    try {
      const created = await api.createChat({
        botId: "jord",
        isMain: false,
      });
      if (gen !== selectionGenRef.current) return;
      openFreshChat(created);
      setConnectionError(null);
      setChats(current => [created, ...current.filter(c => c.id !== created.id)]);
      // The new session is usable even if the sidebar refresh is slow or fails.
      void refreshChats().catch(() => {});
    } catch (err: unknown) {
      if (gen !== selectionGenRef.current) return;
      setConnectionError(err instanceof Error ? err.message : "Could not create chat");
    } finally {
      if (creatingRef.current === gen) {
        creatingRef.current = null;
        setCreatingChat(null);
      }
    }
  }, [refreshChats, openFreshChat]);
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
        const originalSelection = selectionGenRef.current;
        const forked = await api.forkChat(sid, opts?.modelId ? { modelId: opts.modelId } : undefined);
        await refreshChats();
        if (originalSelection !== selectionGenRef.current) return;
        const selected = originalSelection + 1;
        await handleSelectChat(forked.id);
        if (selected !== selectionGenRef.current || activeChatIdRef.current !== forked.id) return;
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
        await Promise.all([
          openChat(botSession.id, botSession),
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
    [openChat, refreshBots, refreshChats],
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
        openFreshChat(fresh);
        setTab("chat");
        await Promise.all([refreshChats().catch(() => {}), refreshBots().catch(() => {})]);
      } catch (err) {
        showToastRef.current({
          body: err instanceof Error ? err.message : "Could not reset bot session",
          type: "error",
        });
      }
    },
    [refreshBots, refreshChats, openFreshChat],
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

  const { handleCreateWakeup, handleUpdateWakeup, handleCancelWakeup } = useChatWakeups({
    activeChatId, activeChatIdRef, sessionWakeups, setSessionWakeups, setChats, showToastRef, refreshChats,
  });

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
  useMobileDrawerSwipe({
    isDesktop,
    navOpen,
    setNavOpen,
    mobileNavRef,
    controlsOpen,
    filesOpen,
    terminalOpen,
    addBotOpen,
    serverOpen,
    grokControlsOpen,
    confirmDeleteChat,
    chatMenu,
    tab,
  });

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
    if (!GROK_BOTS_ENABLED || !activeGrokBotKey) return null;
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

  const panel = extensions.panels.find(item => item.id === tab);
  const navPanel = (
    <AppSidebar
      isDesktop={isDesktop}
      navOpen={navOpen}
      setNavOpen={setNavOpen}
      tab={tab}
      setTab={setTab}
      chatSearch={chatSearch}
      setChatSearch={setChatSearch}
      activeChatId={activeChatId}
      activeSession={activeSession}
      activeRoutineCount={activeRoutineCount}
      isBotModeChat={isBotModeChat}
      activeGrokBotKey={activeGrokBotKey}
      setActiveGrokBotKey={setActiveGrokBotKey}
      subagentsByParent={subagentsByParent}
      expandedSubagents={expandedSubagents}
      setExpandedSubagents={setExpandedSubagents}
      bots={bots}
      botChatByBotId={botChatByBotId}
      currentBot={currentBot}
      grokBots={grokBots}
      grokBotsOpen={grokBotsOpen}
      setGrokBotsOpen={setGrokBotsOpen}
      groupedChats={groupedChats}
      waitingChatIds={waitingChatIds}
      unreadChatIds={unreadChatIds}
      renamingChatId={renamingChatId}
      setRenamingChatId={setRenamingChatId}
      chatMenu={chatMenu}
      setChatMenu={setChatMenu}
      connectionError={connectionError}
      setCmdkOpen={setCmdkOpen}
      openControls={openControls}
      openServer={openServer}
      refreshRoutines={refreshRoutines}
      refreshBots={refreshBots}
      handleNewChat={handleNewChat}
      handleSelectBot={handleSelectBot}
      handleSelectChat={handleSelectChat}
      requestDeleteChat={requestDeleteChat}
      saveChatTitle={saveChatTitle}
      formatChatTime={formatChatTime}
    />
  );


  return (
    <MarkdownProvider desktop={isDesktop}>
    <div className={`jord-shell${isDesktop ? " is-desktop" : ""}`}>
      <ToastViewport position="topEnd" />
      <AppTopOverlays
        chats={chats}
        chatMenu={chatMenu}
        confirmDeleteChat={confirmDeleteChat}
        setConfirmDeleteChat={setConfirmDeleteChat}
        pendingRemoval={pendingRemoval}
        undoMs={UNDO_MS}
        handleCloseChatMenu={handleCloseChatMenu}
        handleChatAction={handleChatAction}
        handleCancelDelete={handleCancelDelete}
        startChatRemoval={startChatRemoval}
        undoChatRemoval={undoChatRemoval}
      />

      {isDesktop ? (
        <aside className="jord-desk-sidebar" aria-label="Chats and navigation">
          {navPanel}
        </aside>
      ) : null}

      <div className="jord-stage">
      {/* Top App Bar */}
      <AppTopbar
        isDesktop={isDesktop}
        tab={tab}
        setTab={setTab}
        setNavOpen={setNavOpen}
        activeChatId={activeChatId}
        activeSession={activeSession}
        activeParentChat={activeParentChat}
        activeGrokBot={activeGrokBot}
        activeGrokBotKey={activeGrokBotKey}
        setActiveGrokBotKey={setActiveGrokBotKey}
        grokBots={grokBots}
        grokLiveStatus={grokLiveStatus}
        handleGrokOpenControls={handleGrokOpenControls}
        headerName={headerName}
        isBotModeChat={isBotModeChat}
        chats={chats}
        bots={bots}
        currentBot={currentBot}
        defaultModel={defaultModel}
        mascotMode={mascotMode}
        liveStatus={liveStatus}
        compression={compression}
        connectionError={connectionError}
        openControls={openControls}
        trayItems={trayItems}
        approvalsToInbox={approvalsToInbox}
        handleInboxRespond={handleInboxRespond}
        handleInboxOpen={handleInboxOpen}
        handleInboxTakeOver={handleInboxTakeOver}
        handleToggleApprovals={handleToggleApprovals}
        splitScreen={splitScreen}
        handleToggleSplitScreen={handleToggleSplitScreen}
        handleNewChat={handleNewChat}
        handleSelectChat={handleSelectChat}
      />

      <DesktopConnectionBanner
        connectionError={connectionError}
        wsState={wsState}
        serverUrl={getServerUrl()}
        onRetry={() => {
          setConnectionError(null);
          void bootstrap();
          wakeSocketRef.current?.();
        }}
        onOpenServerSettings={() => setServerOpen(true)}
      />

      {/* Main Content Stage */}
      <main className="jord-main">
        {booting || (tab === "chat" && creatingChat === selectionGenRef.current) ? (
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
              description="Check Tailscale on your phone or update the bridge URL."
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
            ) : panel ? (
              <ViewErrorBoundary resetKey={panel.id}>
                <panel.View active />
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

      <AppBottomOverlays
        isDesktop={isDesktop}
        setTab={setTab}
        navOpen={navOpen}
        setNavOpen={setNavOpen}
        mobileNavRef={mobileNavRef}
        navPanel={navPanel}
        chats={chats}
        activeChatId={activeChatId}
        activeSession={activeSession}
        unreadChatIds={unreadChatIds}
        models={models}
        defaultModel={defaultModel}
        defaultReasoning={defaultReasoning}
        defaultReasoningOptions={defaultReasoningOptions}
        currentBot={currentBot}
        activeGrokBot={activeGrokBot}
        setActiveGrokBotKey={setActiveGrokBotKey}
        splitScreen={splitScreen}
        setSplitScreen={setSplitScreen}
        themeId={themeId}
        mode={mode}
        onChangeTheme={onChangeTheme}
        onChangeMode={onChangeMode}
        cmdkOpen={cmdkOpen}
        setCmdkOpen={setCmdkOpen}
        controlsOpen={controlsOpen}
        setControlsOpen={setControlsOpen}
        grokControlsOpen={grokControlsOpen}
        setGrokControlsOpen={setGrokControlsOpen}
        filesOpen={filesOpen}
        setFilesOpen={setFilesOpen}
        terminalOpen={terminalOpen}
        setTerminalOpen={setTerminalOpen}
        addBotOpen={addBotOpen}
        setAddBotOpen={setAddBotOpen}
        serverOpen={serverOpen}
        setServerOpen={setServerOpen}
        handleSelectChat={handleSelectChat}
        handleSelectModel={handleSelectModel}
        handleSelectReasoning={handleSelectReasoning}
        handleNewChat={handleNewChat}
        handleToggleSplitScreen={handleToggleSplitScreen}
        refreshRoutines={refreshRoutines}
        refreshBots={refreshBots}
        openFiles={openFiles}
        openTerminal={openTerminal}
        openControls={openControls}
        openServer={openServer}
        handleBotUpdated={handleBotUpdated}
        handleCompactBot={handleCompactBot}
        handleResetBot={handleResetBot}
        handleGrokUpdated={handleGrokUpdated}
        handleGrokOpenScreen={handleGrokOpenScreen}
        handleBootstrap={handleBootstrap}
      />
    </div>
    </MarkdownProvider>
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
