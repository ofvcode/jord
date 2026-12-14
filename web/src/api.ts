import type {
  ActiveRunState,
  BotProfile,
  ChatFolder,
  ChatMessageItem,
  ChatSummary,
  FileEntry,
  GrokBotMessage,
  GrokBotSummary,
  MemoryItem,
  ModelOption,
  RoutineItem,
  SessionWakeup,
  UploadedAttachment,
  UsageResponse,
  GatewayServerRequest,
} from "./types";

const serverUrlListeners = new Set<(url: string) => void>();

export function onServerUrlChange(fn: (url: string) => void): () => void {
  serverUrlListeners.add(fn);
  return () => {
    serverUrlListeners.delete(fn);
  };
}

const cachedBaseUrl = window.location.origin;

export function getServerUrl(): string { return cachedBaseUrl; }

export function setServerUrl(url: string): string {
  if (url && new URL(url).origin !== cachedBaseUrl) {
    throw new Error("Open the other bridge in its own window to pair.");
  }
  return cachedBaseUrl;
}

export function getWsUrl(path: string): string {
  const base = cachedBaseUrl.replace(/^https?/i, (m) => (m.toLowerCase() === "https" ? "wss" : "ws"));
  return `${base}${path}`;
}

export function avatarUrl(file: string): string {
  return `${cachedBaseUrl}/api/avatars/${encodeURIComponent(file)}`;
}

export function getScreenUrl(cacheBust: number): string {
  return `${cachedBaseUrl}/api/screen.jpg?t=${cacheBust}&quality=72`;
}

export function getBrowserPeekUrl(host: string, cacheBust: number, width = 640): string {
  const h = host ? `&host=${encodeURIComponent(host)}` : "";
  return `${cachedBaseUrl}/api/browser/peek.jpg?t=${cacheBust}&width=${width}${h}`;
}

export function getBrowserWindowFrameUrl(targetId: string, cacheBust: number, width = 640): string {
  return `${cachedBaseUrl}/api/browser/window/${encodeURIComponent(targetId)}.jpg?t=${cacheBust}&width=${width}`;
}

export type SiteMeta = { ok: boolean; dark: string | null; light: string | null; invertDark: boolean };

export function getSiteIconUrl(host: string): string {
  return `${cachedBaseUrl}/api/site-icon/${encodeURIComponent(host)}.png`;
}

export function getEventsUrl(): string {
  return `${cachedBaseUrl}/api/events`;
}

export async function getSiteMetaBatch(hosts: string[]): Promise<Record<string, SiteMeta>> {
  if (!hosts.length) return {};
  const res = await fetch(`${cachedBaseUrl}/api/site-meta?hosts=${encodeURIComponent(hosts.join(","))}`);
  if (!res.ok) return {};
  const data = (await res.json()) as { sites?: Record<string, SiteMeta> };
  return data.sites || {};
}

export type RailAction = { t: number; v: string; d: string; xy?: [number, number]; err?: boolean; p?: number };
export type RailWindow = {
  sessionId: string;
  title: string;
  model: string;
  targetId: string | null;
  url: string;
  pageTitle: string;
  status: "working" | "thinking" | "idle";
  lastAt: number;
  paused: boolean;
  actions: RailAction[];
};
export type RailState = {
  windows: RailWindow[];
  memory: { usedMb: number | null; maxMb: number | null };
  humanControl: boolean;
};

/** Live browser windows for the rail; `null` when this device isn't the owner's (403). */
export async function getBrowserWindows(signal?: AbortSignal): Promise<RailState | null> {
  const res = await fetch(`${cachedBaseUrl}/api/browser/windows`, { cache: "no-store", signal });
  if (res.status === 403) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as RailState;
}

export function resolveMediaUrl(url: string): string {
  if (!url) return "";
  const trimmed = url.trim();
  if (trimmed.startsWith("file://")) {
    const raw = trimmed.slice("file://".length);
    let localPath = raw;
    try {
      localPath = decodeURIComponent(raw);
    } catch {
      // Malformed % sequences — use raw path as-is.
    }
    return `${cachedBaseUrl}/api/media?path=${encodeURIComponent(localPath)}`;
  }
  if (trimmed.startsWith("/home/") || trimmed.startsWith("/tmp/")) {
    return `${cachedBaseUrl}/api/media?path=${encodeURIComponent(trimmed)}`;
  }
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }
  return `${cachedBaseUrl}${trimmed.startsWith("/") ? "" : "/"}${trimmed}`;
}

export interface InboxItem {
  sessionId: string;
  createdAt: number;
  chatTitle: string;
  model: string;
  botId?: string | null;
  request: GatewayServerRequest;
}

type ApiFetchInit = RequestInit & { timeoutMs?: number };

async function apiFetch<T>(path: string, init?: ApiFetchInit): Promise<T> {
  const { timeoutMs, signal: externalSignal, headers: rawHeaders, ...rest } = init || {};
  const method = (rest.method || "GET").toUpperCase();
  const headers: Record<string, string> = {};
  if (rest.body !== undefined && !(rest.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  if (rawHeaders) {
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((v, k) => {
        headers[k] = v;
      });
    } else if (Array.isArray(rawHeaders)) {
      for (const [k, v] of rawHeaders) headers[k] = v;
    } else {
      Object.assign(headers, rawHeaders);
    }
  }

  let controller: AbortController | null = null;
  let timer: number | undefined;
  let signal: AbortSignal | undefined = externalSignal ?? undefined;
  if (timeoutMs && timeoutMs > 0) {
    controller = new AbortController();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener("abort", () => controller?.abort(externalSignal.reason), { once: true });
      }
    }
    timer = window.setTimeout(() => controller?.abort(new Error("Request timed out")), timeoutMs);
    signal = controller.signal;
  }

  try {
    const res = await fetch(`${cachedBaseUrl}${path}`, {
      cache: method === "GET" ? "no-store" : rest.cache,
      ...rest,
      headers,
      signal,
    });
    if (res.status === 401) window.dispatchEvent(new Event("unpaired"));
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(text || `HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

async function uploadAvatar<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append("file", file, file.name);
  const res = await fetch(`${cachedBaseUrl}${path}`, {
    method: "POST",
    body: form,
  });
  if (res.status === 401) window.dispatchEvent(new Event("unpaired"));
  if (!res.ok) {
    let detail = `Upload failed (${res.status})`;
    try {
      detail = (await res.json()).detail || detail;
    } catch {
      /* not json */
    }
    throw new Error(detail);
  }
  return res.json();
}

export const api = {
  inbox: (signal?: AbortSignal) =>
    apiFetch<{ items: InboxItem[]; approvalsToInbox: boolean; now: number }>("/api/inbox", { signal }),
  compactionSummary: (sessionId: string, messageId: string, signal?: AbortSignal) =>
    apiFetch<{ summary: string }>(
      `/api/chats/${encodeURIComponent(sessionId)}/compactions/${encodeURIComponent(messageId)}`,
      { signal },
    ),
  respondInbox: (sessionId: string, id: string, result: Record<string, unknown>) =>
    apiFetch<{ ok: boolean }>("/api/inbox/respond", {
      method: "POST",
      body: JSON.stringify({ sessionId, id, result }),
    }),
  setInboxSettings: (approvalsToInbox: boolean) =>
    apiFetch<{ approvalsToInbox: boolean }>("/api/inbox/settings", {
      method: "POST",
      body: JSON.stringify({ approvalsToInbox }),
    }),
  health: () =>
    apiFetch<{
      ok: boolean;
      name: string;
      defaultModel: string;
      defaultReasoningEffort?: string;
      screenAvailable: boolean;
      mainSessionId: string | null;
      timestamp?: number;
    }>("/api/health"),

  listChats: () =>
    apiFetch<{
      mainSessionId: string | null;
      folders: ChatFolder[];
      chats: ChatSummary[];
    }>("/api/chats"),

  createChat: (body: {
    title?: string;
    folderId?: string | null;
    botId?: string;
    isMain?: boolean;
    modelId?: string;
  }) =>
    apiFetch<ChatSummary>("/api/chats", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  patchChat: (
    sessionId: string,
    body: { title?: string; pinned?: boolean; hidden?: boolean },
    init?: { keepalive?: boolean },
  ) =>
    apiFetch<{ ok: boolean; id: string }>(`/api/chats/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      keepalive: init?.keepalive,
    }),

  setBrowserWindowPaused: (sessionId: string, paused: boolean) =>
    apiFetch<{ ok: boolean; paused: boolean }>(`/api/browser/windows/${encodeURIComponent(sessionId)}/pause`, {
      method: "POST",
      body: JSON.stringify({ paused }),
    }),

  focusBrowserWindow: (sessionId: string, targetId?: string) => {
    const q = targetId ? `?targetId=${encodeURIComponent(targetId)}` : "";
    return apiFetch<{ ok: boolean }>(`/api/browser/windows/${encodeURIComponent(sessionId)}/focus${q}`, { method: "POST" });
  },

  deleteChat: (sessionId: string) =>
    apiFetch<{ ok: boolean; id: string }>(`/api/chats/${encodeURIComponent(sessionId)}`, { method: "DELETE" }),

  forkChat: (sessionId: string, body?: { title?: string; modelId?: string }) =>
    apiFetch<ChatSummary>(`/api/chats/${encodeURIComponent(sessionId)}/fork`, {
      method: "POST",
      body: JSON.stringify(body || {}),
    }),

  getWakeups: (sessionId?: string) =>
    apiFetch<{ wakeups: SessionWakeup[] }>(
      sessionId ? `/api/wakeups?session_id=${encodeURIComponent(sessionId)}` : "/api/wakeups",
    ),

  createWakeup: (body: {
    session_id: string;
    reason: string;
    at?: string;
    in_minutes?: number;
    delay_seconds?: number;
    cancel_on_user_reply?: boolean;
    cancel_on_reply_after?: string;
    cancel_on_reply_within_minutes?: number;
    every_minutes?: number;
    until?: string;
    max_hops?: number;
  }) =>
    apiFetch<{ ok: boolean; wakeup: SessionWakeup }>("/api/wakeups", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  updateWakeup: (
    wakeupId: string,
    body: {
      session_id?: string;
      reason?: string;
      at?: string;
      fire_at?: number;
      in_minutes?: number;
      delay_seconds?: number;
      cancel_on_user_reply?: boolean;
      cancel_on_reply_after?: string;
      cancel_on_reply_within_minutes?: number;
      every_minutes?: number;
      until?: string;
      max_hops?: number;
    },
  ) =>
    apiFetch<{ ok: boolean; wakeup: SessionWakeup }>(
      `/api/wakeups/${encodeURIComponent(wakeupId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
    ),

  cancelWakeup: (wakeupId: string) =>
    apiFetch<{ ok: boolean; wakeup?: SessionWakeup }>(
      `/api/wakeups/${encodeURIComponent(wakeupId)}`,
      { method: "DELETE" },
    ),

  getPushConfig: () =>
    apiFetch<{ publicKey: string; subscriptionCount: number; enabled: boolean }>("/api/push/config"),

  getPushStatus: (endpoint: string) =>
    apiFetch<{ registered: boolean; subscriptionCount: number }>("/api/push/status", {
      method: "POST",
      body: JSON.stringify({ endpoint }),
    }),

  subscribePush: (body: { endpoint: string; keys: { p256dh: string; auth: string }; label?: string }) =>
    apiFetch<{ ok: boolean; subscriptionCount: number; endpoint: string }>("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  unsubscribePush: (endpoint: string) =>
    apiFetch<{ ok: boolean; removed: boolean; subscriptionCount: number }>("/api/push/unsubscribe", {
      method: "POST",
      body: JSON.stringify({ endpoint }),
    }),

  testPush: () =>
    apiFetch<{ ok: boolean; sent: number; failed: number; pruned: number; total: number }>("/api/push/test", {
      method: "POST",
    }),

  getMessages: (sessionId: string, includeRoutines = true, signal?: AbortSignal) =>
    apiFetch<{
      session: ChatSummary;
      messages: ChatMessageItem[];
      activeRun?: ActiveRunState | null;
    }>(`/api/chats/${encodeURIComponent(sessionId)}/messages?include_routines=${includeRoutines}`, {
      signal,
    }),

  getModels: () =>
    apiFetch<{
      defaultModel: string;
      defaultReasoningEffort?: string;
      reasoningOptions?: string[];
      models: ModelOption[];
    }>("/api/models"),

  selectModel: (modelId: string, sessionId?: string, setAsDefault = false) =>
    apiFetch<{
      ok: boolean;
      modelId: string;
      reasoningEffort?: string;
      reasoningOptions?: string[];
    }>("/api/models/select", {
      method: "POST",
      body: JSON.stringify({ modelId, sessionId, setAsDefault }),
    }),

  selectReasoning: (effort: string, sessionId?: string, setAsDefault = false) =>
    apiFetch<{
      ok: boolean;
      effort: string;
      reasoningOptions?: string[];
      sessionId?: string | null;
    }>("/api/reasoning/select", {
      method: "POST",
      body: JSON.stringify({ effort, sessionId, setAsDefault }),
    }),

  getRoutines: () => apiFetch<{ routines: RoutineItem[] }>("/api/routines"),
  getUsage: (days = 7, refresh = false, signal?: AbortSignal) =>
    apiFetch<UsageResponse>(`/api/usage?days=${days}&refresh=${refresh ? 1 : 0}`, {
      cache: "no-store",
      signal,
    }),
  pauseRoutine: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/routines/${encodeURIComponent(id)}/pause`, { method: "POST" }),
  resumeRoutine: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/routines/${encodeURIComponent(id)}/resume`, { method: "POST" }),
  runRoutine: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/routines/${encodeURIComponent(id)}/run`, { method: "POST" }),

  getMemories: (query = "", signal?: AbortSignal) =>
    apiFetch<{ stats: Record<string, unknown>; memories: MemoryItem[]; error?: string }>(
      `/api/memories?q=${encodeURIComponent(query)}`,
      { signal },
    ),

  getBots: () => apiFetch<{ bots: BotProfile[] }>("/api/bots"),
  getGrokBots: () =>
    apiFetch<{ ok: boolean; bots: GrokBotSummary[]; updatedAt?: number; error?: string }>(
      "/api/grok-bots",
    ),
  getGrokBotMessages: (name: string, limit = 35, signal?: AbortSignal) =>
    apiFetch<{
      ok: boolean;
      bot: string;
      working: boolean;
      liveStatus?: string;
      liveDetail?: string;
      approvalButtons: string[];
      messages: GrokBotMessage[];
      fetchedAt?: number;
    }>(`/api/grok-bots/${encodeURIComponent(name)}/messages?limit=${limit}`, { signal }),
  sendGrokBotMessage: (name: string, text: string, attachments?: string[]) =>
    apiFetch<{ ok: boolean; bot: string; confirmed: boolean }>(
      `/api/grok-bots/${encodeURIComponent(name)}/send`,
      {
        method: "POST",
        body: JSON.stringify({ text, attachments: attachments || [] }),
      },
    ),
  stopGrokBot: (name: string) =>
    apiFetch<{ ok: boolean; stopped: boolean }>(
      `/api/grok-bots/${encodeURIComponent(name)}/stop`,
      { method: "POST" },
    ),
  clearGrokBotRoutes: (key: string) =>
    apiFetch<{ ok: boolean; cleared: number }>(
      `/api/grok-bots/${encodeURIComponent(key)}/routes`,
      { method: "DELETE" },
    ),
  patchGrokBot: (
    key: string,
    body: {
      name?: string;
      role?: string;
      description?: string;
      color?: string;
      avatar?: Record<string, unknown>;
    },
  ) =>
    apiFetch<GrokBotSummary>(`/api/grok-bots/${encodeURIComponent(key)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  uploadGrokBotAvatar: (key: string, file: File): Promise<GrokBotSummary> =>
    uploadAvatar<GrokBotSummary>(`/api/grok-bots/${encodeURIComponent(key)}/avatar`, file),
  openBotSession: (id: string) =>
    apiFetch<ChatSummary>(`/api/bots/${encodeURIComponent(id)}/open`, {
      method: "POST",
    }),
  resetBotSession: (id: string) =>
    apiFetch<ChatSummary>(`/api/bots/${encodeURIComponent(id)}/reset`, {
      method: "POST",
    }),
  compactBotSession: (id: string) =>
    apiFetch<{ ok: boolean; session: ChatSummary }>(`/api/bots/${encodeURIComponent(id)}/compact`, {
      method: "POST",
    }),
  patchBot: (
    id: string,
    body: {
      name?: string;
      role?: string;
      description?: string;
      color?: string;
      systemPrompt?: string;
      contextMode?: "rolling" | "standard";
      autoCompactPct?: number;
      includeRoutines?: boolean;
      defaultModel?: string | null;
      avatar?: Record<string, unknown>;
    },
  ) =>
    apiFetch<BotProfile>(`/api/bots/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  uploadBotAvatar: (id: string, file: File): Promise<BotProfile> =>
    uploadAvatar<BotProfile>(`/api/bots/${encodeURIComponent(id)}/avatar`, file),
  addBot: (body: {
    name: string;
    role: string;
    color: string;
    description: string;
    systemPrompt?: string;
    contextMode?: "rolling" | "standard";
  }) =>
    apiFetch<BotProfile>("/api/bots", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listFiles: (path = "~", signal?: AbortSignal) =>
    apiFetch<{ path: string; parent: string; entries: FileEntry[] }>(
      `/api/files?path=${encodeURIComponent(path)}`,
      { signal },
    ),

  readFile: (path: string, signal?: AbortSignal) =>
    apiFetch<{ path: string; name: string; content: string }>(
      `/api/files/read?path=${encodeURIComponent(path)}`,
      { signal },
    ),

  runTerminal: (command: string, cwd = "~") =>
    apiFetch<{ ok: boolean; exitCode: number; stdout: string; stderr: string; cwd: string }>(
      "/api/terminal/run",
      {
        method: "POST",
        body: JSON.stringify({ command, cwd }),
      },
    ),

  uploadFile: async (file: File): Promise<UploadedAttachment> => {
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await fetch(`${cachedBaseUrl}/api/uploads`, {
      method: "POST",
      body: form,
    });
    if (res.status === 401) window.dispatchEvent(new Event("unpaired"));
    if (!res.ok) {
      throw new Error(`Upload failed (${res.status})`);
    }
    const data = (await res.json()) as UploadedAttachment;
    return { ...data, localUri: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined };
  },
};

export function formatTokens(n?: number): string {
  if (!n || n <= 0) return "0";
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function shortModelName(model?: string | null): string {
  if (!model) return "default";
  const parts = model.split(":");
  return parts[parts.length - 1] || model;
}

export function toMs(ts?: number | null): number {
  if (!ts || !Number.isFinite(ts)) return 0;
  return ts > 1e12 ? ts : ts * 1000;
}

export function toIsoTimestamp(ts?: number): string {
  if (!ts) return new Date().toISOString();
  const d = new Date(toMs(ts));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}
