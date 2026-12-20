import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { useToast } from "@astryxdesign/core/Toast";
import { api, getServerUrl, onServerUrlChange } from "../../api";
import { nativeBridge } from "../../native";
import type {
  ChatMessageItem, ChatSummary, GatewayServerRequest, LiveToolStream, SessionWakeup, StreamActivity, UploadedAttachment,
} from "../../types";
import type { CompressionState } from "../CompressionStatus";
import type { MascotMode } from "../JordMascot";
import { overlayActiveRun, parseMascotMode } from "./appHelpers";
import { mergeLiveHistory } from "./chatHistory";
import { useChatSocket } from "./useChatSocket";

interface SessionOptions {
  defaultModel: string;
  chatsRef: MutableRefObject<ChatSummary[]>;
  activeChatIdRef: MutableRefObject<string | null>;
  showToastRef: MutableRefObject<ReturnType<typeof useToast>>;
  inboxPollRef: MutableRefObject<() => void>;
  refreshChats: () => Promise<unknown>;
  setChats: Dispatch<SetStateAction<ChatSummary[]>>;
  setConnectionError: Dispatch<SetStateAction<string | null>>;
}

// One owner for the displayed transcript, live turn, and transitions between chats.
export function useChatSession(options: SessionOptions) {
  const { defaultModel, chatsRef, activeChatIdRef, showToastRef, inboxPollRef, refreshChats, setChats, setConnectionError } = options;
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<ChatSummary | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [activity, setActivity] = useState<StreamActivity>("idle");
  const [activeLiveStatus, setActiveLiveStatus] = useState<string | null>(null);
  const [activeLiveMood, setActiveLiveMood] = useState<MascotMode | null>(null);
  const [activeToolStream, setActiveToolStream] = useState<LiveToolStream | null>(null);
  const [pendingRequests, setPendingRequests] = useState<GatewayServerRequest[]>([]);
  const [sessionWakeups, setSessionWakeups] = useState<SessionWakeup[]>([]);
  // Context compression in the open chat (bridge "compression" events): drives the top-bar mascot.
  const [compression, setCompression] = useState<CompressionState | null>(null);
  const [wsState, setWsState] = useState<"connected" | "reconnecting">("connected");
  const streaming = activity !== "idle";

  useEffect(() => {
    if (!streaming) {
      setActiveLiveStatus(null);
      setActiveLiveMood(null);
      setActiveToolStream(null);
    }
  }, [streaming]);

  const chatCacheRef = useRef<Map<string, { messages: ChatMessageItem[]; session: ChatSummary | null }>>(
    new Map(),
  );
  const streamingMsgIdRef = useRef<string | null>(null);
  const cancelledRunIdRef = useRef<string | null>(null);
  const messagesSessionIdRef = useRef<string | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const activeSessionRef = useRef<ChatSummary | null>(null);
  activeSessionRef.current = activeSession;
  const streamModel = useRef(defaultModel);
  streamModel.current = activeSession?.model || defaultModel;

  const liveRevision = useRef(0);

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

  useEffect(() => () => loadAbortRef.current?.abort(), []);

  useEffect(() => onServerUrlChange(() => {
    // Session IDs and cached messages belong to a single bridge.
    loadAbortRef.current?.abort();
    chatCacheRef.current.clear();
    activeChatIdRef.current = null;
    messagesSessionIdRef.current = null;
    streamingMsgIdRef.current = null;
    setActiveChatId(null);
    setActiveSession(null);
    setActivity("idle");
    setMessages([]);
  }), []);

  const loadChatMessages = useCallback(async (chatId: string, options?: { silent?: boolean }) => {
    if (chatId !== activeChatIdRef.current) return;
    const silent = Boolean(options?.silent);
    const server = getServerUrl();
    const revision = liveRevision.current;
    const firstLoad = messagesSessionIdRef.current !== chatId;
    loadAbortRef.current?.abort();
    const ctrl = new AbortController();
    loadAbortRef.current = ctrl;
    const isCurrent = () => !ctrl.signal.aborted && chatId === activeChatIdRef.current && server === getServerUrl();
    if (!silent) {
      setConnectionError(null);
      setLoadingMessages(true);
    }
    try {
      const res = await api.getMessages(chatId, true, ctrl.signal);
      if (!isCurrent()) return;
      setConnectionError(null);
      const run = res.activeRun;
      const history = res.messages || [];
      const model = res.session?.model || streamModel.current;
      messagesSessionIdRef.current = chatId;

      // Never rewind live text or revive a cancelled turn with an older HTTP response.
      if (revision !== liveRevision.current) {
        if (firstLoad) setActiveSession(res.session);
        const mid = streamingMsgIdRef.current;
        if (firstLoad || run?.isSubagent || (mid && run?.runId === mid && !run.steers?.length)) {
          setMessages((prev) => mergeLiveHistory(history, prev, mid, run, model));
        }
        return;
      }
      setActiveSession(res.session);
      if (run?.running && run.runId !== cancelledRunIdRef.current) {
        streamingMsgIdRef.current = run.runId;
        setActivity(run.activity === "idle" ? "thinking" : run.activity);
        setActiveLiveStatus(run.liveStatus || null);
        setActiveLiveMood(parseMascotMode(run.liveMood));
        setActiveToolStream(run.toolStream || null);
        const merged = overlayActiveRun(history, run, model);
        setMessages(merged);
        putChatCache(chatId, merged, res.session);
      } else {
        streamingMsgIdRef.current = null;
        setActivity("idle");
        setMessages(history);
        putChatCache(chatId, history, res.session);
      }
    } catch (err) {
      if ((!silent || firstLoad) && isCurrent()) setConnectionError(err instanceof Error ? err.message : "Failed to load chat");
    } finally {
      // A silent refresh may have superseded the request that showed the spinner.
      if (loadAbortRef.current === ctrl) {
        loadAbortRef.current = null;
        setLoadingMessages(false);
      }
    }
  }, [putChatCache]);

  const selectSession = useCallback((chatId: string, session?: ChatSummary, fresh = false) => {
    if (!fresh && activeChatIdRef.current === chatId) return;
    loadAbortRef.current?.abort();
    activeChatIdRef.current = chatId;
    streamingMsgIdRef.current = null;
    cancelledRunIdRef.current = null;
    setActiveChatId(chatId);
    setActivity("idle");
    setLoadingMessages(false);
    setActiveLiveStatus(null);
    setActiveLiveMood(null);
    setActiveToolStream(null);
    const cached = fresh ? undefined : chatCacheRef.current.get(chatId);
    messagesSessionIdRef.current = cached || fresh ? chatId : null;
    setMessages(cached?.messages ?? []);
    setActiveSession(session ?? cached?.session ?? chatsRef.current.find((c) => c.id === chatId) ?? null);
  }, []);

  const openChat = useCallback(async (chatId: string, session?: ChatSummary) => {
    selectSession(chatId, session);
    await loadChatMessages(chatId, { silent: chatCacheRef.current.has(chatId) });
  }, [selectSession, loadChatMessages]);

  const openFreshChat = useCallback((session: ChatSummary) => {
    selectSession(session.id, session, true);
  }, [selectSession]);

  // Keep LRU chat cache synchronized with live turns on the active chat
  useEffect(() => {
    const sid = activeChatId;
    if (sid && messagesSessionIdRef.current === sid && messages.length > 0 && activity === "idle") {
      putChatCache(sid, messages, activeSessionRef.current);
    }
  }, [activeChatId, activity, messages, putChatCache]);

  const { sendOrQueueWs, wakeSocketRef, flushPendingRef } = useChatSocket({
    activeChatId, streamModel, liveRevision, loadChatMessages, refreshChats,
    streamingMsgIdRef, cancelledRunIdRef, inboxPollRef, showToastRef,
    setPendingRequests, setSessionWakeups, setCompression, setWsState, setConnectionError,
    setActivity, setActiveLiveStatus, setActiveLiveMood, setActiveToolStream,
    setMessages, setChats, setActiveSession,
  });

  const handleSend = useCallback(
    (text: string, attachments: UploadedAttachment[]) => {
      const sid = activeChatIdRef.current;
      if (!sid) return;
      nativeBridge.haptic("light");
      liveRevision.current++;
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

  const handleSteer = useCallback(
    (rawText: string) => {
      const cleaned = rawText.replace(/^\/steer\b\s*/i, "").trim();
      const sid = activeChatIdRef.current;
      if (!cleaned || !sid) return;
      nativeBridge.haptic("light");
      liveRevision.current++;
      // Flush any buffered pre-steer deltas before splitting the live message
      flushPendingRef.current?.();
      const now = Date.now() / 1000;
      const steerMsg: ChatMessageItem = {
        id: `steer-${Date.now()}`,
        role: "user",
        content: cleaned,
        timestamp: now,
        steered: true,
        displayKind: "steer_pending",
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

      sendOrQueueWs(sid, { type: "steer", text: cleaned, runId: activeMid, clientId: steerMsg.id });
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
      liveRevision.current++;
      setMessages((prev) => [
        ...prev,
        { id: `user-${Date.now()}`, role: "user", content: text, timestamp: Date.now() / 1000 },
      ]);
      sendOrQueueWs(sid, { type: "midrun_command", text });
    },
    [handleSteer, sendOrQueueWs],
  );

  const handleStop = useCallback(() => {
    nativeBridge.haptic("medium");
    const sid = activeChatIdRef.current;
    if (sid) {
      sendOrQueueWs(sid, { type: "cancel", runId: streamingMsgIdRef.current });
    }
    flushPendingRef.current?.();
    liveRevision.current++;
    setActivity("idle");
    setActiveLiveStatus(null);
    setActiveLiveMood(null);
    setActiveToolStream(null);
    const messageId = streamingMsgIdRef.current;
    cancelledRunIdRef.current = messageId;
    streamingMsgIdRef.current = null;
    if (messageId) {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? {
          ...m, streaming: false, interrupted: true,
          turnStatus: { kind: "interrupted" as const, label: "Interrupted" },
        } : m)),
      );
    }
  }, [sendOrQueueWs]);

  return {
    activeChatId, activeSession, activeSessionRef, setActiveSession, messages, loadingMessages,
    activity, streaming, streamingMsgIdRef, activeLiveStatus, activeLiveMood, activeToolStream,
    pendingRequests, setPendingRequests, sessionWakeups, setSessionWakeups, compression, wsState,
    openChat, openFreshChat, loadChatMessages, sendOrQueueWs, wakeSocketRef,
    handleSend, handleSteer, handleMidrunCommand, handleStop,
  };
}
