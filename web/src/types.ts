export interface ToolCallItem {
  id: string;
  name: string;
  title?: string;
  kind?: string;
  args?: string | Record<string, unknown>;
  output?: string;
  status: "in_progress" | "completed" | "failed" | "pending" | string;
  /** Server-computed run time for persisted calls. */
  durationMs?: number;
  /** Client clock (ms) for live calls. */
  startedAt?: number;
  finishedAt?: number;
}

export interface MessageEventNote {
  kind: "bot_dm" | "bot_reply" | "system_note";
  label: string;
  actor?: string;
  handle?: string;
  status?: string;
  body?: string;
  meta?: string | null;
  preview?: string;
}

export interface TurnStatusNote {
  kind: "interrupted" | "error";
  label: string;
  detail?: string | null;
  code?: string | null;
  retryable?: boolean;
}

export interface TurnQuotaDelta {
  provider?: string;
  delta5h?: number;
  delta7d?: number;
  before5h?: number | null;
  after5h?: number | null;
  before7d?: number | null;
  after7d?: number | null;
}

export interface ChatMessageItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  images?: string[];
  attachments?: UploadedAttachment[];
  toolCalls?: ToolCallItem[];
  reasoning?: string | null;
  source?: string;
  routineTitle?: string;
  model?: string | null;
  streaming?: boolean;
  displayKind?: string | null;
  turnStatus?: TurnStatusNote | null;
  quotaDelta?: TurnQuotaDelta | null;
  interrupted?: boolean;
  eventNote?: MessageEventNote | null;
  steered?: boolean;
  /** Hermes context-compaction summary row: rendered as a one-line marker. */
  compaction?: { nth?: number; messages?: number; rows?: number; before?: number; after?: number };
  /** Folded into a later summary: Jord no longer sees this message. */
  compacted?: boolean;
}

export interface UploadedAttachment {
  id: string;
  name: string;
  path: string;
  uri: string;
  mimeType: string;
  size: number;
  isImage: boolean;
  previewUrl: string;
  localUri?: string;
}

export interface ActiveRunState {
  runId: string;
  sessionId: string;
  running: boolean;
  status: string;
  activity: "thinking" | "casting" | "writing" | "idle";
  liveStatus?: string | null;
  liveMood?: string | null;
  toolStream?: LiveToolStream | null;
  quotaDelta?: TurnQuotaDelta | null;
  startedAt: number;
  finishedAt?: number | null;
  model?: string | null;
  userMessage?: ChatMessageItem;
  content: string;
  reasoning: string;
  toolCalls: ToolCallItem[];
  usedTokens?: number | null;
  contextWindow?: number | null;
  error?: string | null;
  steers?: Array<{ id: string; text: string; timestamp: number }>;
  isSubagent?: boolean;
}

export interface ClarifyQuestionItem {
  qid: string;
  question: string;
  choices?: string[] | null;
  multi_select?: boolean;
}

export interface GatewayServerRequest {
  id: string;
  method:
    | "secret"
    | "sudo"
    | "vault.unlock_prompt"
    | "vault.save_login"
    | "vault.code"
    | "clarify"
    | "approval"
    | string;
  params: Record<string, unknown>;
  createdAt?: number;
}

export interface GrokBotActiveTask {
  taskId: string;
  goal: string;
  status: string;
  origin: string;
  ttlSeconds: number;
}

export interface GrokBotSummary {
  name: string;
  key: string;
  aria: string;
  displayName?: string;
  role?: string;
  description?: string;
  color?: string;
  avatar?: BotAvatarSetting;
  isMain?: boolean;
  unread?: boolean;
  selected?: boolean;
  working?: boolean;
  liveStatus?: string | null;
  preview?: string;
  activeTasks?: GrokBotActiveTask[];
}

export interface GrokBotMessage {
  index: string;
  rowKey: string;
  kind?: "message" | "divider" | "event" | string;
  role: "user" | "assistant" | "system" | string;
  sender: string;
  text: string;
  timestamp: string;
  images?: string[];
  reactions?: string[];
  attachments?: UploadedAttachment[];
}

export interface ChatSummary {
  id: string;
  title: string;
  source?: string;
  model?: string | null;
  reasoningEffort?: string | null;
  reasoningOptions?: string[];
  messageCount: number;
  /** Every model that answered in this chat, oldest first. */
  modelsUsed?: string[];
  usedTokens: number;
  contextWindow: number;
  lastActivityAt: number;
  pinned?: boolean;
  isMain?: boolean;
  isBotChat?: boolean;
  isSubagent?: boolean;
  parentSessionId?: string | null;
  isRunning?: boolean;
  runStartedAt?: number | null;
  liveStatus?: string | null;
  liveMood?: string | null;
  folderId?: string | null;
  botId?: string;
  botContextMode?: "rolling" | "standard" | null;
  wakeupCount?: number;
  nextWakeup?: SessionWakeup | null;
  /** Latest non-empty message snippet for cleaner sidebar context. */
  preview?: string | null;
}

export type StreamActivity = "idle" | "thinking" | "casting" | "writing";

export interface LiveToolStream {
  tool: string;
  path?: string;
  text: string;
  mode: "write" | "cmd";
}

export interface ChatFolder {
  id: string;
  name: string;
  icon: string;
}

export interface ModelOption {
  id: string;
  name: string;
  group?: string;
}

export interface RoutineItem {
  id: string;
  name: string;
  prompt: string;
  schedule: string;
  enabled: boolean;
  state: string;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastStatus?: string | null;
  lastError?: string | null;
  model?: string | null;
}

export interface MemoryItem {
  id?: string;
  text?: string;
  content?: string;
  fact?: string;
  type?: string;
  context?: string;
  created_at?: string;
  occurred_start?: string;
  score?: number;
}

export interface BotProfile {
  id: string;
  name: string;
  role: string;
  status: string;
  engine: string;
  color: string;
  description: string;
  profile?: string;
  handle?: string;
  sessionId?: string;
  systemPrompt?: string;
  contextMode?: "rolling" | "standard";
  autoCompactPct?: number;
  includeRoutines?: boolean;
  defaultModel?: string | null;
  avatar?: BotAvatarSetting;
}

export type BotAvatarSetting =
  | { kind: "mascot"; hue?: number; skin?: string }
  | { kind: "image"; file: string }
  | { kind: "emoji"; value: string }
  | { kind: "initial" };

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modifiedAt: number;
}

export interface ProviderQuotaWindow {
  group?: string | null;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  resetsAt?: string | null;
  detail?: string | null;
  disabled?: boolean;
  scope?: "account" | "model" | string;
}

export interface ProviderTopModel {
  model: string;
  calls: number;
  totalTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface ProviderLocalUsage {
  sessions: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  lastSeen?: number | null;
  topModels: ProviderTopModel[];
}

export interface ProviderUsageCard {
  slug: string;
  name: string;
  logoKey: string;
  authenticated: boolean;
  configured: boolean;
  isCurrent: boolean;
  modelCount: number;
  plan?: string | null;
  status: "ready" | "warning" | "limited" | "tracked" | "unavailable";
  quotaSource: "live" | "local" | "error";
  quotaFetchedAt?: number | null;
  quotaError?: string | null;
  windows: ProviderQuotaWindow[];
  details: string[];
  credits?: {
    balanceUsd?: number;
    totalUsd?: number;
    usedUsd?: number;
    unlimited?: boolean;
    bankedResets?: number;
  } | null;
  usage: ProviderLocalUsage;
}

export interface DailyUsageRow {
  date: string;
  totalTokens: number;
  calls: number;
  byProvider: Record<string, number>;
}

export interface ModelUsageRow {
  model: string;
  provider: string;
  providerName: string;
  sessions: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  lastSeen?: number | null;
}

export interface UsageResponse {
  fetchedAt: number;
  rangeDays: number;
  defaultProvider: string;
  defaultModel: string;
  summary: {
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens: number;
    cacheHitRate: number;
    apiCalls: number;
    sessions: number;
    estimatedCostUsd: number;
    configuredProviders: number;
    liveQuotaProviders: number;
    limitedProviders: number;
  };
  providers: ProviderUsageCard[];
  daily: DailyUsageRow[];
  models: ModelUsageRow[];
}

export interface SessionWakeup {
  id: string;
  sessionId: string;
  profile?: string;
  fireAt: number;
  fireAtLocal: string;
  reason: string;
  cancelOnUserReply: boolean;
  cancelOnReplyAfter?: number | null;
  cancelOnReplyAfterLocal?: string | null;
  everyMinutes?: number | null;
  untilAt?: number | null;
  untilAtLocal?: string | null;
  retryCount?: number;
  maxRetries?: number;
  hopCount: number;
  maxHops: number;
  status: string;
  createdAt: number;
}
