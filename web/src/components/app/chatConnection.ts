// Owned by one selected chat. The queue outlives the socket so switching away
// and back cannot flush a prompt to a different session.
export type PendingSend = { sessionId: string; payload: string };

interface ConnectionOptions {
  sessionId: string;
  url: () => string;
  queue: PendingSend[];
  onConnection: (connected: boolean) => void;
  onFrame: (frame: Record<string, any>, reconnect: boolean) => void;
  refreshChats: () => Promise<unknown>;
  reload: () => void;
}

const backoff = [250, 1000, 2200, 4000, 6000];

export function openChatConnection(options: ConnectionOptions) {
  const { sessionId, queue } = options;
  let socket: WebSocket | null = null;
  let closed = false;
  let opened = false;
  let attempt = 0;
  let retry: number | undefined;
  let badge: number | undefined;
  let handshake: number | undefined;
  let heartbeat: number | undefined;
  let pong: number | undefined;
  let hiddenAt = document.hidden ? Date.now() : 0;
  let lastWake = -Infinity;

  function disconnect() {
    window.clearTimeout(handshake);
    window.clearTimeout(pong);
    window.clearInterval(heartbeat);
    const stale = socket;
    socket = null;
    // A closing socket can still deliver frames. All callbacks check identity.
    stale?.close();
  }

  function reconnect(immediate = false) {
    if (closed) return;
    disconnect();
    window.clearTimeout(retry);
    if (immediate) attempt = 0;
    const delay = immediate ? 0 : backoff[Math.min(attempt++, backoff.length - 1)];
    retry = window.setTimeout(connect, delay);
    if (badge === undefined) {
      badge = window.setTimeout(() => {
        badge = undefined;
        if (!closed && socket?.readyState !== WebSocket.OPEN) options.onConnection(false);
      }, 1600);
    }
  }

  function probe(deadline: number) {
    if (socket?.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify({ type: "ping" }));
      window.clearTimeout(pong);
      pong = window.setTimeout(() => reconnect(), deadline);
    } catch {
      reconnect();
    }
  }

  function drain() {
    if (socket?.readyState !== WebSocket.OPEN) return;
    for (let i = 0; i < queue.length;) {
      if (queue[i].sessionId !== sessionId) {
        i++;
        continue;
      }
      try {
        socket.send(queue[i].payload);
        queue.splice(i, 1);
      } catch {
        // Keep the failing message and every later one in order for the retry.
        reconnect();
        return;
      }
    }
  }

  function reportVisibility() {
    if (socket?.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify({ type: "visibility", visible: !document.hidden }));
    } catch {
      reconnect();
    }
  }

  function connect() {
    if (closed || socket) return;
    const ws = new WebSocket(options.url());
    socket = ws;
    let awaitingResync = false;
    handshake = window.setTimeout(() => {
      if (socket === ws && ws.readyState === WebSocket.CONNECTING) reconnect();
    }, 7000);

    ws.onopen = () => {
      if (socket !== ws) return;
      window.clearTimeout(handshake);
      window.clearTimeout(badge);
      badge = undefined;
      attempt = 0;
      options.onConnection(true);
      awaitingResync = opened;
      opened = true;
      if (awaitingResync) void options.refreshChats().catch(() => {});
      heartbeat = window.setInterval(() => {
        if (!document.hidden) probe(5000);
      }, 18_000);
      if (document.hidden) reportVisibility();
      drain();
    };
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      window.clearTimeout(pong);
      let data;
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof data?.type !== "string" || data.type === "pong") return;
      const resync = awaitingResync && data.type === "run_state";
      if (resync) awaitingResync = false;
      options.onFrame(data, resync);
    };
    ws.onclose = () => {
      if (socket === ws) reconnect();
    };
  }

  function wake() {
    const now = Date.now();
    if (closed || document.hidden || now - lastWake < 650) return;
    lastWake = now;
    const slept = hiddenAt && now - hiddenAt >= 12_000;
    hiddenAt = 0;
    if (slept || socket?.readyState !== WebSocket.OPEN) {
      reconnect(true);
    } else {
      probe(1500);
      try {
        socket?.send(JSON.stringify({ type: "sync" }));
        options.reload();
      } catch {
        reconnect(true);
      }
    }
    void options.refreshChats().catch(() => {});
  }

  function visibilityChanged() {
    reportVisibility();
    if (document.hidden) hiddenAt = Date.now();
    else wake();
  }

  document.addEventListener("visibilitychange", visibilityChanged);
  connect();
  return {
    sessionId, drain, wake,
    close() {
      closed = true;
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.clearTimeout(retry);
      window.clearTimeout(badge);
      disconnect();
    },
  };
}
