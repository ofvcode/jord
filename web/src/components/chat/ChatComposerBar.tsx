import { memo, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  ChatComposer,
  ChatComposerDrawer,
  ChatComposerInput,
  ChatDictationButton,
  ChatSendButton,
  useChatDictation,
} from "@astryxdesign/core/Chat";
import { Badge } from "@astryxdesign/core/Badge";
import {
  DropdownMenu,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@astryxdesign/core/DropdownMenu";
import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Popover } from "@astryxdesign/core/Popover";
import { Spinner } from "@astryxdesign/core/Spinner";
import { Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import { useToast } from "@astryxdesign/core/Toast";
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  Clock,
  FileText,
  Monitor,
  MoreHorizontal,
  Paperclip,
  RotateCcw,
  Settings,
  Shield,
  Square,
  SquareTerminal,
  Zap,
} from "lucide-react";
import { api, formatTokens, resolveMediaUrl } from "../../api";
import { ContextPct } from "../CompactionLine";
import { extensions } from "../../extensions";
import {
  ModelPickerPopover,
  fetchUsageProviders,
  findBetterSiblingAccount,
  type SiblingAccountSuggestion,
} from "../ModelPickerPopover";
import { PromptCard } from "../PromptCard";
import { SlashMenu, filterSlashCommands, loadSlashCommands, type SlashCommand } from "../SlashMenu";
import { ProviderLogo, friendlyModelName } from "../chatParts";
import type {
  BotProfile,
  ChatSummary,
  GatewayServerRequest,
  ModelOption,
  SessionWakeup,
  UploadedAttachment,
} from "../../types";
import { isVideoUrl } from "./chatMedia";
import {
  REASONING_FULL,
  REASONING_SHORT,
  WakeupStrip,
  type WakeupCreatePayload,
  type WakeupUpdatePayload,
} from "./WakeupStrip";

export interface ComposerBarHandle {
  setDraft: (text: string) => void;
  uploadFiles: (files: File[], fromClipboard?: boolean) => void;
}

const normalizePastedFile = (file: File, index: number): File => {
  const rawName = (file.name || "").trim();
  const isGeneric = !rawName || /^(image|blob)(\.[a-z0-9]+)?$/i.test(rawName);
  if (!isGeneric) return file;
  const mime = (file.type || "image/png").toLowerCase();
  const ext =
    mime === "image/jpeg" || mime === "image/jpg"
      ? "jpg"
      : mime === "image/webp"
        ? "webp"
        : mime === "image/gif"
          ? "gif"
          : mime.startsWith("image/")
            ? mime.slice("image/".length).replace(/[^a-z0-9]/g, "") || "png"
            : "bin";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(11, 19);
  const suffix = index > 0 ? `-${index + 1}` : "";
  return new File([file], `pasted-image-${stamp}${suffix}.${ext}`, {
    type: file.type || "image/png",
    lastModified: file.lastModified || Date.now(),
  });
};

const extractClipboardFiles = (data: DataTransfer | null): File[] => {
  if (!data) return [];
  const fromFiles = Array.from(data.files || []);
  if (fromFiles.length > 0) return fromFiles;
  const fromItems: File[] = [];
  for (const item of Array.from(data.items || [])) {
    if (item.kind === "file") {
      const f = item.getAsFile();
      if (f) fromItems.push(f);
    }
  }
  return fromItems;
};

export function revokeAttachmentUrls(list: UploadedAttachment[]) {
  for (const att of list) {
    if (att.localUri && att.localUri.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(att.localUri);
      } catch {
        // ignore
      }
    }
  }
}

const draftBySession = new Map<string, string>();

export const ChatComposerBar = memo(function ChatComposerBar({
  apiRef,
  botName,
  session,
  defaultModel,
  defaultReasoning,
  defaultReasoningOptions,
  models,
  isDesktop,
  showLanding,
  streaming,
  compressingNow,
  activePrompt,
  promptInTurn,
  onRespondRequest,
  wakeups,
  onCreateWakeup,
  onUpdateWakeup,
  onCancelWakeup,
  approvalsToInbox,
  onToggleApprovals,
  onSend,
  onStop,
  onOpenControls,
  onSelectModel,
  onSelectReasoning,
  onAppCommand,
  onSteer,
  onMidrunCommand,
}: {
  apiRef: MutableRefObject<ComposerBarHandle | null>;
  botName: string;
  session: ChatSummary | null;
  defaultModel: string;
  defaultReasoning: string;
  defaultReasoningOptions: string[];
  models: ModelOption[];
  isDesktop: boolean;
  showLanding: boolean;
  streaming: boolean;
  compressingNow: boolean;
  activePrompt: GatewayServerRequest | null;
  promptInTurn: boolean;
  onRespondRequest?: (requestId: string, result: Record<string, unknown>) => void;
  wakeups: SessionWakeup[];
  onCreateWakeup?: (payload: WakeupCreatePayload) => void | Promise<void>;
  onUpdateWakeup?: (wakeupId: string, payload: WakeupUpdatePayload) => void | Promise<void>;
  onCancelWakeup?: (wakeupId: string) => void | Promise<void>;
  approvalsToInbox: boolean;
  onToggleApprovals?: (next: boolean) => void;
  onSend: (text: string, attachments: UploadedAttachment[]) => void;
  onStop: () => void;
  onOpenControls: () => void;
  onSelectModel?: (modelId: string, setAsDefault: boolean) => Promise<void>;
  onSelectReasoning?: (effort: string, setAsDefault?: boolean) => Promise<void>;
  onAppCommand?: (name: string, args: string) => boolean;
  onSteer?: (text: string) => void;
  onMidrunCommand?: (text: string) => void;
}) {
  const showToast = useToast();
  const sessionId = session?.id || "__none__";
  const [draft, setDraftState] = useState(() => draftBySession.get(sessionId) || "");
  const [savingReasoning, setSavingReasoning] = useState(false);
  const [autoMenuOpen, setAutoMenuOpen] = useState(false);
  const [mobileTuneOpen, setMobileTuneOpen] = useState(false);
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const attachmentsRef = useRef<UploadedAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const [uploadingCount, setUploadingCount] = useState(0);
  const uploading = uploadingCount > 0;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerWrapRef = useRef<HTMLDivElement | null>(null);
  const [slashCommands, setSlashCommands] = useState<SlashCommand[]>([]);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const prevSessionRef = useRef(sessionId);
  const [lowQuotaTip, setLowQuotaTip] = useState<SiblingAccountSuggestion | null>(null);
  const [dismissedQuotaModel, setDismissedQuotaModel] = useState<string | null>(null);
  const [switchingAccount, setSwitchingAccount] = useState(false);

  const activeModelId = session?.model || defaultModel;

  // Watch active model quota and surface a 1-click switch pill when a sibling account has headroom
  useEffect(() => {
    let alive = true;
    const check = (force = false) => {
      if (!activeModelId || models.length === 0) {
        setLowQuotaTip(null);
        return;
      }
      void fetchUsageProviders(force)
        .then((cards) => {
          if (!alive) return;
          setLowQuotaTip(findBetterSiblingAccount(activeModelId, models, cards, 5));
        })
        .catch(() => {});
    };
    check(false);
    const onQuota = () => check(true);
    window.addEventListener("jord:quota-updated", onQuota);
    return () => {
      alive = false;
      window.removeEventListener("jord:quota-updated", onQuota);
    };
  }, [activeModelId, models]);

  const setDraft = useCallback(
    (next: string | ((prev: string) => string)) => {
      // First send replaces the landing composer before React necessarily runs
      // a queued state updater. Commit the draft before onSend can remount us.
      const val = typeof next === "function" ? next(draftBySession.get(sessionId) ?? "") : next;
      if (val) draftBySession.set(sessionId, val);
      else draftBySession.delete(sessionId);
      if (prevSessionRef.current !== sessionId) return;
      setDraftState(val);
      if (!val) setSlashDismissed(null);
    },
    [sessionId],
  );

  // Switch drafts cleanly per chat & clear/revoke attachments when switching sessions
  useEffect(() => {
    if (prevSessionRef.current === sessionId) return;
    prevSessionRef.current = sessionId;
    setDraftState(draftBySession.get(sessionId) || "");
    setSlashDismissed(null);
    setAutoMenuOpen(false);
    setMobileTuneOpen(false);
    if (attachmentsRef.current.length > 0) {
      revokeAttachmentUrls(attachmentsRef.current);
      setAttachments([]);
    }
  }, [sessionId]);

  useEffect(() => {
    return () => {
      revokeAttachmentUrls(attachmentsRef.current);
    };
  }, []);

  const dictation = useChatDictation({
    onResult: (transcript) =>
      setDraft((prev) => (prev ? `${prev} ${transcript}` : transcript)),
  });

  const uploadIncomingFiles = useCallback(
    async (rawFiles: File[], fromClipboard = false) => {
      if (!rawFiles.length) return;
      const startSession = prevSessionRef.current;
      setUploadingCount((c) => c + 1);
      try {
        const uploaded: UploadedAttachment[] = [];
        for (let i = 0; i < rawFiles.length; i++) {
          const f = fromClipboard ? normalizePastedFile(rawFiles[i], i) : rawFiles[i];
          uploaded.push(await api.uploadFile(f));
        }
        if (prevSessionRef.current !== startSession) {
          revokeAttachmentUrls(uploaded);
          return;
        }
        setAttachments((prev) => [...prev, ...uploaded]);
      } catch (err) {
        showToast({
          body: err instanceof Error ? err.message : "Upload failed",
          type: "error",
        });
      } finally {
        setUploadingCount((c) => Math.max(0, c - 1));
      }
    },
    [showToast],
  );

  useEffect(() => {
    apiRef.current = {
      setDraft: (text: string) => setDraft(text),
      uploadFiles: (files: File[], fromClipboard = false) => {
        void uploadIncomingFiles(files, fromClipboard);
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, setDraft, uploadIncomingFiles]);

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (!files.length) return;
    await uploadIncomingFiles(files, false);
    e.target.value = "";
  };

  useEffect(() => {
    const onWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && composerWrapRef.current?.contains(target)) return;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const files = extractClipboardFiles(e.clipboardData);
      const imageFiles = files.filter((f) => f.type.startsWith("image/") || !f.type);
      if (imageFiles.length === 0) return;
      e.preventDefault();
      void uploadIncomingFiles(imageFiles, true);
      window.requestAnimationFrame(() => {
        const el = composerWrapRef.current?.querySelector<HTMLElement>("textarea, [contenteditable='true']");
        el?.focus();
      });
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [uploadIncomingFiles]);

  useEffect(() => {
    void loadSlashCommands().then(setSlashCommands);
  }, []);

  const slashQuery = /^\/[\w-]*$/.test(draft) ? draft.slice(1) : null;
  const slashOpen = slashQuery !== null && slashCommands.length > 0 && slashDismissed !== draft;
  const slashItems = useMemo(
    () => (slashOpen ? filterSlashCommands(slashCommands, slashQuery ?? "") : []),
    [slashOpen, slashCommands, slashQuery],
  );

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  const focusComposer = () => {
    window.requestAnimationFrame(() => {
      const el = composerWrapRef.current?.querySelector<HTMLElement>("textarea, [contenteditable='true']");
      if (!el) return;
      el.focus();
      if (el instanceof HTMLTextAreaElement) {
        el.setSelectionRange(el.value.length, el.value.length);
      } else {
        const sel = window.getSelection();
        sel?.selectAllChildren(el);
        sel?.collapseToEnd();
      }
    });
  };

  const restoreDraft = (raw: string) => {
    window.requestAnimationFrame(() => setDraft(raw));
  };

  const handleSubmit = (val: string) => {
    const text = val.trim();
    const cmd = text.match(/^\/([\w-]+)(?:\s+([\s\S]*))?$/);
    if (cmd && attachments.length === 0) {
      const name = cmd[1].toLowerCase();
      const args = (cmd[2] || "").trim();
      if (onAppCommand?.(name, args)) {
        setDraft("");
        setSlashDismissed(null);
        return;
      }
      if (name === "steer") {
        if (!args) {
          showToast({ body: "Usage: /steer <guidance>", type: "info" });
          restoreDraft(val);
          return;
        }
        setDraft("");
        setSlashDismissed(null);
        if (streaming && onSteer) {
          onSteer(args);
        } else {
          onSend(args, []);
        }
        return;
      }
      const matchedCmd = slashCommands.find((c) => c.name === name);
      const isMidrun = name === "queue" || name === "btw" || Boolean(matchedCmd?.midrun);
      if (streaming && isMidrun && onMidrunCommand) {
        setDraft("");
        setSlashDismissed(null);
        onMidrunCommand(text);
        return;
      }
      if (streaming && matchedCmd && matchedCmd.kind === "command" && !isMidrun) {
        showToast({ body: `Finish or stop the current turn to run /${name}`, type: "info" });
        restoreDraft(val);
        return;
      }
    }
    if ((!text && attachments.length === 0) || uploading) {
      if (val && uploading) restoreDraft(val);
      return;
    }
    if (streaming) {
      if (text && attachments.length === 0 && onSteer) {
        setDraft("");
        setSlashDismissed(null);
        onSteer(text);
        return;
      }
      showToast({ body: "Finish or stop the current turn to send attachments", type: "info" });
      if (val) restoreDraft(val);
      return;
    }
    const outAtts = [...attachments];
    setDraft("");
    setSlashDismissed(null);
    setAttachments([]);
    onSend(text, outAtts);
  };

  const pickSlash = (item: SlashCommand) => {
    if (streaming && item.kind === "command" && !item.midrun) return;
    if (!item.args) {
      handleSubmit(`/${item.name}`);
      return;
    }
    setDraft(`/${item.name} `);
    focusComposer();
  };

  const onComposerKeyDownCapture = (e: React.KeyboardEvent) => {
    if (!slashOpen || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const n = slashItems.length;
    if (e.key === "ArrowDown" && n) {
      e.preventDefault();
      e.stopPropagation();
      setSlashIndex((i) => (i + 1) % n);
    } else if (e.key === "ArrowUp" && n) {
      e.preventDefault();
      e.stopPropagation();
      setSlashIndex((i) => (i - 1 + n) % n);
    } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      const item = slashItems[slashIndex];
      if (!item) return;
      if (streaming && item.kind === "command" && !item.midrun) {
        e.preventDefault();
        e.stopPropagation();
        showToast({ body: `Finish or stop the current turn to run /${item.name}`, type: "info" });
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Tab") {
        setDraft(`/${item.name}${item.args ? " " : ""}`);
        focusComposer();
      } else {
        pickSlash(item);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setSlashDismissed(draft);
    }
  };

  const hasDraftToSteer = streaming && draft.trim().length > 0 && attachments.length === 0 && !uploading;
  const canSendNow = !uploading && (draft.trim().length > 0 || attachments.length > 0);

  const handleComposerFiles = useCallback(
    (files: File[]) => {
      if (!files.length) return;
      void uploadIncomingFiles(files, false);
    },
    [uploadIncomingFiles],
  );

  const handleComposerPaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const files = extractClipboardFiles(e.clipboardData);
      if (files.length > 0) {
        void uploadIncomingFiles(files, true);
        return true;
      }
      return false;
    },
    [uploadIncomingFiles],
  );

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !draft.trim() &&
      attachments.length > 0 &&
      !uploading &&
      !streaming
    ) {
      e.preventDefault();
      handleSubmit("");
    }
  };

  const used = Math.max(0, session?.usedTokens || 0);
  const maxCtx = Math.max(1, session?.contextWindow || 200_000);
  const clampedUsed = Math.min(used, maxCtx);
  const pct = Math.min(100, Math.round((clampedUsed / maxCtx) * 100));

  return (
    <div className="jord-composer-wrap" ref={composerWrapRef} onKeyDownCapture={onComposerKeyDownCapture}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={handleFiles}
      />
      {activePrompt && onRespondRequest && !promptInTurn ? (
        <PromptCard request={activePrompt} onRespond={onRespondRequest} />
      ) : null}
      {wakeups.length > 0 ? (
        <WakeupStrip
          wakeups={wakeups}
          onCreate={onCreateWakeup}
          onUpdate={onUpdateWakeup}
          onCancel={onCancelWakeup}
        />
      ) : null}
      {lowQuotaTip && dismissedQuotaModel !== activeModelId && onSelectModel && !streaming ? (
        <div className="jord-quota-failover" role="status">
          <span className="jord-quota-failover-text">
            <Zap size={12.5} aria-hidden="true" />
            <span>
              <strong>{lowQuotaTip.currentLabel}</strong> at {lowQuotaTip.currentRem}%
            </span>
          </span>
          <span className="jord-quota-failover-actions">
            <button
              type="button"
              className="jord-quota-failover-btn"
              disabled={switchingAccount}
              onClick={async () => {
                setSwitchingAccount(true);
                try {
                  await onSelectModel(lowQuotaTip.targetModelId, false);
                  setLowQuotaTip(null);
                  showToast({
                    body: `Switched to ${lowQuotaTip.targetLabel} (${lowQuotaTip.targetRem}%)`,
                    type: "info",
                  });
                } finally {
                  setSwitchingAccount(false);
                }
              }}
            >
              Switch to #{lowQuotaTip.targetBadge} ({lowQuotaTip.targetRem}%)
            </button>
            <button
              type="button"
              className="jord-quota-failover-close"
              aria-label="Dismiss account suggestion"
              onClick={() => setDismissedQuotaModel(activeModelId)}
            >
              ×
            </button>
          </span>
        </div>
      ) : null}
      {slashOpen ? (
        <SlashMenu
          items={slashItems}
          activeIndex={slashIndex}
          streaming={streaming}
          onHover={setSlashIndex}
          onPick={pickSlash}
        />
      ) : null}
      <ChatComposer
        value={draft}
        onChange={setDraft}
        onSubmit={handleSubmit}
        onStop={onStop}
        isStopShown={streaming && !hasDraftToSteer}
        placeholder={showLanding ? "Ask anything" : streaming ? `Steer ${botName}…` : `Message ${botName}…`}
        density="balanced"
        elevation="none"
        input={
          <ChatComposerInput
            onFiles={handleComposerFiles}
            onPaste={handleComposerPaste}
            onKeyDown={handleComposerKeyDown}
          />
        }
        sendButton={
          <ChatSendButton
            isStopShown={streaming && !hasDraftToSteer}
            isDisabled={!canSendNow}
            onSend={() => handleSubmit(draft)}
            onStop={onStop}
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
                        onRemove={() => {
                          revokeAttachmentUrls([att]);
                          setAttachments((prev) => prev.filter((x) => x.id !== att.id));
                        }}
                      />
                    </HStack>
                  ) : (
                    <Token
                      key={att.id}
                      label={att.name}
                      size="sm"
                      onRemove={() => {
                        revokeAttachmentUrls([att]);
                        setAttachments((prev) => prev.filter((x) => x.id !== att.id));
                      }}
                    />
                  ),
                )}
              </HStack>
            </ChatComposerDrawer>
          ) : undefined
        }
        footerActions={
          <HStack gap={1} align="center" className="jord-composer-left">
            <IconButton
              label="Attach file or photo"
              variant="ghost"
              size="md"
              isLoading={uploading}
              icon={<Paperclip size={17} />}
              onClick={() => fileInputRef.current?.click()}
            />
            <div className="jord-model-split">
              <ModelPickerPopover
                activeModel={session?.model || defaultModel}
                models={models}
                isDesktop={isDesktop}
                onSelectModel={onSelectModel}
                onFallbackOpenControls={onOpenControls}
              />
              <span className="jord-model-split-sep" aria-hidden="true" />
              {!isDesktop ? (
                (() => {
                  const eff = (session?.reasoningEffort || defaultReasoning || "medium").toLowerCase();
                  const opts = session?.reasoningOptions?.length
                    ? session.reasoningOptions
                    : defaultReasoningOptions;
                  return (
                    <Popover
                      placement="above"
                      alignment="start"
                      padding={1.5}
                      label="Reasoning and approval settings"
                      isOpen={mobileTuneOpen}
                      onOpenChange={setMobileTuneOpen}
                      content={
                        <div className="jord-tune-menu" role="menu" aria-label="Reasoning and approval settings">
                          <div className="jord-tune-section-label">Reasoning effort</div>
                          <div className="jord-tune-effort-list">
                            {opts.map((opt) => {
                              const selected = opt.toLowerCase() === eff;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={selected}
                                  disabled={savingReasoning}
                                  className={`jord-tune-opt${selected ? " is-selected" : ""}`}
                                  onClick={async () => {
                                    if (!onSelectReasoning || selected) {
                                      setMobileTuneOpen(false);
                                      return;
                                    }
                                    setMobileTuneOpen(false);
                                    setSavingReasoning(true);
                                    try {
                                      await onSelectReasoning(opt, false);
                                      showToast({
                                        body: `Reasoning set to ${REASONING_FULL[opt] || opt}`,
                                        type: "info",
                                      });
                                    } catch {
                                      showToast({ body: "Failed to change reasoning effort", type: "error" });
                                    } finally {
                                      setSavingReasoning(false);
                                    }
                                  }}
                                >
                                  <span>{REASONING_FULL[opt] || opt}</span>
                                  {selected ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                                </button>
                              );
                            })}
                          </div>
                          {onToggleApprovals ? (
                            <>
                              <div className="jord-tune-divider" />
                              <div className="jord-tune-section-label">Approval mode</div>
                              <button
                                type="button"
                                role="menuitemradio"
                                aria-checked={!approvalsToInbox}
                                className={`jord-auto-item${!approvalsToInbox ? " is-selected" : ""}`}
                                onClick={() => {
                                  setMobileTuneOpen(false);
                                  if (approvalsToInbox) {
                                    onToggleApprovals(false);
                                    showToast({ body: "Auto mode on", type: "info" });
                                  }
                                }}
                              >
                                <Zap size={13.5} fill="currentColor" className="jord-auto-item-ic is-auto" />
                                <span className="jord-auto-item-body">
                                  <span className="jord-auto-item-title">Auto</span>
                                  <span className="jord-auto-item-desc">
                                    Run commands &amp; edits without asking.
                                  </span>
                                </span>
                                {!approvalsToInbox ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                              </button>
                              <button
                                type="button"
                                role="menuitemradio"
                                aria-checked={approvalsToInbox}
                                className={`jord-auto-item${approvalsToInbox ? " is-selected" : ""}`}
                                onClick={() => {
                                  setMobileTuneOpen(false);
                                  if (!approvalsToInbox) {
                                    onToggleApprovals(true);
                                    showToast({ body: "Ask before risky commands", type: "info" });
                                  }
                                }}
                              >
                                <Shield size={13.5} className="jord-auto-item-ic is-ask" />
                                <span className="jord-auto-item-body">
                                  <span className="jord-auto-item-title">Ask first</span>
                                  <span className="jord-auto-item-desc">
                                    Send flagged commands to your inbox.
                                  </span>
                                </span>
                                {approvalsToInbox ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                              </button>
                            </>
                          ) : null}
                        </div>
                      }
                    >
                      <button
                        type="button"
                        className="jord-mobile-tune-btn"
                        aria-label={`Reasoning ${REASONING_FULL[eff] || eff}${onToggleApprovals ? `, ${approvalsToInbox ? "Ask mode" : "Auto mode"}` : ""}`}
                      >
                        <span>{REASONING_SHORT[eff] || eff}</span>
                        {onToggleApprovals ? (
                          <>
                            <span className="jord-mobile-tune-dot" aria-hidden="true">·</span>
                            <span className={approvalsToInbox ? "jord-mobile-tune-ic is-ask" : "jord-mobile-tune-ic is-auto"}>
                              {approvalsToInbox ? (
                                <Shield size={12} strokeWidth={2.1} />
                              ) : (
                                <Zap size={12} fill="currentColor" strokeWidth={1.8} />
                              )}
                            </span>
                          </>
                        ) : (
                          <ChevronDown size={11.5} className="jord-effort-chev" />
                        )}
                      </button>
                    </Popover>
                  );
                })()
              ) : (
                <>
                  <DropdownMenu
                    placement="above"
                    alignment="start"
                    menuWidth={168}
                    renderTrigger={(triggerProps) => {
                      const eff = (session?.reasoningEffort || defaultReasoning || "medium").toLowerCase();
                      return (
                        <button
                          type="button"
                          {...triggerProps}
                          className="jord-effort-pill"
                          disabled={savingReasoning}
                          aria-label={`Reasoning effort: ${REASONING_FULL[eff] || eff}`}
                          title={`Reasoning effort: ${REASONING_FULL[eff] || eff}`}
                        >
                          <span>{REASONING_SHORT[eff] || eff}</span>
                          <ChevronDown size={12} className="jord-effort-chev" />
                        </button>
                      );
                    }}
                  >
                    <DropdownMenuRadioGroup
                      label="Reasoning effort"
                      value={(session?.reasoningEffort || defaultReasoning || "medium").toLowerCase()}
                      onChange={async (val) => {
                        if (!onSelectReasoning) return;
                        setSavingReasoning(true);
                        try {
                          await onSelectReasoning(val, false);
                          showToast({
                            body: `Reasoning set to ${REASONING_FULL[val] || val}`,
                            type: "info",
                          });
                        } catch {
                          showToast({ body: "Failed to change reasoning effort", type: "error" });
                        } finally {
                          setSavingReasoning(false);
                        }
                      }}
                    >
                      {(session?.reasoningOptions?.length
                        ? session.reasoningOptions
                        : defaultReasoningOptions
                      ).map((opt) => (
                        <DropdownMenuRadioItem
                          key={opt}
                          value={opt.toLowerCase()}
                          label={REASONING_FULL[opt] || opt}
                        />
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenu>
                  {onToggleApprovals ? (
                    <>
                      <span className="jord-model-split-sep" aria-hidden="true" />
                      <Popover
                        placement="above"
                        alignment="start"
                        padding={1.5}
                        label="Approval mode"
                        isOpen={autoMenuOpen}
                        onOpenChange={setAutoMenuOpen}
                        content={
                          <div className="jord-auto-menu" role="menu" aria-label="Approval mode">
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={!approvalsToInbox}
                              className={`jord-auto-item${!approvalsToInbox ? " is-selected" : ""}`}
                              onClick={() => {
                                setAutoMenuOpen(false);
                                if (approvalsToInbox) {
                                  onToggleApprovals(false);
                                  showToast({ body: "Auto mode on", type: "info" });
                                }
                              }}
                            >
                              <Zap size={13.5} fill="currentColor" className="jord-auto-item-ic is-auto" />
                              <span className="jord-auto-item-body">
                                <span className="jord-auto-item-title">Auto</span>
                                <span className="jord-auto-item-desc">
                                  Run commands &amp; edits without asking. Still pauses for questions &amp; 2FA codes.
                                </span>
                              </span>
                              {!approvalsToInbox ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                            </button>
                            <button
                              type="button"
                              role="menuitemradio"
                              aria-checked={approvalsToInbox}
                              className={`jord-auto-item${approvalsToInbox ? " is-selected" : ""}`}
                              onClick={() => {
                                setAutoMenuOpen(false);
                                if (!approvalsToInbox) {
                                  onToggleApprovals(true);
                                  showToast({ body: "Ask before risky commands", type: "info" });
                                }
                              }}
                            >
                              <Shield size={13.5} className="jord-auto-item-ic is-ask" />
                              <span className="jord-auto-item-body">
                                <span className="jord-auto-item-title">Ask before risky commands</span>
                                <span className="jord-auto-item-desc">
                                  Send approval prompts to your inbox before running flagged commands.
                                </span>
                              </span>
                              {approvalsToInbox ? <Check size={13.5} className="jord-auto-item-chk" /> : null}
                            </button>
                          </div>
                        }
                      >
                        <button
                          type="button"
                          className={`jord-auto-pill ${approvalsToInbox ? "is-ask" : "is-auto"}`}
                          aria-label={
                            approvalsToInbox
                              ? "Approval mode: Ask before risky commands"
                              : "Approval mode: Auto"
                          }
                          title={
                            approvalsToInbox
                              ? "Ask before risky commands (click to switch to Auto)"
                              : "Auto mode: runs commands without asking (click to change)"
                          }
                        >
                          {approvalsToInbox ? (
                            <Shield size={12.5} strokeWidth={2.1} />
                          ) : (
                            <Zap size={12.5} fill="currentColor" strokeWidth={1.8} />
                          )}
                          <span className="jord-auto-label">{approvalsToInbox ? "Ask" : "Auto"}</span>
                          <ChevronDown size={12} className="jord-effort-chev" />
                        </button>
                      </Popover>
                    </>
                  ) : null}
                </>
              )}
            </div>
          </HStack>
        }
        sendActions={
          <HStack gap={1.5} align="center">
            {isDesktop && extensions.ComposerBadge ? <extensions.ComposerBadge /> : null}
            {isDesktop && clampedUsed > 0 ? (
              <ContextPct
                sessionId={session?.id}
                pct={pct}
                compressing={compressingNow}
                onClick={onOpenControls}
                ariaLabel={`Context window ${formatTokens(clampedUsed)} of ${formatTokens(maxCtx)}, ${pct} percent`}
                title={`${formatTokens(clampedUsed)} / ${formatTokens(maxCtx)} tokens`}
              />
            ) : null}
            {hasDraftToSteer ? (
              <button
                type="button"
                className="jord-stop-inline"
                onClick={onStop}
                aria-label="Stop current turn"
                title="Stop current turn"
              >
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <ChatDictationButton dictation={dictation} size="md" />
            )}
          </HStack>
        }
      />
    </div>
  );
});
