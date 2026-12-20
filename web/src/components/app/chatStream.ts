import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { useToast } from "@astryxdesign/core/Toast";
import type { CompressionState } from "../CompressionStatus";
import type { MascotMode } from "../JordMascot";
import type {
  ActiveRunState,
  ChatMessageItem,
  ChatSummary,
  GatewayServerRequest,
  LiveToolStream,
  SessionWakeup,
  StreamActivity,
  ToolCallItem,
} from "../../types";
import { overlayActiveRun, parseMascotMode } from "./appHelpers.ts";

const runFrames = new Set([
  "delta", "thought", "tool_stream", "tool_start", "tool_update", "status_update", "done", "cancelled", "error",
]);

export interface StreamOptions {
  activeChatId: string;
  getServerNowMs: () => number;
  liveRevision: MutableRefObject<number>;
  streamModel: MutableRefObject<string>;
  loadChatMessages: (sessionId: string, opts?: { silent?: boolean }) => Promise<void>;
  refreshChats: () => Promise<unknown>;
  streamingMsgIdRef: MutableRefObject<string | null>;
  cancelledRunIdRef: MutableRefObject<string | null>;
  inboxPollRef: MutableRefObject<() => void>;
  showToastRef: MutableRefObject<ReturnType<typeof useToast>>;
  setPendingRequests: Dispatch<SetStateAction<GatewayServerRequest[]>>;
  setSessionWakeups: Dispatch<SetStateAction<SessionWakeup[]>>;
  setCompression: Dispatch<SetStateAction<CompressionState | null>>;
  setActivity: Dispatch<SetStateAction<StreamActivity>>;
  setActiveLiveStatus: Dispatch<SetStateAction<string | null>>;
  setActiveLiveMood: Dispatch<SetStateAction<MascotMode | null>>;
  setActiveToolStream: Dispatch<SetStateAction<LiveToolStream | null>>;
  setMessages: Dispatch<SetStateAction<ChatMessageItem[]>>;
  setChats: Dispatch<SetStateAction<ChatSummary[]>>;
  setActiveSession: Dispatch<SetStateAction<ChatSummary | null>>;
}

export function createChatStream({
  activeChatId, getServerNowMs, liveRevision,
  streamModel,
  loadChatMessages,
  refreshChats,
  streamingMsgIdRef,
  cancelledRunIdRef,
  inboxPollRef,
  showToastRef,
  setPendingRequests,
  setSessionWakeups,
  setCompression,
  setActivity,
  setActiveLiveStatus,
  setActiveLiveMood,
  setActiveToolStream,
  setMessages,
  setChats,
  setActiveSession,
}: StreamOptions) {
  let postDoneSyncTimer: number | null = null;
  let compressionClearTimer: number | undefined;
  let pendingDelta = "";
  let pendingThought = "";
  let flushRafId = 0;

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

  function onFrame(data: Record<string, any>, wasReconnecting: boolean) {
    const type = data.type;
    if (type === "run_state") {
      if (data.sessionId && data.sessionId !== activeChatId) return;
      if (data.running && data.runId && data.runId === cancelledRunIdRef.current) return;
      if (data.running && data.runId) {
        flushPendingChunks();
        liveRevision.current++;
        const run = data as ActiveRunState;
        streamingMsgIdRef.current = run.runId;
        setActivity(run.activity === "idle" ? "thinking" : run.activity);
        setActiveLiveStatus(run.liveStatus || null);
        setActiveLiveMood(parseMascotMode(run.liveMood));
        setActiveToolStream(run.toolStream || null);
        // The first socket snapshot can arrive before the history request.
        setMessages((prev) => overlayActiveRun(prev, run, streamModel.current));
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
        // On reconnect, reload anything persisted while the socket was offline.
        const hadStaleStream = Boolean(streamingMsgIdRef.current);
        if (hadStaleStream || wasReconnecting) {
          liveRevision.current++;
          streamingMsgIdRef.current = null;
          setActivity("idle");
          void loadChatMessages(activeChatId, { silent: true });
        }
      }
      return;
    }

    const currentId = streamingMsgIdRef.current;
    const messageId = data.runId || currentId;
    // A delayed completion must never stop a newer turn. Quota updates, in
    // contrast, are intentionally delivered after the turn has finished.
    if (runFrames.has(type)) {
      if (currentId && messageId !== currentId) return;
      if (messageId && messageId === cancelledRunIdRef.current && type !== "cancelled") return;
      if (!currentId && type !== "cancelled" && type !== "done" && type !== "error") return;
      liveRevision.current++;
    }

    if (type === "turn_start") {
      if (data.runId && data.runId === cancelledRunIdRef.current) return;
      liveRevision.current++;
      if (postDoneSyncTimer !== null) {
        window.clearTimeout(postDoneSyncTimer);
        postDoneSyncTimer = null;
      }
      flushPendingChunks();
      setActivity("thinking");
      setActiveLiveStatus(null);
      setActiveLiveMood(null);
      setActiveToolStream(null);
      const mid = data.runId || `stream-${Date.now()}`;
      streamingMsgIdRef.current = mid;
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
      if (chunk) {
        setActivity("writing");
        setActiveToolStream(null);
        pendingDelta += chunk;
        scheduleFlush();
      }
    } else if (type === "thought") {
      const chunk = String(data.text || "");
      if (chunk) {
        setActivity("thinking");
        setActiveToolStream(null);
        pendingThought += chunk;
        scheduleFlush();
      }
    } else if (type === "tool_stream") {
      if (data.clear) {
        setActiveToolStream(null);
      } else {
        setActivity("casting");
        setActiveToolStream({
          tool: String(data.tool || ""),
          path: typeof data.path === "string" && data.path ? data.path : undefined,
          text: String(data.text || ""),
          mode: data.mode === "write" ? "write" : "cmd",
        });
      }
    } else if (type === "tool_start") {
      flushPendingChunks();
      setActiveToolStream(null);
      setActivity("casting");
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
    } else if (type === "steer_ack" || type === "steer_unconfirmed") {
      const steer = data.steer;
      if (!steer?.text) return;
      const queued = type === "steer_ack" && currentId && currentId === data.runId;
      liveRevision.current++;
      setMessages((prev) => {
        const index = prev.findIndex((m) => data.clientId ? m.id === data.clientId :
          m.displayKind === "steer_pending" && m.content === steer.text);
        if (index < 0) return prev;
        return prev.map((m, i) => i === index ? {
          ...m, id: steer.id || m.id, timestamp: steer.timestamp || m.timestamp,
          displayKind: queued ? "steer_queued" : "steer_unconfirmed",
        } : m);
      });
      if (!queued && !currentId) void loadChatMessages(activeChatId, { silent: true });
    } else if (type === "subagent_progress") {
      // Live subagent persisted a new thought or tool step in SQLite — pull silently so the UI stays live.
      void loadChatMessages(activeChatId, { silent: true });
    } else if (type === "compression") {
      const next = data as CompressionState;
      if (compressionClearTimer) window.clearTimeout(compressionClearTimer);
      setCompression(next);
      if (next.state === "done") {
        if (!next.noop) void loadChatMessages(activeChatId, { silent: true });
        const nowSec = getServerNowMs() / 1000;
        const shownFor = Math.max(0, 5000 - Math.max(0, nowSec - (next.doneAt || nowSec)) * 1000);
        compressionClearTimer = window.setTimeout(() => setCompression(null), shownFor);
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
      if (!data.sessionId || data.sessionId === activeChatId) setSessionWakeups(nextList);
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
      const wasCancelled = type === "cancelled" || data.stopReason === "cancelled";
      if (wasCancelled) cancelledRunIdRef.current = messageId;
      setActiveLiveStatus(null);
      setActiveLiveMood(null);
      setActiveToolStream(null);
      flushPendingChunks();
      setActivity("idle");
      setMessages((prev) =>
        prev
          .map((m) =>
            m.displayKind === "steer_pending" || m.displayKind === "steer_queued"
              ? { ...m, displayKind: "steer_unconfirmed" }
              : m.id === messageId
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
        if (!streamingMsgIdRef.current) {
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
  }

  return {
    onFrame,
    flush: flushPendingChunks,
    close() {
      if (flushRafId) window.cancelAnimationFrame(flushRafId);
      if (postDoneSyncTimer !== null) window.clearTimeout(postDoneSyncTimer);
      window.clearTimeout(compressionClearTimer);
    },
  };
}
