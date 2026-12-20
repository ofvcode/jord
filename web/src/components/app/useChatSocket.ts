import { useCallback, useEffect, useRef } from "react";
import { getWsUrl, onServerUrlChange } from "../../api";
import { getServerNowMs } from "../chatParts";
import { openChatConnection, type PendingSend } from "./chatConnection";
import { createChatStream, type StreamOptions } from "./chatStream";

type Options = Omit<StreamOptions, "activeChatId" | "getServerNowMs"> & {
  activeChatId: string | null;
  setWsState: (value: "connected" | "reconnecting") => void;
  setConnectionError: (value: string | null) => void;
};

export function useChatSocket(options: Options) {
  const queue = useRef<PendingSend[]>([]);
  const connection = useRef<ReturnType<typeof openChatConnection> | null>(null);
  const flushPendingRef = useRef<(() => void) | null>(null);
  const wakeSocketRef = useRef<(() => void) | null>(null);
  const { activeChatId, refreshChats, loadChatMessages } = options;

  useEffect(() => onServerUrlChange(() => {
    connection.current?.close();
    queue.current.length = 0;
  }), []);

  useEffect(() => {
    if (!activeChatId) return;
    options.setPendingRequests([]);
    options.setSessionWakeups([]);
    options.setCompression(null);
    options.setWsState("connected");
    const stream = createChatStream({ ...options, activeChatId, getServerNowMs });
    const socket = openChatConnection({
      sessionId: activeChatId,
      url: () => getWsUrl(`/api/ws/chat/${encodeURIComponent(activeChatId)}`),
      queue: queue.current,
      onConnection(connected) {
        options.setWsState(connected ? "connected" : "reconnecting");
        if (connected) options.setConnectionError(null);
      },
      onFrame: stream.onFrame,
      refreshChats,
      reload: () => void loadChatMessages(activeChatId, { silent: true }),
    });
    connection.current = socket;
    flushPendingRef.current = stream.flush;
    wakeSocketRef.current = socket.wake;
    return () => {
      socket.close();
      stream.close();
      connection.current = null;
      flushPendingRef.current = null;
      wakeSocketRef.current = null;
    };
    // The other options are stable React state setters and refs.
  }, [activeChatId, loadChatMessages, refreshChats]);

  const sendOrQueueWs = useCallback((sessionId: string, body: Record<string, unknown>) => {
    queue.current.push({ sessionId, payload: JSON.stringify(body) });
    if (connection.current?.sessionId === sessionId) connection.current.drain();
  }, []);
  return { sendOrQueueWs, flushPendingRef, wakeSocketRef };
}
