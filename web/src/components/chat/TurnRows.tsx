import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ChatMessage,
  ChatMessageBubble,
  ChatMessageMetadata,
} from "@astryxdesign/core/Chat";
import type { MarkdownComponents } from "@astryxdesign/core/Markdown";
import { Badge } from "@astryxdesign/core/Badge";
import { ClickableCard } from "@astryxdesign/core/ClickableCard";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";
import type { LightboxMedia } from "@astryxdesign/core/Lightbox";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Popover } from "@astryxdesign/core/Popover";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { Timestamp } from "@astryxdesign/core/Timestamp";
import { Token } from "@astryxdesign/core/Token";
import { ToggleButton, ToggleButtonGroup } from "@astryxdesign/core/ToggleButton";
import { VStack } from "@astryxdesign/core/VStack";
import { useToast } from "@astryxdesign/core/Toast";
import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  FileText,
  GitFork,
  Monitor,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Server,
  Settings,
  Square,
} from "lucide-react";
import { resolveMediaUrl, toIsoTimestamp } from "../../api";
import { nativeBridge } from "../../native";
import { AgentAtWork, BotAvatar } from "../BotAvatar";
import { ChatMarkdown } from "../markdown/ChatMarkdown";
import { ProviderLogo, friendlyModelName } from "../chatParts";
import type {
  BotProfile,
  ChatMessageItem,
  GatewayServerRequest,
  LiveToolStream,
  ModelOption,
  StreamActivity,
} from "../../types";
import { isVideoUrl } from "./chatMedia";
import type { GroupedAssistantTurn } from "./chatGrouping";
import {
  LANDING_CATEGORIES,
  LANDING_SUGGESTIONS,
  MARKDOWN_PLUGINS,
  formatTurnQuotaDelta,
  greetingForNow,
  quotaDeltaSeverity,
  quotaDeltaTooltip,
  workDrawerKey,
} from "./chatDisplay";
import { WorkedFor, workEntriesSig } from "./WorkedFor";

export const AssistantTurnRow = memo(
  function AssistantTurnRow({
    turn,
    fallbackModel,
    mdComponents,
    onOpenImage,
    showAvatar,
    compactMobile,
    hideTimestamp,
    hideModel,
    agentBot,
    liveActivity,
    liveToolStream,
    prompt,
    onRespondPrompt,
    retryPrompt,
    models,
    onRetry,
    onForkChat,
  }: {
    liveActivity?: StreamActivity;
    liveToolStream?: LiveToolStream | null;
    prompt?: GatewayServerRequest | null;
    onRespondPrompt?: (requestId: string, result: Record<string, unknown>) => void;
    agentBot?: BotProfile | null;
    turn: GroupedAssistantTurn;
    fallbackModel: string;
    mdComponents: Partial<MarkdownComponents>;
    onOpenImage: (media: LightboxMedia) => void;
    showAvatar: boolean;
    compactMobile?: boolean;
    hideTimestamp?: boolean;
    hideModel?: boolean;
    retryPrompt?: string | null;
    models?: ModelOption[];
    onRetry?: (promptText: string, modelId?: string) => void;
    onForkChat?: (opts?: { modelId?: string; promptText?: string }) => void;
  }) {
    const showToast = useToast();
    const [copied, setCopied] = useState(false);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [retryOpen, setRetryOpen] = useState(false);
    const [retrySearch, setRetrySearch] = useState("");

    const copyMessage = async () => {
      if (!turn.content) return;
      try {
        if (!nativeBridge.copy(turn.content)) {
          await navigator.clipboard.writeText(turn.content);
        }
        setCopied(true);
        showToast({ body: "Copied response", type: "info" });
        window.setTimeout(() => setCopied(false), 1600);
      } catch {
        showToast({ body: "Clipboard unavailable", type: "error" });
      }
    };

    const hasWork = turn.workEntries.length > 0;
    const resolvedModel = turn.model || fallbackModel;
    const quotaText = formatTurnQuotaDelta(turn.quotaDelta);
    const hasFooterItems = Boolean(turn.content || resolvedModel);

    let actionButtons: ReactNode = null;
    if (!turn.streaming && hasFooterItems) {
      let detailsPopoverContent: ReactNode = null;
      if (detailsOpen) {
        const workParts: string[] = [];
        if (turn.totalTools > 0) {
          workParts.push(`${turn.totalTools} ${turn.totalTools === 1 ? "tool" : "tools"}`);
        }
        if (turn.totalThoughts > 0) {
          workParts.push(`${turn.totalThoughts} ${turn.totalThoughts === 1 ? "thought" : "thoughts"}`);
        }
        detailsPopoverContent = (
          <div style={{ minWidth: 210 }}>
            <MetadataList columns="single">
              <MetadataListItem label="Model">
                {friendlyModelName(resolvedModel)}
              </MetadataListItem>
              <MetadataListItem label="Time">
                <Timestamp value={toIsoTimestamp(turn.timestamp)} format="date_time" />
              </MetadataListItem>
              {workParts.length > 0 ? (
                <MetadataListItem label="Steps">
                  {workParts.join(" · ")}
                </MetadataListItem>
              ) : null}
              {quotaText ? (
                <MetadataListItem label="Pool">
                  {quotaDeltaTooltip(turn.quotaDelta) || quotaText}
                </MetadataListItem>
              ) : null}
            </MetadataList>
          </div>
        );
      }

      let retryPopoverContent: ReactNode = null;
      if (retryOpen && retryPrompt && onRetry) {
        const rq = retrySearch.trim().toLowerCase();
        const filteredModels = (models || [])
          .filter((m) => {
            if (!rq) return true;
            const hay = `${friendlyModelName(m.id)} ${m.id} ${m.name}`.toLowerCase();
            return hay.includes(rq);
          })
          .slice(0, 14);
        retryPopoverContent = (
          <div className="jord-retry-menu">
            <button
              type="button"
              className="jord-retry-item is-primary"
              onClick={() => {
                setRetryOpen(false);
                onRetry(retryPrompt);
              }}
            >
              <RotateCcw size={13} />
              <span>Retry with {friendlyModelName(resolvedModel)}</span>
            </button>
            {onForkChat ? (
              <button
                type="button"
                className="jord-retry-item"
                onClick={() => {
                  setRetryOpen(false);
                  onForkChat({ promptText: retryPrompt });
                }}
              >
                <GitFork size={13} />
                <span>Fork &amp; retry in new branch</span>
              </button>
            ) : null}
            {models && models.length > 0 ? (
              <>
                <div className="jord-retry-sep" />
                <input
                  type="text"
                  className="jord-retry-search"
                  placeholder="Retry with another model…"
                  value={retrySearch}
                  onChange={(e) => setRetrySearch(e.target.value)}
                />
                <div className="jord-retry-list">
                  {filteredModels.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="jord-retry-item"
                      onClick={() => {
                        setRetryOpen(false);
                        setRetrySearch("");
                        onRetry(retryPrompt, m.id);
                      }}
                    >
                      <ProviderLogo model={m.id} size={13} />
                      <span className="jord-retry-item-label">{friendlyModelName(m.id)}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </div>
        );
      }

      actionButtons = (
        <span className="jord-msg-actions">
          {turn.content ? (
            <IconButton
              label="Copy message"
              variant="ghost"
              size="sm"
              icon={copied ? <Check size={compactMobile ? 13 : 14} /> : <Copy size={compactMobile ? 13 : 14} />}
              onClick={copyMessage}
            />
          ) : null}
          {retryPrompt && onRetry ? (
            <Popover
              placement="above"
              alignment={compactMobile ? "end" : "start"}
              label="Retry or switch model"
              isOpen={retryOpen}
              onOpenChange={(next) => {
                setRetryOpen(next);
                if (!next) setRetrySearch("");
              }}
              content={retryPopoverContent}
            >
              <IconButton
                label="Retry with model"
                variant="ghost"
                size="sm"
                icon={<RotateCcw size={compactMobile ? 12.5 : 13.5} />}
              />
            </Popover>
          ) : null}
          {onForkChat ? (
            <IconButton
              label="Fork chat into a new branch"
              variant="ghost"
              size="sm"
              icon={<GitFork size={compactMobile ? 12.5 : 13.5} />}
              onClick={() => onForkChat()}
            />
          ) : null}
          <Popover
            placement="above"
            alignment={compactMobile ? "end" : "start"}
            label="Message details"
            isOpen={detailsOpen}
            onOpenChange={setDetailsOpen}
            content={detailsPopoverContent}
          >
            <IconButton
              label="Message details"
              variant="ghost"
              size="sm"
              icon={compactMobile ? <MoreHorizontal size={14.5} /> : <Settings size={13.5} />}
            />
          </Popover>
        </span>
      );
    }

    const showMobileTime = !hideTimestamp;
    const showMobileModel = !hideModel && Boolean(resolvedModel);

    return (
      <ChatMessage
        sender="assistant"
        data-jord-turn={turn.id}
        avatar={
          showAvatar ? (
            <AgentAtWork bot={agentBot} model={resolvedModel} size={36} working={turn.streaming} />
          ) : undefined
        }
      >
        <ChatMessageBubble
          variant="ghost"
          width="100%"
          metadata={
            !turn.streaming ? (
              compactMobile ? (
                <ChatMessageMetadata
                  className="jord-msg-meta-mobile"
                  footer={
                    <div className="jord-msg-meta-row">
                      <span className="jord-msg-meta-left">
                        {showMobileTime ? (
                          <Timestamp value={toIsoTimestamp(turn.timestamp)} format="time" />
                        ) : null}
                        {showMobileTime && showMobileModel ? (
                          <span className="jord-msg-meta-sep" aria-hidden="true">·</span>
                        ) : null}
                        {showMobileModel ? (
                          <span className="jord-msg-model">
                            <ProviderLogo model={resolvedModel} size={13} />
                            {friendlyModelName(resolvedModel)}
                          </span>
                        ) : null}
                        {quotaText ? (
                          <span
                            className={`jord-msg-quota is-${quotaDeltaSeverity(turn.quotaDelta)}`}
                            title={quotaDeltaTooltip(turn.quotaDelta)}
                          >
                            {showMobileTime || showMobileModel ? (
                              <span className="jord-msg-quota-dot" aria-hidden="true">·</span>
                            ) : null}
                            {quotaText}
                          </span>
                        ) : null}
                      </span>
                      {hasFooterItems ? actionButtons : null}
                    </div>
                  }
                />
              ) : (
                <ChatMessageMetadata
                  timestamp={
                    <Timestamp value={toIsoTimestamp(turn.timestamp)} format="time" />
                  }
                  footer={
                    hasFooterItems ? (
                      <HStack gap={0.5} align="center">
                        <span className="jord-msg-model">
                          {!showAvatar ? <ProviderLogo model={resolvedModel} size={14} /> : null}
                          {friendlyModelName(resolvedModel)}
                        </span>
                        {quotaText ? (
                          <span
                            className={`jord-msg-quota is-${quotaDeltaSeverity(turn.quotaDelta)}`}
                            title={quotaDeltaTooltip(turn.quotaDelta)}
                          >
                            <span className="jord-msg-quota-dot" aria-hidden="true">·</span>
                            {quotaText}
                          </span>
                        ) : null}
                        {actionButtons}
                      </HStack>
                    ) : undefined
                  }
                />
              )
            ) : undefined
          }
        >
        <VStack gap={2} className="jord-assistant-turn">
          {turn.routineTitle ? (
            <Badge
              label={turn.routineTitle}
              variant="info"
              icon={<Clock size={12} />}
            />
          ) : null}

          {hasWork || prompt || liveToolStream || (!compactMobile && turn.streaming && !turn.content) ? (
            <WorkedFor
              desktop={!compactMobile}
              turn={turn}
              liveActivity={liveActivity}
              liveToolStream={liveToolStream}
              prompt={prompt}
              onRespondPrompt={onRespondPrompt}
            />
          ) : null}

          {turn.content ? (
            <ChatMarkdown
              isStreaming={turn.streaming}
              autolink="gfm"
              density="default"
              headingLevelStart={3}
              contentWidth="100%"
              plugins={MARKDOWN_PLUGINS}
              components={mdComponents}
            >
              {turn.content}
            </ChatMarkdown>
          ) : compactMobile && turn.streaming && !hasWork && !liveToolStream ? (
            <HStack gap={2} align="center">
              <Spinner size="sm" />
              <span
                className="jord-status-shimmer"
                style={{ fontSize: "12.5px", fontWeight: 500, lineHeight: 1.3 }}
              >
                Thinking…
              </span>
            </HStack>
          ) : null}

          {turn.turnStatus && !turn.streaming ? (
            <div
              className={`jord-turn-status ${
                turn.turnStatus.kind === "error"
                  ? "jord-turn-status-error"
                  : "jord-turn-status-interrupted"
              }`}
              role="status"
            >
              {turn.turnStatus.kind === "error" ? (
                <AlertCircle size={13} className="jord-turn-status-icon" />
              ) : (
                <Square size={10} className="jord-turn-status-icon" />
              )}
              <span className="jord-turn-status-body">
                <span className="jord-turn-status-label">{turn.turnStatus.label}</span>
                {turn.turnStatus.detail ? (
                  <span className="jord-turn-status-detail"> · {turn.turnStatus.detail}</span>
                ) : null}
              </span>
            </div>
          ) : null}

          {turn.images.length > 0 ? (
            <div className="jord-assistant-media-list">
              {turn.images.map((rawUrl, i) => {
                const resolved = resolveMediaUrl(rawUrl);
                if (isVideoUrl(rawUrl)) {
                  return (
                    <video
                      key={`${turn.id}-vid-${i}`}
                      src={resolved}
                      controls
                      playsInline
                      preload="metadata"
                      className="jord-chat-video"
                    />
                  );
                }
                const caption = turn.captions[resolved];
                const imgBtn = (
                  <button
                    key={`${turn.id}-img-${i}`}
                    type="button"
                    className="jord-md-img-btn"
                    aria-label={caption ? `Open ${caption}` : "Open image"}
                    onClick={() => onOpenImage({ src: resolved, alt: caption || "Image", caption })}
                  >
                    <img src={resolved} alt={caption || "Shared media"} loading="lazy" />
                  </button>
                );
                if (!caption) return imgBtn;
                return (
                  <figure key={`${turn.id}-fig-${i}`} className="jord-media-figure">
                    {imgBtn}
                    <figcaption className="jord-media-caption">↳ {caption}</figcaption>
                  </figure>
                );
              })}
            </div>
          ) : null}
        </VStack>
      </ChatMessageBubble>
    </ChatMessage>
  );
},
  (prev, next) =>
    !prev.turn.streaming &&
    !next.turn.streaming &&
    prev.turn.id === next.turn.id &&
    prev.turn.content === next.turn.content &&
    prev.turn.totalTools === next.turn.totalTools &&
    prev.turn.totalThoughts === next.turn.totalThoughts &&
    workEntriesSig(prev.turn.workEntries) === workEntriesSig(next.turn.workEntries) &&
    prev.turn.images.length === next.turn.images.length &&
    prev.turn.images.every((u, i) => u === next.turn.images[i]) &&
    prev.turn.model === next.turn.model &&
    prev.turn.routineTitle === next.turn.routineTitle &&
    prev.turn.turnStatus?.kind === next.turn.turnStatus?.kind &&
    prev.turn.turnStatus?.label === next.turn.turnStatus?.label &&
    prev.turn.turnStatus?.detail === next.turn.turnStatus?.detail &&
    formatTurnQuotaDelta(prev.turn.quotaDelta) === formatTurnQuotaDelta(next.turn.quotaDelta) &&
    prev.fallbackModel === next.fallbackModel &&
    prev.turn.timestamp === next.turn.timestamp &&
    prev.turn.startTs === next.turn.startTs &&
    prev.showAvatar === next.showAvatar &&
    prev.compactMobile === next.compactMobile &&
    prev.hideTimestamp === next.hideTimestamp &&
    prev.hideModel === next.hideModel &&
    prev.agentBot === next.agentBot &&
    prev.liveActivity === next.liveActivity &&
    prev.liveToolStream === next.liveToolStream &&
    prev.prompt === next.prompt &&
    prev.onRespondPrompt === next.onRespondPrompt &&
    prev.retryPrompt === next.retryPrompt &&
    prev.models === next.models &&
    prev.onRetry === next.onRetry &&
    prev.onForkChat === next.onForkChat &&
    prev.mdComponents === next.mdComponents &&
    prev.onOpenImage === next.onOpenImage,
);

export function resolveNoteBot(
  note: NonNullable<ChatMessageItem["eventNote"]>,
  bots?: BotProfile[],
): BotProfile | null {
  if (!bots || bots.length === 0) return null;
  const wantHandle = (note.handle || "").trim().replace(/^@/, "").toLowerCase();
  const wantActor = (note.actor || "").trim().toLowerCase();
  for (const b of bots) {
    const id = (b.id || "").toLowerCase();
    const prof = (b.profile || "").toLowerCase();
    const handle = (b.handle || "").toLowerCase();
    const name = (b.name || "").toLowerCase();
    if (
      (wantHandle &&
        (wantHandle === handle ||
          wantHandle === id ||
          wantHandle === prof ||
          (wantHandle === "hermes" && (id === "jord" || prof === "default")))) ||
      (wantActor && (wantActor === name || wantActor === id))
    ) {
      return b;
    }
  }
  return null;
}

export const UserMessageRow = memo(function UserMessageRow({
  message,
  mdComponents,
  onOpenImage,
  bots,
  hideTimestamp,
  onEditResend,
  onForkWithPrompt,
}: {
  message: ChatMessageItem;
  mdComponents: Partial<MarkdownComponents>;
  onOpenImage: (media: LightboxMedia) => void;
  bots?: BotProfile[];
  hideTimestamp?: boolean;
  onEditResend?: (text: string) => void;
  onForkWithPrompt?: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");
  const note = message.eventNote;

  // Option D — Whisper Strip (soft full-width tint, no border, real bot avatar)
  if (note && (note.kind === "bot_reply" || note.kind === "system_note")) {
    const actorBot = note.kind === "bot_reply" ? resolveNoteBot(note, bots) : null;
    const actorName = actorBot?.name || note.actor;
    const restLabel =
      actorName && note.label.toLowerCase().startsWith(actorName.toLowerCase())
        ? note.label.slice(actorName.length).trim()
        : null;
    return (
      <div className="jord-whisper-row" data-jord-turn={message.id}>
        <div className="jord-whisper-strip" data-status={note.status || "ok"}>
          <span className="jord-whisper-left">
            {note.kind === "bot_reply" ? (
              <span className="jord-whisper-av">
                <BotAvatar
                  bot={
                    actorBot ??
                    ({
                      id: note.handle || "bot",
                      name: actorName || "Bot",
                      role: "",
                      status: "ready",
                      engine: "hermes",
                      color: "#6366f1",
                      description: "",
                    } as BotProfile)
                  }
                  size={22}
                  still
                />
              </span>
            ) : (
              <Check size={13} className="jord-whisper-icon" />
            )}
            <span className="jord-whisper-text">
              {actorName && restLabel ? (
                <>
                  <b>{actorName}</b> {restLabel}
                </>
              ) : (
                note.label
              )}
            </span>
          </span>
          {message.timestamp ? (
            <span className="jord-whisper-time">
              <Timestamp value={toIsoTimestamp(message.timestamp)} format="time" />
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  if (note && note.kind === "bot_dm") {
    const actorBot = resolveNoteBot(note, bots);
    const actorName = actorBot?.name || note.actor || "Bot";
    const restLabel = note.label.toLowerCase().startsWith(actorName.toLowerCase())
      ? note.label.slice(actorName.length).trim()
      : "messaged";
    return (
      <div className="jord-whisper-row" data-jord-turn={message.id}>
        <div className="jord-whisper-dm">
          <div className="jord-whisper-dm-head">
            <span className="jord-whisper-left">
              <span className="jord-whisper-av">
                <BotAvatar
                  bot={
                    actorBot ??
                    ({
                      id: note.handle || "bot",
                      name: actorName,
                      role: "",
                      status: "ready",
                      engine: "hermes",
                      color: "#3B82F6",
                      description: "",
                    } as BotProfile)
                  }
                  size={22}
                  still
                />
              </span>
              <span className="jord-whisper-text">
                <b>{actorName}</b> {restLabel}
                {note.handle ? <span className="jord-whisper-handle">@{note.handle}</span> : null}
              </span>
            </span>
            {message.timestamp ? (
              <span className="jord-whisper-time">
                <Timestamp value={toIsoTimestamp(message.timestamp)} format="time" />
              </span>
            ) : null}
          </div>
          {note.body || message.content ? (
            <div className="jord-whisper-dm-body">
              <ChatMarkdown
                autolink="gfm"
                density="compact"
                contentWidth="100%"
                plugins={MARKDOWN_PLUGINS}
                components={mdComponents}
              >
                {note.body || message.content}
              </ChatMarkdown>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const submitEdit = (forkBranch = false) => {
    const trimmed = editText.trim();
    if (!trimmed) return;
    setEditing(false);
    if (forkBranch && onForkWithPrompt) onForkWithPrompt(trimmed);
    else onEditResend?.(trimmed);
  };

  return (
    <ChatMessage sender="user" data-jord-turn={message.id}>
      <ChatMessageBubble
        variant="ghost"
        metadata={
          hideTimestamp && !message.steered && !onEditResend ? undefined : (
            <ChatMessageMetadata
              timestamp={
                hideTimestamp && !message.steered ? undefined : message.steered ? (
                  <span className="jord-steer-meta">
                    <span
                      className="jord-steer-tag"
                      title={message.displayKind === "steer_unconfirmed"
                        ? "The chat history doesn't confirm that this instruction reached the model."
                        : undefined}
                    >
                      {message.displayKind === "steer_pending" ? "Sending…"
                        : message.displayKind === "steer_queued" ? "Queued"
                        : message.displayKind === "steer_unconfirmed" ? "Steer unconfirmed"
                        : "Steered"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <Timestamp value={toIsoTimestamp(message.timestamp)} format="time" />
                  </span>
                ) : (
                  <Timestamp value={toIsoTimestamp(message.timestamp)} format="time" />
                )
              }
              footer={
                onEditResend && message.content && !editing ? (
                  <span className="jord-user-actions">
                    <IconButton
                      label="Edit & resend"
                      variant="ghost"
                      size="sm"
                      icon={<Pencil size={12.5} />}
                      onClick={() => {
                        setEditText(message.content);
                        setEditing(true);
                      }}
                    />
                  </span>
                ) : undefined
              }
            />
          )
        }
      >
        <VStack gap={1.5} align="end">
          {message.images && message.images.length > 0 ? (
            <div className="jord-attachment-grid">
              {message.images.map((uri, i) => {
                const resolved = resolveMediaUrl(uri);
                return (
                  <img
                    key={i}
                    src={resolved}
                    alt="Attachment"
                    className="jord-attachment-img"
                    onClick={() => onOpenImage({ src: resolved, alt: "Attachment" })}
                  />
                );
              })}
            </div>
          ) : null}

          {message.attachments && message.attachments.length > 0 ? (
            <div className="jord-attachment-grid">
              {message.attachments.map((att) => {
                if (att.isImage) {
                  const src = att.localUri || resolveMediaUrl(att.previewUrl);
                  return (
                    <img
                      key={att.id}
                      src={src}
                      alt={att.name}
                      className="jord-attachment-img"
                      onClick={() => onOpenImage({ src, alt: att.name, caption: att.name })}
                    />
                  );
                }
                return <Token key={att.id} label={att.name} size="sm" />;
              })}
            </div>
          ) : null}

          {editing ? (
            <div className="jord-user-edit-box">
              <textarea
                className="jord-user-edit-input"
                rows={Math.min(8, Math.max(2, editText.split("\n").length))}
                value={editText}
                autoFocus
                onChange={(e) => setEditText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setEditing(false);
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    submitEdit(false);
                  }
                }}
              />
              <div className="jord-user-edit-actions">
                <button
                  type="button"
                  className="jord-user-edit-btn"
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </button>
                {onForkWithPrompt ? (
                  <button
                    type="button"
                    className="jord-user-edit-btn"
                    disabled={!editText.trim()}
                    onClick={() => submitEdit(true)}
                  >
                    <GitFork size={12} /> Fork &amp; send
                  </button>
                ) : null}
                <button
                  type="button"
                  className="jord-user-edit-btn is-primary"
                  disabled={!editText.trim()}
                  onClick={() => submitEdit(false)}
                >
                  Resend
                </button>
              </div>
            </div>
          ) : message.content ? (
            <div className="jord-user-turn-text">
              <ChatMarkdown
                kind="user"
                autolink="gfm"
                density="compact"
                contentWidth="100%"
                plugins={MARKDOWN_PLUGINS}
                components={mdComponents}
              >
                {message.content}
              </ChatMarkdown>
            </div>
          ) : null}
        </VStack>
      </ChatMessageBubble>
    </ChatMessage>
  );
});

export function LandingView({
  composer,
  model,
  onPick,
}: {
  composer: React.ReactNode;
  model: string;
  onPick: (prompt: string) => void;
}) {
  const [category, setCategory] = useState<string | null>(null);
  const suggestions = category ? LANDING_SUGGESTIONS[category] : null;
  return (
    <div className="jord-landing">
      <div className="jord-landing-inner">
        <VStack gap={1}>
          <HStack gap={2} align="center">
            <ProviderLogo model={model} size={20} />
            <Text type="large" as="h2">
              {greetingForNow()}
            </Text>
          </HStack>
          <Text type="display-2" as="h1">
            Where should we start?
          </Text>
        </VStack>

        <div className="jord-landing-composer">{composer}</div>

        <VStack gap={5} style={{ paddingInline: "var(--spacing-3)" }}>
          <div className="jord-landing-cats">
            <ToggleButtonGroup label="Category" value={category} onChange={setCategory} size="lg">
              {LANDING_CATEGORIES.map((cat) => (
                <ToggleButton
                  key={cat.key}
                  value={cat.key}
                  label={cat.label}
                  icon={<cat.icon size={15} />}
                />
              ))}
            </ToggleButtonGroup>
          </div>
          {suggestions ? (
            <Grid columns={{ minWidth: 240 }} gap={3}>
              {suggestions.map((sg) => (
                <ClickableCard
                  key={sg.heading}
                  label={sg.heading}
                  variant="muted"
                  padding={3}
                  onClick={() => onPick(sg.prompt)}
                >
                  <VStack gap={0.5}>
                    <Heading level={4}>{sg.heading}</Heading>
                    <Text type="body" color="secondary" size="xsm">
                      {sg.body}
                    </Text>
                  </VStack>
                </ClickableCard>
              ))}
            </Grid>
          ) : null}
        </VStack>
      </div>
    </div>
  );
}
