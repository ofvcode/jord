import { extensions } from "../extensions";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
  ChatDictationButton,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
  ChatMessageMetadata,
  ChatSendButton,
  ChatSystemMessage,
  useChatDictation,
} from "@astryxdesign/core/Chat";
import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import type { MarkdownComponents } from "@astryxdesign/core/Markdown";
import { ChatMarkdown } from "./markdown/ChatMarkdown";
import {
  createMarkdownHeadingLinks,
  markdownSoftBreaksPlugin,
} from "@astryxdesign/core/Markdown/plugins";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Code } from "@astryxdesign/core/Code";
import { Blockquote } from "@astryxdesign/core/Blockquote";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Token } from "@astryxdesign/core/Token";
import { Popover } from "@astryxdesign/core/Popover";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Lightbox, type LightboxMedia } from "@astryxdesign/core/Lightbox";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Spinner } from "@astryxdesign/core/Spinner";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { SiteLink } from "./SiteLink";
import { Text } from "@astryxdesign/core/Text";
import { useToast } from "@astryxdesign/core/Toast";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Monitor,
  Paperclip,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, resolveMediaUrl } from "../api";
import type { BotProfile, GrokBotMessage, GrokBotSummary, UploadedAttachment } from "../types";
import { AgentAtWork } from "./BotAvatar";
import { AvatarEditor } from "./AvatarEditor";
import { MessageTicker, ProviderLogo, type TickerItem } from "./chatParts";

export interface GrokLiveStatusInfo {
  botKey: string;
  working: boolean;
  status: string;
  startedAt: number | null;
}

interface GrokWorkTrace {
  durationSec: number;
  steps: Array<{ text: string; ts: number }>;
}

interface GrokBotViewProps {
  bot: GrokBotSummary;
  isDesktop?: boolean;
  onRefreshList?: () => void;
  onOpenControls?: () => void;
  onOpenScreen?: () => void;
  onLiveStatusChange?: (info: GrokLiveStatusInfo) => void;
}

const MARKDOWN_PLUGINS = [markdownSoftBreaksPlugin, createMarkdownHeadingLinks()];

function fmtDur(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m}m ${r}s` : `${m}m`;
}

/** Adapt a GrokBotSummary into a BotProfile so BotAvatar, AgentAtWork, and AvatarEditor work seamlessly. */
export function grokBotToProfile(gb: GrokBotSummary): BotProfile {
  return {
    id: `grok-${gb.key}`,
    name: gb.displayName || gb.name,
    role: gb.role || (gb.isMain ? "Main Grok Bot" : "Grok Bot"),
    status: gb.working ? "working" : "ready",
    engine: "grok-bot",
    color: gb.color || extensions.botColors?.[gb.key] || "#6366F1",
    description: gb.description || "",
    avatar: gb.avatar,
  };
}

function GrokWorkedDrawer({
  trace,
  working = false,
  liveStatus = "",
  workStartedAt = null,
}: {
  trace?: GrokWorkTrace;
  working?: boolean;
  liveStatus?: string;
  workStartedAt?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const steps = trace?.steps || [];

  useEffect(() => {
    if (!working || !workStartedAt) {
      setElapsedSec(0);
      return;
    }
    const tick = () => {
      if (!document.hidden) {
        setElapsedSec(Math.max(1, Math.floor((Date.now() - workStartedAt) / 1000)));
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [working, workStartedAt]);

  if (working) {
    const label = liveStatus || "Working…";
    const expandable = steps.length > 1;
    return (
      <div className="jord-grok-work-block">
        <button
          type="button"
          className="jord-grok-work-trigger"
          disabled={!expandable}
          onClick={() => expandable && setOpen((v) => !v)}
          style={{ cursor: expandable ? "pointer" : "default" }}
        >
          <Spinner size="sm" />
          <span className="jord-status-shimmer" style={{ fontSize: "12.5px", fontWeight: 500 }}>
            {label}
          </span>
          {elapsedSec > 0 ? (
            <span className="jord-grok-work-dur">· {fmtDur(elapsedSec)}</span>
          ) : null}
          {expandable ? (
            <span className="jord-grok-work-chev">
              {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </span>
          ) : null}
        </button>
        {open && expandable ? (
          <div className="jord-grok-work-steps">
            {steps.map((s, i) => (
              <div key={`${s.ts}-${i}`} className="jord-grok-work-step">
                <span className="jord-grok-work-dot" />
                <span>{s.text}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  if (!trace) return null;
  return (
    <div className="jord-grok-work-block">
      <button
        type="button"
        className="jord-grok-work-trigger is-done"
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          Worked for {fmtDur(trace.durationSec)}
          {steps.length > 1 ? ` · ${steps.length} steps` : ""}
        </span>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && steps.length > 0 ? (
        <div className="jord-grok-work-steps">
          {steps.map((s, i) => (
            <div key={`${s.ts}-${i}`} className="jord-grok-work-step">
              <span className="jord-grok-work-dot" />
              <span>{s.text}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const GrokMessageRow = memo(function GrokMessageRow({
  message,
  botProfile,
  botName,
  showAvatar,
  mdComponents,
  workTrace,
  onOpenImage,
}: {
  message: GrokBotMessage;
  botProfile: BotProfile;
  botName: string;
  showAvatar: boolean;
  mdComponents: Partial<MarkdownComponents>;
  workTrace?: GrokWorkTrace;
  onOpenImage: (media: LightboxMedia) => void;
}) {
  const showToast = useToast();
  const [copied, setCopied] = useState(false);
  const turnId = message.rowKey || message.index;

  if (message.kind === "divider") {
    return (
      <ChatSystemMessage variant="divider" data-jord-turn={turnId}>
        {message.text}
      </ChatSystemMessage>
    );
  }

  if (message.kind === "event") {
    return (
      <div className="jord-whisper-row" data-jord-turn={turnId}>
        <div className="jord-whisper-strip" data-status="ok">
          <span className="jord-whisper-left">
            <ProviderLogo model="grok" size={14} />
            <span className="jord-whisper-text">{message.text}</span>
          </span>
          {message.timestamp ? <span className="jord-whisper-time">{message.timestamp}</span> : null}
        </div>
      </div>
    );
  }

  const isUser = message.role === "user";

  const copyMessage = () => {
    void navigator.clipboard?.writeText(message.text || "");
    setCopied(true);
    showToast({ body: "Copied response", type: "info" });
    window.setTimeout(() => setCopied(false), 1600);
  };

  if (isUser) {
    return (
      <ChatMessage sender="user" data-jord-turn={turnId}>
        <ChatMessageBubble
          variant="ghost"
          metadata={
            message.timestamp || (message.reactions && message.reactions.length > 0) ? (
              <ChatMessageMetadata
                timestamp={
                  <HStack gap={1} align="center">
                    {message.reactions && message.reactions.length > 0 ? (
                      <span className="jord-grok-reactions">{message.reactions.join(" ")}</span>
                    ) : null}
                    {message.timestamp ? <span>{message.timestamp}</span> : null}
                  </HStack>
                }
              />
            ) : undefined
          }
        >
          <VStack gap={1.5} align="end">
            {message.attachments && message.attachments.length > 0 ? (
              <div className="jord-attachment-grid">
                {message.attachments.map((att) =>
                  att.isImage ? (
                    <img
                      key={att.id}
                      src={att.localUri || resolveMediaUrl(att.previewUrl)}
                      alt={att.name}
                      className="jord-attachment-img"
                      onClick={() =>
                        onOpenImage({
                          src: att.localUri || resolveMediaUrl(att.previewUrl),
                          alt: att.name,
                          caption: att.name,
                        })
                      }
                    />
                  ) : (
                    <Token key={att.id} label={att.name} size="sm" />
                  ),
                )}
              </div>
            ) : null}
            {message.images && message.images.length > 0 ? (
              <div className="jord-attachment-grid">
                {message.images.map((src, i) => (
                  <img
                    key={i}
                    src={src}
                    alt="Attachment"
                    className="jord-attachment-img"
                    onClick={() => onOpenImage({ src, alt: "Attachment" })}
                  />
                ))}
              </div>
            ) : null}
            {message.text ? (
              <div className="jord-user-turn-text">
                <ChatMarkdown
                  kind="user"
                  autolink="gfm"
                  density="compact"
                  contentWidth="100%"
                  plugins={MARKDOWN_PLUGINS}
                  components={mdComponents}
                >
                  {message.text}
                </ChatMarkdown>
              </div>
            ) : null}
          </VStack>
        </ChatMessageBubble>
      </ChatMessage>
    );
  }

  return (
    <ChatMessage
      sender="assistant"
      data-jord-turn={turnId}
      avatar={
        showAvatar ? (
          <AgentAtWork bot={botProfile} model="grok" size={36} working={false} />
        ) : undefined
      }
    >
      <ChatMessageBubble
        variant="ghost"
        width="100%"
        metadata={
          <ChatMessageMetadata
            timestamp={message.timestamp || undefined}
            footer={
              <HStack gap={0.5} align="center">
                <span className="jord-msg-model">
                  {!showAvatar ? <ProviderLogo model="grok" size={14} /> : null}
                  {botProfile.name || message.sender || botName}
                </span>
                {message.reactions && message.reactions.length > 0 ? (
                  <span className="jord-grok-reactions">{message.reactions.join(" ")}</span>
                ) : null}
                {message.text ? (
                  <IconButton
                    label="Copy message"
                    variant="ghost"
                    size="sm"
                    icon={copied ? <Check size={14} /> : <Copy size={14} />}
                    onClick={copyMessage}
                  />
                ) : null}
                <Popover
                  placement="above"
                  alignment="start"
                  content={
                    <div style={{ minWidth: 200 }}>
                      <MetadataList columns="single">
                        <MetadataListItem label="Grok Bot">{botName}</MetadataListItem>
                        {message.timestamp ? (
                          <MetadataListItem label="Time">{message.timestamp}</MetadataListItem>
                        ) : null}
                        <MetadataListItem label="Transport">Live CDP</MetadataListItem>
                      </MetadataList>
                    </div>
                  }
                >
                  <IconButton
                    label="Message details"
                    variant="ghost"
                    size="sm"
                    icon={<Settings size={13.5} />}
                  />
                </Popover>
              </HStack>
            }
          />
        }
      >
        <VStack gap={2} className="jord-assistant-turn">
          {workTrace ? <GrokWorkedDrawer trace={workTrace} /> : null}
          {message.text ? (
            <ChatMarkdown
              autolink="gfm"
              density="default"
              headingLevelStart={3}
              contentWidth="100%"
              plugins={MARKDOWN_PLUGINS}
              components={mdComponents}
            >
              {message.text}
            </ChatMarkdown>
          ) : null}
          {message.images && message.images.length > 0 ? (
            <div className="jord-assistant-media-list">
              {message.images.map((src, i) => (
                <button
                  key={`${turnId}-img-${i}`}
                  type="button"
                  className="jord-md-img-btn"
                  aria-label="Open image"
                  onClick={() => onOpenImage({ src, alt: "Image" })}
                >
                  <img src={src} alt="Shared media" loading="lazy" />
                </button>
              ))}
            </div>
          ) : null}
        </VStack>
      </ChatMessageBubble>
    </ChatMessage>
  );
});

export function GrokBotView({
  bot,
  isDesktop = false,
  onRefreshList,
  onOpenControls,
  onOpenScreen,
  onLiveStatusChange,
}: GrokBotViewProps) {
  const showToast = useToast();
  const [messages, setMessages] = useState<GrokBotMessage[]>([]);
  const [working, setWorking] = useState(Boolean(bot.working));
  const [liveStatus, setLiveStatus] = useState<string>("");
  const [workStartedAt, setWorkStartedAt] = useState<number | null>(null);
  const [workSteps, setWorkSteps] = useState<Array<{ text: string; ts: number }>>([]);
  const [completedTraces, setCompletedTraces] = useState<Record<string, GrokWorkTrace>>({});
  const [approvalButtons, setApprovalButtons] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [lightboxMedia, setLightboxMedia] = useState<LightboxMedia | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fastPollUntilRef = useRef<number>(0);
  const prevWorkingRef = useRef<boolean>(false);
  const workStartedAtRef = useRef<number | null>(null);
  const workStepsRef = useRef<Array<{ text: string; ts: number }>>([]);
  const lastSigRef = useRef<string>("");
  const optimisticMsgRef = useRef<{ text: string; msg: GrokBotMessage; until: number } | null>(null);
  const justSentRef = useRef<{ asstCount: number; until: number } | null>(null);
  const liveStatusRef = useRef<string>("");
  liveStatusRef.current = liveStatus;
  const messagesRef = useRef<GrokBotMessage[]>([]);
  messagesRef.current = messages;
  const loadCtrlRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);
  const activeTimersRef = useRef<Set<number>>(new Set());
  const onRefreshListRef = useRef(onRefreshList);
  onRefreshListRef.current = onRefreshList;
  const onLiveStatusChangeRef = useRef(onLiveStatusChange);
  onLiveStatusChangeRef.current = onLiveStatusChange;

  const scheduleBotTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      activeTimersRef.current.delete(id);
      fn();
    }, ms);
    activeTimersRef.current.add(id);
    return id;
  }, []);

  const clearBotTimers = useCallback(() => {
    for (const id of activeTimersRef.current) window.clearTimeout(id);
    activeTimersRef.current.clear();
  }, []);

  const botProfile = useMemo(() => grokBotToProfile(bot), [bot]);

  const dictation = useChatDictation({
    onResult: (transcript) =>
      setDraft((prev) => (prev ? `${prev} ${transcript}` : transcript)),
  });

  const mdComponents = useMemo<Partial<MarkdownComponents>>(
    () => ({
      code: ({ code, language }) => {
        const lang = (language || "plaintext").toLowerCase();
        const isDiff = lang === "diff" || lang === "patch";
        return (
          <CodeBlock
            code={code}
            language={isDiff ? "plaintext" : lang}
            isDiff={isDiff}
            width="100%"
            size="sm"
            hasLanguageLabel
            hasCopyButton
            hasLineNumbers={code.split("\n").length > 3}
            isCollapsible
            collapsibleThreshold={20}
            onCopy={() => showToast({ body: "Copied code", type: "info" })}
          />
        );
      },
      inlineCode: ({ children }) => <Code size="inherit">{children}</Code>,
      link: ({ href, children }) => <SiteLink href={href}>{children}</SiteLink>,
      blockquote: ({ children }) => <Blockquote>{children}</Blockquote>,
    }),
    [showToast],
  );

  const load = useCallback(
    async (silent = false) => {
      const seq = ++loadSeqRef.current;
      loadCtrlRef.current?.abort();
      const ctrl = new AbortController();
      loadCtrlRef.current = ctrl;
      if (!silent) setLoading(true);
      setError(null);
      try {
        const res = await api.getGrokBotMessages(bot.name, 35, ctrl.signal);
        if (seq !== loadSeqRef.current || ctrl.signal.aborted) return;
        let list = res.messages || [];
        let isWork = Boolean(res.working);
        let statusTxt = (res.liveStatus || "").trim() || (isWork ? "Working…" : "");

        // Avoid brief false-idle flicker right after hitting Send while Grok Bot mounts .sand-activity-mark
        const js = justSentRef.current;
        if (js) {
          const curAsstCount = list.filter((m) => (m.kind || "message") === "message" && m.role !== "user").length;
          if (isWork || curAsstCount > js.asstCount || Date.now() > js.until) {
            justSentRef.current = null;
          } else {
            isWork = true;
            statusTxt = liveStatusRef.current || "Thinking…";
          }
        }

        // Keep optimistic just-sent user message visible until CDP confirms it in transcript
        const opt = optimisticMsgRef.current;
        if (opt) {
          const needle = opt.text.slice(0, 36).toLowerCase();
          const alreadyPresent =
            needle &&
            list.some(
              (m) =>
                m.role === "user" &&
                (m.text || "").toLowerCase().includes(needle),
            );
          if (alreadyPresent || Date.now() > opt.until) {
            optimisticMsgRef.current = null;
          } else {
            list = [...list, opt.msg];
          }
        }

        // Only update messages state when content actually changed (including equal-length edits!)
        const sig = list
          .map((m) => {
            const txt = m.text || "";
            const tail = txt.length > 32 ? txt.slice(-32) : txt;
            return `${m.rowKey || m.index}:${m.kind || "m"}:${txt.length}:${tail}:${m.timestamp || ""}:${(m.reactions || []).join("")}:${(m.images || []).length}`;
          })
          .join("|");
        if (sig !== lastSigRef.current) {
          lastSigRef.current = sig;
          setMessages(list);
        }

        setWorking(isWork);
        setLiveStatus(statusTxt);
        setApprovalButtons((prev) => {
          const next = res.approvalButtons || [];
          return prev.join("|") === next.join("|") ? prev : next;
        });

        const now = Date.now();
        if (isWork) {
          if (!prevWorkingRef.current) {
            workStartedAtRef.current = now;
            setWorkStartedAt(now);
            workStepsRef.current = statusTxt ? [{ text: statusTxt, ts: now }] : [];
            setWorkSteps(workStepsRef.current);
          } else if (statusTxt) {
            const last = workStepsRef.current[workStepsRef.current.length - 1];
            if (!last || last.text !== statusTxt) {
              const next = [...workStepsRef.current, { text: statusTxt, ts: now }].slice(-20);
              workStepsRef.current = next;
              setWorkSteps(next);
            }
          }
        } else if (prevWorkingRef.current) {
          // Transitioned working -> done: stop fast-polling immediately and attach trace
          fastPollUntilRef.current = 0;
          const started = workStartedAtRef.current || now - 2000;
          const dur = Math.max(1, (now - started) / 1000);
          const lastAsst = [...list].reverse().find((m) => (m.kind || "message") === "message" && m.role !== "user");
          if (lastAsst) {
            const k = lastAsst.rowKey || lastAsst.index;
            setCompletedTraces((prev) => ({
              ...prev,
              [k]: { durationSec: dur, steps: [...workStepsRef.current] },
            }));
          }
          workStartedAtRef.current = null;
          workStepsRef.current = [];
          setWorkStartedAt(null);
          setWorkSteps([]);
          onRefreshListRef.current?.();
        }
        prevWorkingRef.current = isWork;
      } catch (err: unknown) {
        if ((err as Error)?.name === "AbortError") return;
        if (!silent && seq === loadSeqRef.current) {
          setError(err instanceof Error ? err.message : "Failed to load Grok Bot messages");
        }
      } finally {
        if (!silent && seq === loadSeqRef.current) setLoading(false);
      }
    },
    [bot.name],
  );

  // Lift live working status to Jord's topbar
  useEffect(() => {
    onLiveStatusChangeRef.current?.({
      botKey: bot.key,
      working,
      status: liveStatus,
      startedAt: workStartedAt,
    });
  }, [bot.key, liveStatus, workStartedAt, working]);

  useEffect(() => {
    return () => {
      loadCtrlRef.current?.abort();
      clearBotTimers();
      onLiveStatusChangeRef.current?.({ botKey: "", working: false, status: "", startedAt: null });
    };
  }, [clearBotTimers]);

  // Only reset & initial-load when switching to a DIFFERENT Grok Bot
  useEffect(() => {
    loadCtrlRef.current?.abort();
    clearBotTimers();
    lastSigRef.current = "";
    optimisticMsgRef.current = null;
    justSentRef.current = null;
    fastPollUntilRef.current = 0;
    setMessages([]);
    setAttachments([]);
    setApprovalButtons([]);
    setCompletedTraces({});
    setWorking(false);
    setLiveStatus("");
    setWorkStartedAt(null);
    setWorkSteps([]);
    prevWorkingRef.current = false;
    workStartedAtRef.current = null;
    workStepsRef.current = [];
    void load(false);
  }, [bot.key, load, clearBotTimers]);

  // Chained non-overlapping polling: fast while working, slow idle check, paused when tab hidden!
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;

    const schedule = () => {
      if (!alive || document.hidden) return;
      const fast = working || Date.now() < fastPollUntilRef.current;
      const delay = fast ? 800 : 10_000;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        timer = undefined;
        if (!alive || document.hidden) return;
        await load(true);
        schedule();
      }, delay);
    };

    const onVis = () => {
      if (document.hidden) {
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
      } else {
        void load(true).finally(schedule);
      }
    };

    document.addEventListener("visibilitychange", onVis);
    schedule();
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [load, working]);

  const uploadIncomingFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setUploading(true);
      try {
        const uploaded: UploadedAttachment[] = [];
        for (const f of files) {
          const item = await api.uploadFile(f);
          uploaded.push(item);
        }
        setAttachments((prev) => [...prev, ...uploaded]);
      } catch (err) {
        showToast({
          body: err instanceof Error ? err.message : "Upload failed",
          type: "error",
        });
      } finally {
        setUploading(false);
      }
    },
    [showToast],
  );

  const handleFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    void uploadIncomingFiles(files);
  };

  const handleComposerPaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items || []);
    const files: File[] = [];
    for (const item of items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void uploadIncomingFiles(files);
    }
  };

  const handleStop = useCallback(async () => {
    try {
      await api.stopGrokBot(bot.name);
      fastPollUntilRef.current = 0;
      setWorking(false);
      setLiveStatus("");
      prevWorkingRef.current = false;
      showToast({ body: `Stopped ${botProfile.name}`, type: "info" });
      scheduleBotTimer(() => void load(true), 800);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : "Could not stop Bot",
        type: "error",
      });
    }
  }, [bot.name, botProfile.name, load, scheduleBotTimer, showToast]);

  const handleSubmit = useCallback(
    async (val: string) => {
      const text = val.trim();
      const outgoingAtts = attachments;
      if ((!text && outgoingAtts.length === 0) || sending || uploading) return;
      setSending(true);
      setError(null);
      setDraft("");
      setAttachments([]);
      const now = Date.now();
      const tempKey = `local-${now}`;
      const optMsg: GrokBotMessage = {
        index: tempKey,
        rowKey: tempKey,
        kind: "message",
        role: "user",
        sender: "You",
        text,
        timestamp: "Just now",
        attachments: outgoingAtts,
      };
      optimisticMsgRef.current = { text, msg: optMsg, until: now + 15_000 };
      const curAsstCount = messagesRef.current.filter((m) => (m.kind || "message") === "message" && m.role !== "user").length;
      justSentRef.current = { asstCount: curAsstCount, until: now + 3500 };
      lastSigRef.current = "";
      setMessages((prev) => [...prev, optMsg]);
      // Immediately engage live working shimmer at top + chat
      prevWorkingRef.current = true;
      workStartedAtRef.current = now;
      workStepsRef.current = [{ text: "Sending…", ts: now }];
      setWorking(true);
      setLiveStatus("Sending…");
      setWorkStartedAt(now);
      setWorkSteps(workStepsRef.current);
      try {
        await api.sendGrokBotMessage(
          bot.name,
          text,
          outgoingAtts.map((a) => a.path),
        );
        fastPollUntilRef.current = Date.now() + 20_000;
        // Poll right away (250ms) so we immediately grab Grok Bot's real phrase ("Mulling it over", etc.)
        scheduleBotTimer(() => {
          void load(true);
          onRefreshListRef.current?.();
        }, 250);
      } catch (err: unknown) {
        optimisticMsgRef.current = null;
        setError(err instanceof Error ? err.message : "Failed to send message");
        setDraft(text);
        setAttachments(outgoingAtts);
        setWorking(false);
        setLiveStatus("");
        prevWorkingRef.current = false;
      } finally {
        setSending(false);
      }
    },
    [attachments, bot.name, load, scheduleBotTimer, sending, uploading],
  );

  const tickerItems = useMemo<TickerItem[]>(
    () =>
      messages
        .filter((m) => (m.kind || "message") === "message")
        .map((m) => {
          const flat = (m.text || "").replace(/[#*_`>|-]+/g, " ").replace(/\s+/g, " ").trim();
          const kind = m.role === "user" ? "user" : "assistant";
          return {
            id: m.rowKey || m.index,
            kind,
            label: flat
              ? flat.length > 80
                ? `${flat.slice(0, 79)}…`
                : flat
              : kind === "user"
                ? "Attachment"
                : botProfile.name,
          };
        }),
    [botProfile.name, messages],
  );

  const canSendNow = (Boolean(draft.trim()) || attachments.length > 0) && !sending && !uploading;

  const loadingNode = (
    <VStack gap={3} style={{ padding: "24px 16px", width: "100%", maxWidth: 680 }}>
      <Skeleton width="68%" height="18px" />
      <Skeleton width="90%" height="14px" />
      <Skeleton width="55%" height="14px" />
    </VStack>
  );

  const composerNode = (
    <div className="jord-composer-wrap">
      {approvalButtons.length > 0 ? (
        <div className="jord-grok-approval-bar">
          <Sparkles size={14} />
          <span>
            {botProfile.name} is waiting on an in-app action ({approvalButtons.join(", ")}).
          </span>
          {onOpenScreen ? (
            <button type="button" className="jord-grok-approval-btn" onClick={onOpenScreen}>
              Open Screen
            </button>
          ) : null}
        </div>
      ) : null}
      {error ? <div className="jord-grok-error">{error}</div> : null}
      <ChatComposer
        value={draft}
        onChange={setDraft}
        onSubmit={(val) => void handleSubmit(val)}
        onStop={() => void handleStop()}
        isStopShown={working && !canSendNow}
        isDisabled={uploading}
        placeholder={working ? `Queue message for ${botProfile.name}…` : `Message ${botProfile.name}…`}
        density="balanced"
        elevation="none"
        input={
          <ChatComposerInput
            onFiles={(files) => void uploadIncomingFiles(Array.from(files))}
            onPaste={handleComposerPaste}
          />
        }
        sendButton={
          <ChatSendButton
            isStopShown={working && !canSendNow}
            isDisabled={!canSendNow}
            onSend={() => void handleSubmit(draft)}
            onStop={() => void handleStop()}
          />
        }
        drawer={
          attachments.length > 0 ? (
            <ChatComposerDrawer count={attachments.length} label="Attachments">
              <HStack gap={2} wrap="wrap" align="center">
                {attachments.map((att) =>
                  att.isImage ? (
                    <HStack key={att.id} gap={1} align="center">
                      <img
                        src={att.localUri || resolveMediaUrl(att.previewUrl)}
                        alt={att.name}
                        className="jord-composer-thumb"
                      />
                      <Token
                        label={att.name}
                        size="sm"
                        onRemove={() =>
                          setAttachments((prev) => prev.filter((x) => x.id !== att.id))
                        }
                      />
                    </HStack>
                  ) : (
                    <Token
                      key={att.id}
                      label={att.name}
                      size="sm"
                      onRemove={() =>
                        setAttachments((prev) => prev.filter((x) => x.id !== att.id))
                      }
                    />
                  ),
                )}
              </HStack>
            </ChatComposerDrawer>
          ) : undefined
        }
        footerActions={
          <HStack gap={1} align="center">
            <IconButton
              label="Attach file or photo"
              variant="ghost"
              size="md"
              isLoading={uploading}
              icon={<Paperclip size={17} />}
              onClick={() => fileInputRef.current?.click()}
            />
            <button
              type="button"
              className="jord-model-pill"
              onClick={onOpenControls}
              aria-label="Grok Bot settings and avatar"
            >
              <ProviderLogo model="grok" size={14} />
              <span className="jord-model-pill-name">Grok Bot</span>
            </button>
          </HStack>
        }
        sendActions={
          <HStack gap={1.5} align="center">
            {extensions.ComposerBadge && <extensions.ComposerBadge />}
            <IconButton
              label="Refresh messages"
              variant="ghost"
              size="md"
              icon={<RefreshCw size={15} className={loading ? "jord-spin" : ""} />}
              onClick={() => {
                void load(false);
                onRefreshList?.();
              }}
            />
            <ChatDictationButton dictation={dictation} size="md" />
          </HStack>
        }
      />
    </div>
  );

  return (
    <div
      className="jord-chat-host"
      data-desktop={isDesktop ? "true" : undefined}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes("Files")) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (e.defaultPrevented) return;
        const files = Array.from(e.dataTransfer.files || []);
        if (!files.length) return;
        e.preventDefault();
        void uploadIncomingFiles(files);
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={handleFiles}
      />

      <ChatLayout
        density={isDesktop ? "spacious" : "compact"}
        emptyState={loading && messages.length === 0 ? loadingNode : undefined}
        composer={composerNode}
      >
        {messages.length > 0 || working ? (
          <ChatMessageList
            density={isDesktop ? "spacious" : "compact"}
            gap={isDesktop ? 5 : 3}
            isStreaming={working}
            style={{ paddingTop: isDesktop ? "20px" : "8px", paddingBottom: "2px" }}
          >
            {messages.map((m) => (
              <GrokMessageRow
                key={m.rowKey || m.index}
                message={m}
                botProfile={botProfile}
                botName={bot.name}
                showAvatar={isDesktop}
                mdComponents={mdComponents}
                workTrace={completedTraces[m.rowKey || m.index]}
                onOpenImage={setLightboxMedia}
              />
            ))}
            {working ? (
              <ChatMessage
                sender="assistant"
                avatar={
                  isDesktop ? (
                    <AgentAtWork bot={botProfile} model="grok" size={36} working />
                  ) : undefined
                }
              >
                <ChatMessageBubble variant="ghost" width="100%">
                  <GrokWorkedDrawer
                    working
                    liveStatus={liveStatus}
                    workStartedAt={workStartedAt}
                    trace={{ durationSec: 0, steps: workSteps }}
                  />
                </ChatMessageBubble>
              </ChatMessage>
            ) : null}
          </ChatMessageList>
        ) : !loading ? (
          <div style={{ textAlign: "center", padding: "64px 16px", opacity: 0.55, fontSize: "13px" }}>
            No recent messages in {botProfile.name}.
          </div>
        ) : null}
      </ChatLayout>

      {isDesktop && tickerItems.length > 0 ? (
        <MessageTicker items={tickerItems} scrollerSelector=".jord-chat-host .astryx-chat-layout" />
      ) : null}

      {lightboxMedia ? (
        <Lightbox
          isOpen
          onOpenChange={(open) => {
            if (!open) setLightboxMedia(null);
          }}
          media={lightboxMedia}
          hasZoom
        />
      ) : null}
    </div>
  );
}

/** BottomSheet controls for a Grok Bot: custom avatar/mascot/GIF, display name, routes, screen jump. */
export function GrokBotControlSheet({
  isOpen,
  onOpenChange,
  bot,
  onUpdated,
  onOpenScreen,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  bot: GrokBotSummary | null;
  onUpdated: (updated: GrokBotSummary) => void;
  onOpenScreen: () => void;
}) {
  const showToast = useToast();
  const [nameDraft, setNameDraft] = useState("");
  const [roleDraft, setRoleDraft] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);
  const [clearingRoutes, setClearingRoutes] = useState(false);

  useEffect(() => {
    if (bot) {
      setNameDraft(bot.displayName || bot.name);
      setRoleDraft(bot.role || "");
    }
  }, [bot?.key, bot?.displayName, bot?.name, bot?.role]);

  if (!bot) return null;
  const profile = grokBotToProfile(bot);

  const handleSaveIdentity = async () => {
    setSavingMeta(true);
    try {
      const updated = await api.patchGrokBot(bot.key, {
        name: nameDraft.trim() || bot.name,
        role: roleDraft.trim(),
      });
      onUpdated(updated);
      showToast({ body: `Updated ${updated.displayName || updated.name}`, type: "info" });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : "Failed to save",
        type: "error",
      });
    } finally {
      setSavingMeta(false);
    }
  };

  const handleClearRoutes = async () => {
    setClearingRoutes(true);
    try {
      const res = await api.clearGrokBotRoutes(bot.key);
      onUpdated({ ...bot, activeTasks: [] });
      showToast({ body: `Cleared ${res.cleared} active route(s)`, type: "info" });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : "Failed clearing routes",
        type: "error",
      });
    } finally {
      setClearingRoutes(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      label={`${profile.name} settings`}
      height="tall"
    >
      <VStack gap={4} style={{ padding: "8px 4px 24px" }}>
        <AvatarEditor
          key={bot.key}
          bot={profile}
          onPatch={async (body) => {
            const updated = await api.patchGrokBot(bot.key, {
              color: body.color,
              avatar: body.avatar,
            });
            onUpdated(updated);
            return grokBotToProfile(updated);
          }}
          onUploadAvatar={async (file) => {
            const updated = await api.uploadGrokBotAvatar(bot.key, file);
            onUpdated(updated);
            return grokBotToProfile(updated);
          }}
          onUpdated={() => {
            /* handled in onPatch / onUploadAvatar */
          }}
        />

        <VStack gap={2} style={{ borderTop: "1px solid var(--color-border)", paddingTop: "14px" }}>
          <Heading level={3}>Identity</Heading>
          <VStack gap={1.5}>
            <Text type="supporting" color="secondary">
              Display name (in Jord)
            </Text>
            <input
              type="text"
              className="jord-grok-field"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder={bot.name}
            />
            <Text type="supporting" color="secondary">
              Role / subtitle
            </Text>
            <input
              type="text"
              className="jord-grok-field"
              value={roleDraft}
              onChange={(e) => setRoleDraft(e.target.value)}
              placeholder="Grok Bot"
            />
            <HStack justify="end" style={{ marginTop: "4px" }}>
              <Button
                label="Save"
                variant="primary"
                size="sm"
                isLoading={savingMeta}
                onClick={() => void handleSaveIdentity()}
              />
            </HStack>
          </VStack>
        </VStack>

        <VStack gap={2} style={{ borderTop: "1px solid var(--color-border)", paddingTop: "14px" }}>
          <HStack justify="between" align="center">
            <Heading level={3}>Ping return route</Heading>
            {bot.activeTasks && bot.activeTasks.length > 0 ? (
              <Button
                label="Clear route"
                variant="ghost"
                size="sm"
                icon={<Trash2 size={13} />}
                isLoading={clearingRoutes}
                onClick={() => void handleClearRoutes()}
              />
            ) : null}
          </HStack>
          {bot.activeTasks && bot.activeTasks.length > 0 ? (
            <VStack gap={1}>
              {bot.activeTasks.map((t) => (
                <Text key={t.taskId} type="supporting" color="secondary" style={{ fontSize: "12.5px" }}>
                  Routing back to <b>{t.origin.startsWith("jord:") ? "Jord chat" : t.origin}</b>
                  {t.goal ? ` · ${t.goal}` : ""} ({Math.ceil(t.ttlSeconds / 60)}m left)
                </Text>
              ))}
            </VStack>
          ) : (
            <Text type="supporting" color="secondary" style={{ fontSize: "12.5px" }}>
              No active task route.
            </Text>
          )}
        </VStack>

        <HStack gap={2} style={{ borderTop: "1px solid var(--color-border)", paddingTop: "14px" }}>
          <Button
            label="Open Bot Screen"
            variant="secondary"
            size="sm"
            icon={<Monitor size={14} />}
            onClick={() => {
              onOpenChange(false);
              onOpenScreen();
            }}
          />
        </HStack>
      </VStack>
    </BottomSheet>
  );
}
