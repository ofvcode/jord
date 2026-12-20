import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChatLayout,
  ChatMessageList,
  ChatSystemMessage,
} from "@astryxdesign/core/Chat";
import type { MarkdownComponents } from "@astryxdesign/core/Markdown";
import { Blockquote } from "@astryxdesign/core/Blockquote";
import { Code } from "@astryxdesign/core/Code";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { HStack } from "@astryxdesign/core/HStack";
import { Lightbox, type LightboxMedia } from "@astryxdesign/core/Lightbox";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useToast } from "@astryxdesign/core/Toast";
import { Brain as MemoryIcon, Code2, FileText } from "lucide-react";
import { formatTokens, resolveMediaUrl } from "../api";
import { nativeBridge } from "../native";
import { CompactionLine, CompressingLine } from "./CompactionLine";
import type { CompressionState } from "./CompressionStatus";
import { TAKEOVER_RE, requestText } from "./InboxTray";
import { PromptCard } from "./PromptCard";
import { SiteLink } from "./SiteLink";
import { FilePathChip, MessageTicker, friendlyModelName, looksLikePath, type TickerItem } from "./chatParts";
import type {
  BotProfile,
  ChatMessageItem,
  ChatSummary,
  GatewayServerRequest,
  LiveToolStream,
  ModelOption,
  SessionWakeup,
  StreamActivity,
  UploadedAttachment,
} from "../types";
import {
  extractMediaPath,
  isImageUrl,
  isLocalMediaHref,
  isVideoUrl,
  safeDecodeURI,
} from "./chat/chatMedia";
import {
  dayKey,
  formatDayLabel,
  groupMessagesIntoTurns,
  toMs,
  type GroupedAssistantTurn,
} from "./chat/chatGrouping";
import { formatTurnQuotaDelta, workDrawerKey } from "./chat/chatDisplay";
import {
  AssistantTurnRow,
  LandingView,
  UserMessageRow,
} from "./chat/TurnRows";
import {
  ChatComposerBar,
  type ComposerBarHandle,
} from "./chat/ChatComposerBar";
import type {
  WakeupCreatePayload,
  WakeupUpdatePayload,
} from "./chat/WakeupStrip";

export type { WakeupCreatePayload, WakeupUpdatePayload };

export const ChatView = memo(function ChatView({
  botName,
  session,
  defaultModel,
  defaultReasoning = "medium",
  defaultReasoningOptions = ["none", "low", "medium", "high", "xhigh", "max"],
  messages,
  loadingMessages,
  streaming,
  onSend,
  onStop,
  onOpenControls,
  models = [],
  onSelectModel,
  onSelectReasoning,
  isDesktop = false,
  onAppCommand,
  onSteer,
  onMidrunCommand,
  pendingRequests = [],
  onRespondRequest,
  wakeups = [],
  onCreateWakeup,
  onUpdateWakeup,
  onCancelWakeup,
  approvalsToInbox = false,
  onToggleApprovals,
  onForkChat,
  bot,
  bots,
  liveStatus,
  liveActivity = "idle",
  liveToolStream = null,
  compression = null,
}: {
  /** Whether Hermes command/edit approvals pause for confirmation (false = Auto mode). */
  approvalsToInbox?: boolean;
  onToggleApprovals?: (next: boolean) => void;
  /** Fork current chat into a new independent branch (optionally switching model / sending prompt). */
  onForkChat?: (opts?: { modelId?: string; promptText?: string }) => Promise<void> | void;
  /** Context compression running/just finished in this chat (bridge "compression" events). */
  compression?: CompressionState | null;
  /** Narrator phrase for the running turn ("CSC 208 · 165/218 (76%)"), shown in top bar & fallback on non-reasoning models. */
  liveStatus?: string | null;
  /** Current stream phase ("thinking" | "casting" | "writing" | "idle"). */
  liveActivity?: StreamActivity;
  /** Live tool-call argument stream (code/command tokens as the model writes them). */
  liveToolStream?: LiveToolStream | null;
  /** The bot this chat belongs to (its look appears behind the laptop). */
  bot?: BotProfile | null;
  /** All configured bots, used to render real avatars on teammate event notes. */
  bots?: BotProfile[];
  isDesktop?: boolean;
  /** App-side handling for a slash command (e.g. /new, /stop); return true when handled. */
  onAppCommand?: (name: string, args: string) => boolean;
  /** Steer the active running turn (either via /steer or sending a new message while working). */
  onSteer?: (text: string) => void;
  /** /steer, /queue, /btw while a reply streams (sent without cancelling it). */
  onMidrunCommand?: (text: string) => void;
  /** Active Hermes server->client prompts (secret, sudo, vault, clarify, approval). */
  pendingRequests?: GatewayServerRequest[];
  onRespondRequest?: (requestId: string, result: Record<string, unknown>) => void;
  /** Armed self-scheduled session wakeups for this chat. */
  wakeups?: SessionWakeup[];
  onCreateWakeup?: (body: WakeupCreatePayload) => Promise<void> | void;
  onUpdateWakeup?: (wakeupId: string, body: WakeupUpdatePayload) => Promise<void> | void;
  onCancelWakeup?: (wakeupId: string) => void;
  botName: string;
  session: ChatSummary | null;
  defaultModel: string;
  defaultReasoning?: string;
  defaultReasoningOptions?: string[];
  messages: ChatMessageItem[];
  loadingMessages: boolean;
  streaming: boolean;
  onSend: (text: string, attachments: UploadedAttachment[]) => void;
  onStop: () => void;
  onOpenControls: () => void;
  models?: ModelOption[];
  onSelectModel?: (modelId: string, setAsDefault: boolean) => Promise<void>;
  onSelectReasoning?: (effort: string, setAsDefault?: boolean) => Promise<void>;
}) {
  const showToast = useToast();
  const [lightboxMedia, setLightboxMedia] = useState<LightboxMedia | null>(null);
  const chatHostRef = useRef<HTMLDivElement | null>(null);
  const composerApiRef = useRef<ComposerBarHandle | null>(null);
  const showLanding = !loadingMessages && messages.length === 0;

  // ChatLayout schedules its initial scroll for a later frame. Position a
  // newly loaded desktop transcript before paint, once per session or first fill.
  const hasMessages = messages.length > 0;
  useLayoutEffect(() => {
    if (!isDesktop || !hasMessages) return;
    const scroller = chatHostRef.current?.querySelector<HTMLElement>(".astryx-chat-layout");
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [session?.id, hasMessages, isDesktop]);

  // Touch-only iOS Safari keyboard glide (never runs on desktop so Astryx useChatStreamScroll isn't fought)
  useEffect(() => {
    const isTouch =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    if (!isTouch) return;
    const host = chatHostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    const scroller = host.querySelector<HTMLElement>(".astryx-chat-layout");
    if (!scroller) return;

    const KB_EASING = "cubic-bezier(0.38, 0.7, 0.125, 1)";
    const DOCK_TRAVEL_SETTING = "jord_ios_kb_travel_v1";
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const viewportApi = (
      window as unknown as {
        __jordViewport?: {
          sync: () => void;
          setDefer: (next: boolean) => void;
          getFullHeight: () => number;
        };
      }
    ).__jordViewport;

    const readSavedTravel = () => {
      try {
        const raw = Number(window.localStorage.getItem(DOCK_TRAVEL_SETTING));
        if (Number.isFinite(raw) && raw >= 200 && raw <= 440) return raw;
      } catch {
        // ignore storage errors
      }
      return 316;
    };

    let prevHeight = scroller.clientHeight;
    let lastScrollTop = scroller.scrollTop;
    let activeAnims: Animation[] = [];
    let openingInFlight = false;
    let openCommitTimer: number | null = null;
    let openRunId = 0;

    const cancelAnims = () => {
      for (const a of activeAnims) a.cancel();
      activeAnims = [];
    };

    const getParts = () => {
      const messagesEl = scroller.firstElementChild as HTMLElement | null;
      const dockEl = scroller.lastElementChild as HTMLElement | null;
      return {
        messagesEl,
        dockEl: dockEl && dockEl !== messagesEl ? dockEl : null,
      };
    };

    const onScroll = () => {
      lastScrollTop = scroller.scrollTop;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });

    const onFocusIn = (e: FocusEvent) => {
      if (reducedMotion) return;
      const target = e.target as HTMLElement | null;
      if (
        !target ||
        !(
          target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.isContentEditable
        )
      ) {
        return;
      }
      if (document.documentElement.getAttribute("data-keyboard-open") === "true") {
        return;
      }
      const { messagesEl, dockEl } = getParts();
      if (!dockEl || typeof dockEl.animate !== "function") return;

      cancelAnims();
      if (openCommitTimer !== null) {
        window.clearTimeout(openCommitTimer);
        openCommitTimer = null;
      }

      const runId = ++openRunId;
      openingInFlight = true;
      const predictedTravel = readSavedTravel();
      const startClientH = scroller.clientHeight;
      const startScrollH = scroller.scrollHeight;
      const startScrollTop = scroller.scrollTop;
      const startDockTop = dockEl.getBoundingClientRect().top;

      // Predict exact message scroll shift (so short chats don't overshoot past the top)
      const projectedMaxScroll = Math.max(0, startScrollH - (startClientH - predictedTravel));
      const projectedMsgShift = Math.max(
        0,
        Math.min(predictedTravel, projectedMaxScroll - startScrollTop),
      );

      viewportApi?.setDefer(true);

      const opts: KeyframeAnimationOptions = {
        duration: 250,
        easing: KB_EASING,
        fill: "forwards",
      };
      const dockAnim = dockEl.animate(
        [
          { transform: "translate3d(0, 0, 0)" },
          { transform: `translate3d(0, ${-predictedTravel}px, 0)` },
        ],
        opts,
      );
      activeAnims.push(dockAnim);

      if (messagesEl && projectedMsgShift > 0 && typeof messagesEl.animate === "function") {
        activeAnims.push(
          messagesEl.animate(
            [
              { transform: "translate3d(0, 0, 0)" },
              { transform: `translate3d(0, ${-projectedMsgShift}px, 0)` },
            ],
            opts,
          ),
        );
      }

      const finalizeOpen = () => {
        if (runId !== openRunId || !openingInFlight) return;
        if (openCommitTimer !== null) {
          window.clearTimeout(openCommitTimer);
          openCommitTimer = null;
        }
        // Apply actual visualViewport height in one synchronous pass
        viewportApi?.setDefer(false);

        const actualClientH = scroller.clientHeight;
        const actualHeightDelta = startClientH - actualClientH;

        if (actualHeightDelta > 100) {
          const maxScroll = Math.max(0, scroller.scrollHeight - actualClientH);
          const nextScrollTop = Math.min(maxScroll, startScrollTop + actualHeightDelta);
          scroller.scrollTop = nextScrollTop;
          prevHeight = actualClientH;
          lastScrollTop = scroller.scrollTop;

          // Clear forward-held transforms and measure exact final dock travel
          cancelAnims();
          const finalDockTop = dockEl.getBoundingClientRect().top;
          const exactDockTravel = Math.max(0, startDockTop - finalDockTop);
          if (exactDockTravel >= 200 && exactDockTravel <= 440) {
            try {
              window.localStorage.setItem(DOCK_TRAVEL_SETTING, String(Math.round(exactDockTravel)));
            } catch {
              // ignore
            }
          }

          // Smoothly absorb any tiny difference between predicted & measured keyboard height
          const dockResidual = exactDockTravel - predictedTravel;
          const actualMsgShift = scroller.scrollTop - startScrollTop;
          const msgResidual = actualMsgShift - projectedMsgShift;
          const settleOpts: KeyframeAnimationOptions = {
            duration: 95,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          };
          if (Math.abs(dockResidual) > 2) {
            activeAnims.push(
              dockEl.animate(
                [
                  { transform: `translate3d(0, ${dockResidual}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                settleOpts,
              ),
            );
          }
          if (messagesEl && Math.abs(msgResidual) > 2 && typeof messagesEl.animate === "function") {
            activeAnims.push(
              messagesEl.animate(
                [
                  { transform: `translate3d(0, ${msgResidual}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                settleOpts,
              ),
            );
          }
        } else {
          // No software keyboard appeared (e.g. hardware keyboard): glide gently back to rest
          cancelAnims();
          const backOpts: KeyframeAnimationOptions = {
            duration: 150,
            easing: KB_EASING,
          };
          activeAnims.push(
            dockEl.animate(
              [
                { transform: `translate3d(0, ${-predictedTravel}px, 0)` },
                { transform: "translate3d(0, 0, 0)" },
              ],
              backOpts,
            ),
          );
          if (messagesEl && projectedMsgShift > 0 && typeof messagesEl.animate === "function") {
            activeAnims.push(
              messagesEl.animate(
                [
                  { transform: `translate3d(0, ${-projectedMsgShift}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                backOpts,
              ),
            );
          }
        }

        // Release guard on next frame so ResizeObserver ignores the synchronous commit we just handled
        window.requestAnimationFrame(() => {
          if (runId === openRunId) {
            openingInFlight = false;
          }
        });
      };

      const commitOpen = () => {
        if (runId !== openRunId || !openingInFlight) return;
        const vv = window.visualViewport;
        const fullH = viewportApi?.getFullHeight() ?? window.innerHeight;
        if (vv && fullH - vv.height <= 120) {
          const onLateResize = () => {
            vv.removeEventListener("resize", onLateResize);
            finalizeOpen();
          };
          vv.addEventListener("resize", onLateResize, { once: true });
          openCommitTimer = window.setTimeout(() => {
            vv.removeEventListener("resize", onLateResize);
            finalizeOpen();
          }, 220);
          return;
        }
        finalizeOpen();
      };

      dockAnim.finished.then(commitOpen).catch(() => {});
      openCommitTimer = window.setTimeout(commitOpen, 270);
    };

    const onFocusOut = () => {
      if (!openingInFlight) return;
      openRunId += 1;
      openingInFlight = false;
      if (openCommitTimer !== null) {
        window.clearTimeout(openCommitTimer);
        openCommitTimer = null;
      }
      cancelAnims();
      viewportApi?.setDefer(false);
    };

    host.addEventListener("focusin", onFocusIn);
    host.addEventListener("focusout", onFocusOut);

    const ro = new ResizeObserver(() => {
      const nextHeight = scroller.clientHeight;
      const delta = prevHeight - nextHeight;
      if (openingInFlight) {
        prevHeight = nextHeight;
        return;
      }
      // Only intervene on actual software keyboard open/close (>100px), never on small composer resizes
      if (prevHeight > 0 && nextHeight > 0 && Math.abs(delta) > 100) {
        const beforeScrollTop = lastScrollTop;
        const maxScroll = Math.max(0, scroller.scrollHeight - nextHeight);
        if (maxScroll > 0 && delta > 100) {
          scroller.scrollTop = Math.min(maxScroll, scroller.scrollTop + delta);
          lastScrollTop = scroller.scrollTop;
        } else if (maxScroll > 0 && delta < -100) {
          const atBottom = maxScroll - scroller.scrollTop <= 36;
          if (atBottom) scroller.scrollTop = maxScroll;
          lastScrollTop = scroller.scrollTop;
        }

        if (!reducedMotion && delta < -100) {
          cancelAnims();
          const { messagesEl, dockEl } = getParts();
          const dockDrop = Math.min(-delta, 420);
          const msgDrop = Math.max(0, beforeScrollTop - scroller.scrollTop);
          const opts: KeyframeAnimationOptions = {
            duration: 240,
            easing: KB_EASING,
          };
          if (dockEl && typeof dockEl.animate === "function") {
            activeAnims.push(
              dockEl.animate(
                [
                  { transform: `translate3d(0, ${-dockDrop}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                opts,
              ),
            );
          }
          if (messagesEl && msgDrop > 0 && typeof messagesEl.animate === "function") {
            activeAnims.push(
              messagesEl.animate(
                [
                  { transform: `translate3d(0, ${-msgDrop}px, 0)` },
                  { transform: "translate3d(0, 0, 0)" },
                ],
                opts,
              ),
            );
          }
        }
      }
      prevHeight = nextHeight;
    });
    ro.observe(scroller);
    return () => {
      openRunId += 1;
      if (openCommitTimer !== null) window.clearTimeout(openCommitTimer);
      cancelAnims();
      viewportApi?.setDefer(false);
      host.removeEventListener("focusin", onFocusIn);
      host.removeEventListener("focusout", onFocusOut);
      scroller.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [showLanding, session?.id]);

  const allTurns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
  // "hide earlier" on a compaction line hides everything above that line.
  const [hideBeforeId, setHideBeforeId] = useState<string | null>(null);
  useEffect(() => setHideBeforeId(null), [session?.id]);
  const handleToggleEarlier = useCallback((id: string) => {
    setHideBeforeId((cur) => (cur === id ? null : id));
  }, []);
  const turns = useMemo(() => {
    if (!hideBeforeId) return allTurns;
    const at = allTurns.findIndex((t) => t.id === hideBeforeId);
    return at > 0 ? allTurns.slice(at) : allTurns;
  }, [allTurns, hideBeforeId]);
  const compressingNow = compression?.state === "running";

  const lastAsstIdx = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].kind === "assistant") return i;
    }
    return -1;
  }, [turns]);

  const tickerItems = useMemo<TickerItem[]>(
    () =>
      turns.map((t) => {
        if (t.kind === "compaction") {
          return { id: t.id, kind: "assistant" as const, label: "Context compressed" };
        }
        if (t.kind === "user" && t.message.eventNote) {
          return {
            id: t.id,
            kind: t.kind,
            label: t.message.eventNote.label,
          };
        }
        const text = (t.kind === "user" ? t.message.content : t.content) || "";
        const snippet = text.length > 240 ? text.slice(0, 240) : text;
        const flat = snippet.replace(/[#*_`>|-]+/g, " ").replace(/\s+/g, " ").trim();
        return {
          id: t.id,
          kind: t.kind,
          label: flat ? (flat.length > 80 ? `${flat.slice(0, 79)}…` : flat) : t.kind === "user" ? "Attachment" : "Worked",
        };
      }),
    [turns],
  );

  const copyPath = useMemo(
    () => (path: string) => {
      if (nativeBridge.copy(path)) {
        showToast({ body: `Copied ${path}`, type: "info" });
        return;
      }
      void navigator.clipboard
        ?.writeText(path)
        .then(() => showToast({ body: `Copied ${path}`, type: "info" }))
        .catch(() => showToast({ body: path, type: "info" }));
    },
    [showToast],
  );

  const handleCopyCode = useCallback(() => {
    showToast({ body: "Copied code", type: "info" });
  }, [showToast]);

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
            onCopy={handleCopyCode}
          />
        );
      },
      inlineCode: ({ children }) =>
        looksLikePath(children) ? (
          <FilePathChip path={children} onActivate={copyPath} />
        ) : (
          <Code size="inherit">{children}</Code>
        ),
      link: ({ href, children }) => {
        if (href && isLocalMediaHref(href) && isImageUrl(href)) {
          const resolved = resolveMediaUrl(href);
          const label = typeof children === "string" ? children : "Image";
          return (
            <button
              type="button"
              className="jord-md-link jord-md-link-btn"
              onClick={() => setLightboxMedia({ src: resolved, alt: label, caption: label })}
            >
              {children}
            </button>
          );
        }
        const isFileScheme = Boolean(href && /^file:\/\//i.test(href));
        const isLocal =
          Boolean(href) &&
          (isFileScheme || (!/^[a-z][a-z0-9+.-]*:/i.test(href!) && /^(\/|~\/|\.{1,2}\/)/.test(href!)));
        if (isLocal && href) {
          const label = typeof children === "string" ? children : undefined;
          const cleanPath = safeDecodeURI(isFileScheme ? href.replace(/^file:\/\//i, "") : href);
          return <FilePathChip path={cleanPath} label={label} onActivate={copyPath} />;
        }
        return <SiteLink href={href}>{children}</SiteLink>;
      },
      blockquote: ({ children }) => <Blockquote>{children}</Blockquote>,
      image: ({ src, alt }) => {
        const resolved = resolveMediaUrl(src);
        return (
          <button
            type="button"
            className="jord-md-img-btn"
            aria-label={alt || "Open image"}
            onClick={() => setLightboxMedia({ src: resolved, alt: alt || "Image", caption: alt })}
          >
            <img src={resolved} alt={alt || ""} />
          </button>
        );
      },
    }),
    [copyPath, handleCopyCode],
  );

  const loadingNode = (
    <VStack gap={3} align="stretch" style={{ width: "100%", padding: "16px" }}>
      <Skeleton width="62%" height={18} index={0} />
      <Skeleton width="88%" height={14} index={1} />
      <Skeleton width="76%" height={14} index={2} />
      <HStack justify="end" style={{ marginTop: "8px" }}>
        <Skeleton width="44%" height={34} radius={3} index={3} />
      </HStack>
      <Skeleton width="82%" height={14} index={4} />
      <Skeleton width="68%" height={14} index={5} />
    </VStack>
  );

  const activePrompt = pendingRequests.length > 0 ? pendingRequests[0] : null;
  // While a reply is running, the request sits under its Working row; otherwise above the composer.
  const promptInTurn = Boolean(
    activePrompt && onRespondRequest && turns.some((t) => t.kind === "assistant" && t.streaming),
  );

  const handlePickLanding = useCallback((prompt: string) => {
    composerApiRef.current?.setDraft(prompt);
  }, []);

  const handleRetryPrompt = useCallback(
    async (promptText: string, modelId?: string) => {
      if (!promptText.trim() || streaming) return;
      if (modelId && onSelectModel) {
        try {
          await onSelectModel(modelId, false);
        } catch {
          return;
        }
      }
      onSend(promptText, []);
    },
    [onSelectModel, onSend, streaming],
  );

  const handleEditResend = useCallback(
    (text: string) => {
      if (!text.trim() || streaming) return;
      onSend(text, []);
    },
    [onSend, streaming],
  );

  const handleForkWithPrompt = useCallback(
    (text: string) => {
      if (!text.trim() || !onForkChat) return;
      void onForkChat({ promptText: text });
    },
    [onForkChat],
  );

  const composerNode = (
    <ChatComposerBar
      apiRef={composerApiRef}
      botName={botName}
      session={session}
      defaultModel={defaultModel}
      defaultReasoning={defaultReasoning}
      defaultReasoningOptions={defaultReasoningOptions}
      models={models}
      isDesktop={isDesktop}
      showLanding={showLanding}
      streaming={streaming}
      compressingNow={compressingNow}
      activePrompt={activePrompt}
      promptInTurn={promptInTurn}
      onRespondRequest={onRespondRequest}
      wakeups={wakeups}
      onCreateWakeup={onCreateWakeup}
      onUpdateWakeup={onUpdateWakeup}
      onCancelWakeup={onCancelWakeup}
      approvalsToInbox={approvalsToInbox}
      onToggleApprovals={onToggleApprovals}
      onSend={onSend}
      onStop={onStop}
      onOpenControls={onOpenControls}
      onSelectModel={onSelectModel}
      onSelectReasoning={onSelectReasoning}
      onAppCommand={onAppCommand}
      onSteer={onSteer}
      onMidrunCommand={onMidrunCommand}
    />
  );

  return (
    <div
      className="jord-chat-host"
      ref={chatHostRef}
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
        composerApiRef.current?.uploadFiles(files, false);
      }}
    >
      {showLanding ? (
        <LandingView
          composer={composerNode}
          model={session?.model || defaultModel}
          onPick={handlePickLanding}
        />
      ) : (
        <ChatLayout
          key={session?.id || "empty"}
          density={isDesktop ? "spacious" : "compact"}
          emptyState={turns.length === 0 ? loadingNode : undefined}
          composer={composerNode}
        >
          {turns.length > 0 ? (
            <ChatMessageList
              density={isDesktop ? "spacious" : "compact"}
              gap={isDesktop ? 5 : 3}
              isStreaming={streaming}
              style={{ paddingTop: isDesktop ? "20px" : "8px", paddingBottom: "2px" }}
            >
              {turns.map((turn, idx) => {
                const ts = turn.kind === "assistant" ? turn.timestamp : turn.message.timestamp;
                const prevTurn = idx > 0 ? turns[idx - 1] : null;
                const prevTs = prevTurn
                  ? prevTurn.kind === "assistant"
                    ? prevTurn.timestamp
                    : prevTurn.message.timestamp
                  : undefined;
                const curDay = dayKey(ts);
                const prevDay = dayKey(prevTs);
                const showDayDivider = Boolean(curDay && curDay !== prevDay);
                const tsMs = ts ? (ts > 1e12 ? ts : ts * 1000) : 0;
                const prevTsMs = prevTs ? (prevTs > 1e12 ? prevTs : prevTs * 1000) : 0;
                const BURST_MS = 5 * 60 * 1000;

                let hideUserTimestamp = false;
                if (!isDesktop && turn.kind === "user" && !showDayDivider && prevTsMs > 0 && tsMs > 0) {
                  hideUserTimestamp = Math.abs(tsMs - prevTsMs) < BURST_MS;
                }

                let hideAsstTimestamp = false;
                let hideAsstModel = false;
                if (!isDesktop && turn.kind === "assistant" && !turn.streaming) {
                  const fallback = session?.model || defaultModel;
                  const curModel = friendlyModelName(turn.model || fallback);
                  let prevAsst: GroupedAssistantTurn | null = null;
                  for (let j = idx - 1; j >= 0; j -= 1) {
                    const cand = turns[j];
                    if (cand.kind === "assistant") {
                      prevAsst = cand;
                      break;
                    }
                    if (cand.kind === "compaction") break;
                  }
                  const prevAsstMs = prevAsst?.timestamp
                    ? prevAsst.timestamp > 1e12
                      ? prevAsst.timestamp
                      : prevAsst.timestamp * 1000
                    : 0;
                  const inBurst =
                    !showDayDivider &&
                    prevAsst != null &&
                    prevAsstMs > 0 &&
                    tsMs > 0 &&
                    Math.abs(tsMs - prevAsstMs) < BURST_MS;
                  const hasQuota = Boolean(formatTurnQuotaDelta(turn.quotaDelta));
                  const isLastAsst = idx === lastAsstIdx;
                  if (inBurst && !hasQuota) {
                    if (friendlyModelName(prevAsst!.model || fallback) === curModel) {
                      hideAsstModel = true;
                    }
                    if (!isLastAsst) {
                      hideAsstTimestamp = true;
                    }
                  }
                }
                return (
                  <Fragment key={turn.id}>
                    {showDayDivider ? (
                      <ChatSystemMessage variant="divider">
                        {formatDayLabel(ts)}
                      </ChatSystemMessage>
                    ) : null}
                    {compressingNow && turn.kind === "assistant" && turn.streaming ? (
                      <CompressingLine state={compression as CompressionState} />
                    ) : null}
                    {turn.kind === "compaction" ? (
                      <CompactionLine
                        sessionId={session?.id}
                        messageId={turn.id}
                        stats={turn.message.compaction}
                        at={turn.message.timestamp}
                        earlierHidden={hideBeforeId === turn.id}
                        onToggleEarlier={handleToggleEarlier}
                      />
                    ) : turn.kind === "user" ? (
                      <div
                        className={[
                          turn.message.compacted ? "jord-turn-compacted" : "",
                          idx < turns.length - 8 ? "jord-turn-cv" : "",
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined}
                      >
                        <UserMessageRow
                          message={turn.message}
                          mdComponents={mdComponents}
                          onOpenImage={setLightboxMedia}
                          bots={bots}
                          hideTimestamp={hideUserTimestamp}
                          onEditResend={!streaming ? handleEditResend : undefined}
                          onForkWithPrompt={!streaming && onForkChat ? handleForkWithPrompt : undefined}
                        />
                      </div>
                    ) : (() => {
                      let prevPrompt: string | null = null;
                      for (let j = idx - 1; j >= 0; j -= 1) {
                        const cand = turns[j];
                        if (cand.kind === "user" && cand.message.content?.trim()) {
                          prevPrompt = cand.message.content.trim();
                          break;
                        }
                      }
                      const cvCls = [
                        turn.compacted ? "jord-turn-compacted" : "",
                        !turn.streaming && idx < turns.length - 8 ? "jord-turn-cv" : "",
                      ]
                        .filter(Boolean)
                        .join(" ");
                      const rowEl = (
                        <AssistantTurnRow
                          turn={turn}
                          fallbackModel={session?.model || defaultModel}
                          mdComponents={mdComponents}
                          onOpenImage={setLightboxMedia}
                          showAvatar={isDesktop}
                          compactMobile={!isDesktop}
                          hideTimestamp={hideAsstTimestamp}
                          hideModel={hideAsstModel}
                          agentBot={bot}
                          liveActivity={turn.streaming ? liveActivity : "idle"}
                          liveToolStream={turn.streaming ? liveToolStream : null}
                          prompt={turn.streaming && promptInTurn ? activePrompt : null}
                          onRespondPrompt={onRespondRequest}
                          retryPrompt={!turn.streaming && !streaming ? prevPrompt : null}
                          models={models}
                          onRetry={!turn.streaming && !streaming ? handleRetryPrompt : undefined}
                          onForkChat={!turn.streaming && !streaming && onForkChat ? onForkChat : undefined}
                        />
                      );
                      return cvCls ? <div className={cvCls}>{rowEl}</div> : rowEl;
                    })()}
                  </Fragment>
                );
              })}
              {compressingNow && !turns.some((t) => t.kind === "assistant" && t.streaming) ? (
                <CompressingLine state={compression as CompressionState} />
              ) : null}
            </ChatMessageList>
          ) : null}
        </ChatLayout>
      )}

      {isDesktop && !showLanding ? (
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
});
