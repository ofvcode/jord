import { useMarkdownSettings } from "./markdown/ChatMarkdown";
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ThemeMode } from "@astryxdesign/core/theme";
import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Card } from "@astryxdesign/core/Card";
import { Collapsible, CollapsibleGroup } from "@astryxdesign/core/Collapsible";
import { SelectableCard } from "@astryxdesign/core/SelectableCard";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { ClickableCard } from "@astryxdesign/core/ClickableCard";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { TextInput } from "@astryxdesign/core/TextInput";
import { CodeBlock } from "@astryxdesign/core/CodeBlock";
import { Divider } from "@astryxdesign/core/Divider";
import { Spinner } from "@astryxdesign/core/Spinner";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { useToast } from "@astryxdesign/core/Toast";
import {
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  FileText,
  Folder,
  FolderOpen,
  Monitor,
  Moon,
  Play,
  Search,
  Server,
  Sun,
  Terminal,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api, formatTokens, getServerUrl, setServerUrl, shortModelName } from "../api";
import {
  disableWebPush,
  enableWebPush,
  pushDeviceStatus,
  getPushSupportState,
  type PushSupportState,
} from "../push";
import { isSfxEnabled, setSfxEnabled } from "../sfx";
import { ASTRYX_THEMES, ASTRYX_THEME_LIST, type AstryxThemeId } from "../themes";
import type { BotProfile, ChatSummary, FileEntry, ModelOption } from "../types";
import { AvatarEditor } from "./AvatarEditor";
import {
  formatModelWithProvider,
  groupModelsByProvider,
  isModelMatch,
  type ProviderGroup,
} from "./modelGrouping";

const INITIAL_PROVIDER_MODELS = 20;
const PROVIDER_MODELS_STEP = 30;

/** Keeps BottomSheet body mounted briefly during slide-down exit animation so content doesn't vanish mid-close. */
function useSheetMounted(isOpen: boolean, lingerMs = 280): boolean {
  const [mounted, setMounted] = useState(isOpen);
  useEffect(() => {
    if (isOpen) {
      setMounted(true);
      return;
    }
    const t = window.setTimeout(() => setMounted(false), lingerMs);
    return () => window.clearTimeout(t);
  }, [isOpen, lingerMs]);
  return isOpen || mounted;
}

export const ControlBottomSheet = memo(function ControlBottomSheet({
  isOpen,
  onOpenChange,
  session,
  models,
  defaultModel,
  defaultReasoning = "medium",
  defaultReasoningOptions = ["none", "low", "medium", "high", "xhigh", "max"],
  bot,
  onBotUpdated,
  onCompactBot,
  onResetBot,
  themeId,
  mode,
  onChangeTheme,
  onChangeMode,
  onSelectModel,
  onSelectReasoning,
  onOpenFiles,
  onOpenTerminal,
  onOpenServer,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  session: ChatSummary | null;
  models: ModelOption[];
  defaultModel: string;
  defaultReasoning?: string;
  defaultReasoningOptions?: string[];
  bot?: BotProfile | null;
  onBotUpdated?: (bot: BotProfile) => void;
  onCompactBot?: (botId: string) => Promise<void>;
  onResetBot?: (botId: string) => Promise<void>;
  themeId: AstryxThemeId;
  mode: ThemeMode;
  onChangeTheme: (id: AstryxThemeId) => void;
  onChangeMode: (mode: ThemeMode) => void;
  onSelectModel: (modelId: string, setAsDefault: boolean) => Promise<void>;
  onSelectReasoning?: (effort: string, setAsDefault?: boolean) => Promise<void>;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
  onOpenServer: () => void;
}) {
  const showToast = useToast();
  const [modelSearch, setModelSearch] = useState("");
  const deferredSearch = useDeferredValue(modelSearch);
  const [openProviders, setOpenProviders] = useState<string[] | null>(null);
  const [providerLimits, setProviderLimits] = useState<Record<string, number>>({});
  const [savingModel, setSavingModel] = useState(false);
  const markdown = useMarkdownSettings();
  const [soundOn, setSoundOn] = useState(isSfxEnabled);
  const [botPromptDraft, setBotPromptDraft] = useState(bot?.systemPrompt || "");
  const [savingBot, setSavingBot] = useState(false);
  const [compactingBot, setCompactingBot] = useState(false);
  const [resettingBot, setResettingBot] = useState(false);
  const [pushSupport, setPushSupport] = useState<PushSupportState>("unsupported");
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushDeviceCount, setPushDeviceCount] = useState(0);
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    setBotPromptDraft(bot?.systemPrompt || "");
  }, [bot?.id, bot?.systemPrompt, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    setPushSupport(getPushSupportState());
    let cancelled = false;
    void (async () => {
      try {
        const status = await pushDeviceStatus();
        if (cancelled) return;
        setPushSubscribed(status.registered);
        setPushDeviceCount(status.subscriptionCount);
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      setModelSearch("");
      setOpenProviders(null);
      setProviderLimits({});
    }
  }, [isOpen]);

  const used = Math.max(0, session?.usedTokens || 0);
  const maxCtx = Math.max(1, session?.contextWindow || 200_000);
  const clampedUsed = Math.min(used, maxCtx);
  const pct = Math.min(100, Math.round((clampedUsed / maxCtx) * 100));
  const activeModel = session?.model || defaultModel;
  const activeShort = shortModelName(activeModel);
  const activeThemeMeta = ASTRYX_THEMES[themeId];

  const showContent = useSheetMounted(isOpen);
  const isSearching = deferredSearch.trim().length > 0;
  const [searchOpenOverride, setSearchOpenOverride] = useState<string[] | null>(null);
  useEffect(() => {
    setSearchOpenOverride(null);
  }, [deferredSearch]);

  const { providerGroups, totalMatched, activeProviderKey } = useMemo(() => {
    if (!showContent) {
      return { providerGroups: [] as ProviderGroup[], totalMatched: 0, activeProviderKey: "" };
    }
    return groupModelsByProvider(models, deferredSearch, activeModel);
  }, [showContent, models, deferredSearch, activeModel]);

  const effectiveOpenProviders = useMemo(() => {
    if (isSearching) {
      return searchOpenOverride !== null ? searchOpenOverride : providerGroups.map((g) => g.key);
    }
    if (openProviders !== null) return openProviders;
    return activeProviderKey ? [activeProviderKey] : [];
  }, [isSearching, searchOpenOverride, openProviders, providerGroups, activeProviderKey]);

  const openProviderSet = useMemo(
    () => new Set(effectiveOpenProviders),
    [effectiveOpenProviders],
  );

  return (
    <BottomSheet
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      label="Jord controls"
      height="tall"
      snapPoints={[0.55]}
    >
      {showContent ? (
      <VStack gap={5} align="stretch">
        <HStack justify="between" align="center" gap={2}>
          <VStack gap={0.5}>
            <Heading level={2}>{bot?.name || "Jord"} Controls</Heading>
            <Text type="supporting" color="secondary">
              {formatModelWithProvider(activeModel)}
            </Text>
          </VStack>
        </HStack>

        {/* Context window */}
        <Card padding={3}>
          <VStack gap={2} align="stretch" style={{ width: "100%" }}>
            <ProgressBar
              label="Context window"
              value={clampedUsed}
              max={maxCtx}
              hasValueLabel
              formatValueLabel={(v, m) =>
                `${formatTokens(v)} / ${formatTokens(m)} (${m > 0 ? Math.min(100, Math.round((v / m) * 100)) : 0}%)`
              }
              variant={pct > 80 ? "error" : pct > 55 ? "warning" : "accent"}
              style={{ width: "100%" }}
            />
            <MetadataList columns="single">
              <MetadataListItem label="Session">{session?.title || "Jord"}</MetadataListItem>
              <MetadataListItem label="Model">
                {formatModelWithProvider(activeModel)}
              </MetadataListItem>
              <MetadataListItem label="Messages">{session?.messageCount ?? 0}</MetadataListItem>
            </MetadataList>
          </VStack>
        </Card>

        {/* Lock-screen Push Notifications (iOS 16.4+ PWA & Desktop) */}
        <Card padding={3}>
          <VStack gap={2} align="stretch" style={{ width: "100%" }}>
            <HStack justify="between" align="center" gap={2}>
              <HStack gap={2} align="center">
                {pushSubscribed ? (
                  <Bell size={15} style={{ color: "#38bdf8", flexShrink: 0 }} />
                ) : (
                  <BellOff size={15} style={{ opacity: 0.55, flexShrink: 0 }} />
                )}
                <VStack gap={0.5}>
                  <Text weight="semibold" style={{ fontSize: "13.5px" }}>
                    Lock-screen push
                  </Text>
                  <Text type="supporting" color="secondary" style={{ fontSize: "12px" }}>
                    {pushSubscribed
                      ? `Active on this device${pushDeviceCount > 1 ? ` · ${pushDeviceCount} devices` : ""} · pings on wakeups & finished runs`
                      : pushSupport === "needs_ios_home_screen"
                        ? "Open Jord from your iPhone Home Screen icon (Share → Add to Home Screen) to enable"
                        : pushSupport === "needs_https"
                          ? "Open Jord over HTTPS to enable lock-screen push"
                          : "Get pinged when wakeups fire, finish, or miss"}
                  </Text>
                </VStack>
              </HStack>
            </HStack>
            <HStack gap={2} wrap="wrap">
              {pushSubscribed ? (
                <>
                  <Button
                    label="Test push"
                    variant="secondary"
                    size="sm"
                    isLoading={pushBusy}
                    onClick={async () => {
                      setPushBusy(true);
                      try {
                        const res = await api.testPush();
                        showToast({
                          body: res.sent > 0 ? "Test push sent" : "Push delivery failed — re-enable notifications",
                          type: res.sent > 0 ? "info" : "error",
                        });
                      } catch (err) {
                        showToast({
                          body: err instanceof Error ? err.message : "Test push failed",
                          type: "error",
                        });
                      } finally {
                        setPushBusy(false);
                      }
                    }}
                  />
                  <Button
                    label="Disable"
                    variant="secondary"
                    size="sm"
                    isLoading={pushBusy}
                    onClick={async () => {
                      setPushBusy(true);
                      try {
                        await disableWebPush();
                        setPushSubscribed(false);
                        setPushDeviceCount((c) => Math.max(0, c - 1));
                        showToast({ body: "Push notifications disabled", type: "info" });
                      } catch (err) {
                        showToast({
                          body: err instanceof Error ? err.message : "Failed to disable push",
                          type: "error",
                        });
                      } finally {
                        setPushBusy(false);
                      }
                    }}
                  />
                </>
              ) : (
                <Button
                  label="Enable push notifications"
                  variant="primary"
                  size="sm"
                  isLoading={pushBusy}
                  isDisabled={pushSupport !== "supported"}
                  onClick={async () => {
                    setPushBusy(true);
                    try {
                      const res = await enableWebPush();
                      setPushSubscribed(true);
                      setPushDeviceCount(res.subscriptionCount);
                      showToast({ body: "Lock-screen push enabled", type: "info" });
                    } catch (err) {
                      showToast({
                        body: err instanceof Error ? err.message : "Could not enable push",
                        type: "error",
                      });
                    } finally {
                      setPushBusy(false);
                    }
                  }}
                />
              )}
            </HStack>
          </VStack>
        </Card>

        {bot && onBotUpdated ? (
          <>
            <Divider />
            <VStack gap={3} align="stretch">
              <HStack justify="between" align="center" gap={2}>
                <VStack gap={0.5}>
                  <Heading level={3}>
                    Hermes Bot Mode · {bot.name}
                  </Heading>
                  <Text type="supporting" color="secondary">
                    Profile `{bot.profile || "default"}` (@{bot.handle || bot.id}) · Native Bot Chat &amp; `message_agent`
                  </Text>
                </VStack>
              </HStack>

              <VStack gap={1.5} align="stretch">
                <Text weight="semibold" style={{ fontSize: "13.5px" }}>
                  SOUL.md
                </Text>
                <textarea
                  value={botPromptDraft}
                  onChange={(e) => setBotPromptDraft(e.target.value)}
                  rows={4}
                  placeholder={`Personality & directives for ${bot.name} (saved directly to SOUL.md)…`}
                  style={{
                    width: "100%",
                    boxSizing: "border-box",
                    borderRadius: "var(--radius-element)",
                    border: "1px solid var(--color-border)",
                    backgroundColor: "var(--color-background-surface)",
                    color: "var(--color-text-primary)",
                    fontFamily: "var(--font-family-body)",
                    fontSize: "13px",
                    lineHeight: 1.45,
                    padding: "8px 10px",
                    resize: "vertical",
                  }}
                />
                <HStack justify="between" align="center" gap={2} wrap="wrap">
                  <HStack gap={2}>
                    {session?.isBotChat && onCompactBot ? (
                      <Button
                        label="Compact Bot Chat"
                        variant="secondary"
                        size="sm"
                        isLoading={compactingBot}
                        onClick={async () => {
                          setCompactingBot(true);
                          try {
                            await onCompactBot(bot.id);
                            showToast({ body: `Compacted ${bot.name} Bot Chat`, type: "info" });
                          } catch (err) {
                            showToast({
                              body: err instanceof Error ? err.message : "Compact failed",
                              type: "error",
                            });
                          } finally {
                            setCompactingBot(false);
                          }
                        }}
                      />
                    ) : null}
                    {session?.isBotChat && onResetBot ? (
                      <Button
                        label="Fresh Bot Chat"
                        variant="secondary"
                        size="sm"
                        isLoading={resettingBot}
                        onClick={async () => {
                          setResettingBot(true);
                          try {
                            await onResetBot(bot.id);
                            onOpenChange(false);
                            showToast({ body: `Started fresh ${bot.name} Bot Chat`, type: "info" });
                          } catch (err) {
                            showToast({
                              body: err instanceof Error ? err.message : "Reset failed",
                              type: "error",
                            });
                          } finally {
                            setResettingBot(false);
                          }
                        }}
                      />
                    ) : null}
                  </HStack>
                  {botPromptDraft.trim() !== (bot.systemPrompt || "").trim() ? (
                    <Button
                      label="Save SOUL.md"
                      variant="primary"
                      size="sm"
                      isLoading={savingBot}
                      onClick={async () => {
                        setSavingBot(true);
                        try {
                          const updated = await api.patchBot(bot.id, {
                            systemPrompt: botPromptDraft.trim(),
                          });
                          onBotUpdated(updated);
                          showToast({ body: `Saved ${bot.name} SOUL.md`, type: "info" });
                        } catch (err) {
                          showToast({
                            body: err instanceof Error ? err.message : "Save failed",
                            type: "error",
                          });
                        } finally {
                          setSavingBot(false);
                        }
                      }}
                    />
                  ) : null}
                </HStack>
              </VStack>
            </VStack>
            <Divider />
            <AvatarEditor key={bot.id} bot={bot} onUpdated={onBotUpdated} />
          </>
        ) : null}

        <Divider />

        {/* Official Astryx Themes + Color Mode */}
        <VStack gap={3}>
          <HStack justify="between" align="center">
            <Heading level={3}>Astryx Theme</Heading>
            {!activeThemeMeta.darkOnly ? (
              <SegmentedControl
                label="Color mode"
                value={mode}
                onChange={(v) => onChangeMode(v as ThemeMode)}
                size="sm"
              >
                <SegmentedControlItem value="dark" label="Dark" icon={<Moon size={13} />} />
                <SegmentedControlItem value="light" label="Light" icon={<Sun size={13} />} />
                <SegmentedControlItem value="system" label="Auto" icon={<Monitor size={13} />} />
              </SegmentedControl>
            ) : (
              <Text type="supporting" color="secondary">
                Dark only
              </Text>
            )}
          </HStack>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(136px, 1fr))",
              gap: "var(--spacing-2)",
            }}
          >
            {ASTRYX_THEME_LIST.map((entry) => (
              <SelectableCard
                key={entry.id}
                label={entry.name}
                isSelected={entry.id === themeId}
                onChange={() => {
                  onChangeTheme(entry.id);
                  showToast({ body: `Switched to Astryx ${entry.name}`, type: "info" });
                }}
                padding={3}
              >
                <VStack gap={1.5}>
                  <HStack gap={1.5} align="center">
                    <span
                      style={{
                        display: "inline-flex",
                        width: 18,
                        height: 18,
                        borderRadius: 5,
                        overflow: "hidden",
                        border: "1px solid var(--color-border)",
                      }}
                    >
                      <span style={{ flex: 1, background: entry.swatch[0] }} />
                      <span style={{ flex: 1, background: entry.swatch[1] }} />
                    </span>
                    <Text weight="semibold">{entry.name}</Text>
                  </HStack>
                  <Text type="supporting" color="secondary">
                    {entry.description}
                  </Text>
                </VStack>
              </SelectableCard>
            ))}
          </div>
        </VStack>

        <Divider />

        {markdown.desktop && (
          <>
            <HStack justify="between" align="center" gap={2}>
              <VStack gap={0.5}>
                <Heading level={3}>Math rendering</Heading>
                <Text type="supporting" color="secondary">Typeset LaTeX in chat messages</Text>
              </VStack>
              <SegmentedControl
                label="Math rendering"
                value={markdown.math ? "on" : "off"}
                onChange={(value) => markdown.changeMath(value === "on")}
                size="sm"
              >
                <SegmentedControlItem value="off" label="Off" />
                <SegmentedControlItem value="on" label="On" />
              </SegmentedControl>
            </HStack>
            <Divider />
          </>
        )}

        {/* Mascot sound effects */}
        <HStack justify="between" align="center" gap={2}>
          <VStack gap={0.5}>
            <Heading level={3}>Sound effects</Heading>
            <Text type="supporting" color="secondary">
              Typing, clicks and pencil sounds while Jord works
            </Text>
          </VStack>
          <SegmentedControl
            label="Sound effects"
            value={soundOn ? "on" : "off"}
            onChange={(v) => {
              const on = v === "on";
              setSoundOn(on);
              setSfxEnabled(on);
            }}
            size="sm"
          >
            <SegmentedControlItem value="off" label="Off" icon={<VolumeX size={13} />} />
            <SegmentedControlItem value="on" label="On" icon={<Volume2 size={13} />} />
          </SegmentedControl>
        </HStack>

        <Divider />

        {/* Reasoning effort */}
        {onSelectReasoning ? (
          <VStack gap={2}>
            <HStack justify="between" align="center">
              <Heading level={3}>Reasoning effort</Heading>
              <Text type="supporting" color="secondary">
                {session?.reasoningEffort || defaultReasoning}
              </Text>
            </HStack>
            <SegmentedControl
              label="Reasoning effort"
              value={(session?.reasoningEffort || defaultReasoning || "medium").toLowerCase()}
              onChange={async (v) => {
                try {
                  await onSelectReasoning(v, false);
                  showToast({ body: `Reasoning set to ${v}`, type: "info" });
                } catch {
                  showToast({ body: "Failed to change reasoning effort", type: "error" });
                }
              }}
              size="sm"
              layout="fill"
            >
              {(session?.reasoningOptions?.length
                ? session.reasoningOptions
                : defaultReasoningOptions
              ).map((opt) => (
                <SegmentedControlItem
                  key={opt}
                  value={opt.toLowerCase()}
                  label={
                    opt === "none"
                      ? "Off"
                      : opt === "minimal"
                        ? "Min"
                        : opt === "medium"
                          ? "Med"
                          : opt === "xhigh"
                            ? "XHigh"
                            : opt.charAt(0).toUpperCase() + opt.slice(1)
                  }
                />
              ))}
            </SegmentedControl>
          </VStack>
        ) : null}

        <Divider />

        {/* Model Selector — organized by Provider first using Astryx CollapsibleGroup */}
        <VStack gap={3}>
          <HStack justify="between" align="center">
            <Heading level={3}>Model</Heading>
            <Text type="supporting" color="secondary">
              {totalMatched} across {providerGroups.length}{" "}
              {providerGroups.length === 1 ? "provider" : "providers"}
            </Text>
          </HStack>
          <TextInput
            type="search"
            label="Filter models"
            isLabelHidden
            placeholder={`Search ${models.length} models or providers…`}
            value={modelSearch}
            onChange={setModelSearch}
            startIcon={<Search size={15} />}
            hasClear
          />
          {providerGroups.length === 0 ? (
            <Text type="supporting" color="secondary" style={{ paddingBlock: "8px" }}>
              No models matching “{modelSearch}”
            </Text>
          ) : (
            <CollapsibleGroup
              type="multiple"
              hasDividers
              density="compact"
              value={effectiveOpenProviders}
              onChange={(next) => {
                const arr = Array.isArray(next) ? next : next ? [next] : [];
                if (isSearching) setSearchOpenOverride(arr);
                else setOpenProviders(arr);
              }}
            >
              {providerGroups.map((group) => {
                const isExpanded = openProviderSet.has(group.key);
                const limit = providerLimits[group.key] ?? INITIAL_PROVIDER_MODELS;
                const shown = isExpanded ? group.items.slice(0, limit) : [];
                const remaining = group.items.length - shown.length;
                return (
                  <Collapsible
                    key={group.key}
                    value={group.key}
                    trigger={
                      <HStack
                        justify="between"
                        align="center"
                        gap={2}
                        style={{ width: "100%", minWidth: 0, paddingRight: "4px" }}
                      >
                        <HStack gap={1.5} align="center" style={{ minWidth: 0 }}>
                          {group.hasActive ? (
                            <StatusDot variant="accent" label="Active provider" />
                          ) : null}
                          <Text weight="semibold">{group.label}</Text>
                        </HStack>
                        <Text type="supporting" color="secondary">
                          {group.items.length}
                        </Text>
                      </HStack>
                    }
                  >
                    {isExpanded ? (
                      <VStack gap={1.5} style={{ paddingTop: "6px", paddingBottom: "4px" }}>
                        {shown.map(({ model: m, displayName }) => {
                          const selected = isModelMatch(m.id, activeModel, activeShort);
                          return (
                            <SelectableCard
                              key={m.id}
                              label={displayName}
                              isSelected={selected}
                              isDisabled={savingModel}
                              padding={3}
                              onChange={async () => {
                                setSavingModel(true);
                                try {
                                  await onSelectModel(m.id, true);
                                  showToast({
                                    body: `Model set to ${group.label} · ${displayName}`,
                                    type: "info",
                                  });
                                } catch {
                                  showToast({ body: "Failed to switch model", type: "error" });
                                } finally {
                                  setSavingModel(false);
                                }
                              }}
                            >
                              <HStack justify="between" align="center" gap={2}>
                                <Text
                                  weight={selected ? "semibold" : "normal"}
                                  style={{
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {displayName}
                                </Text>
                                {selected ? <Check size={16} style={{ flexShrink: 0 }} /> : null}
                              </HStack>
                            </SelectableCard>
                          );
                        })}
                        {remaining > 0 ? (
                          <Button
                            label={`Show more ${group.label} (${remaining} remaining)`}
                            variant="secondary"
                            size="sm"
                            width="100%"
                            onClick={() =>
                              setProviderLimits((prev) => ({
                                ...prev,
                                [group.key]: (prev[group.key] ?? INITIAL_PROVIDER_MODELS) + PROVIDER_MODELS_STEP,
                              }))
                            }
                          />
                        ) : null}
                      </VStack>
                    ) : null}
                  </Collapsible>
                );
              })}
            </CollapsibleGroup>
          )}
        </VStack>

        <Divider />

        {/* Quick utilities (stacking BottomSheets) */}
        <HStack gap={2} wrap="wrap">
          <Button
            label="Files"
            variant="secondary"
            size="md"
            icon={<FolderOpen size={15} />}
            onClick={onOpenFiles}
          />
          <Button
            label="Terminal"
            variant="secondary"
            size="md"
            icon={<Terminal size={15} />}
            onClick={onOpenTerminal}
          />
          <Button
            label="Server URL"
            variant="secondary"
            size="md"
            icon={<Server size={15} />}
            onClick={onOpenServer}
          />
        </HStack>
      </VStack>
      ) : null}
    </BottomSheet>
  );
});

export const FilesBottomSheet = memo(function FilesBottomSheet({
  isOpen,
  onOpenChange,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const showContent = useSheetMounted(isOpen);
  const [path, setPath] = useState("~");
  const [parent, setParent] = useState("/home");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [visibleEntries, setVisibleEntries] = useState(50);
  const [fileView, setFileView] = useState<{ name: string; content: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqCtrlRef = useRef<AbortController | null>(null);

  const loadDir = async (dir: string) => {
    reqCtrlRef.current?.abort();
    const ctrl = new AbortController();
    reqCtrlRef.current = ctrl;
    setLoading(true);
    setError(null);
    setFileView(null);
    setVisibleEntries(50);
    try {
      const res = await api.listFiles(dir, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setPath(res.path);
      setParent(res.parent);
      setEntries(res.entries || []);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Could not list folder");
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) void loadDir("~");
    return () => {
      reqCtrlRef.current?.abort();
    };
  }, [isOpen]);

  const openEntry = async (entry: FileEntry) => {
    if (entry.isDir) {
      await loadDir(entry.path);
      return;
    }
    reqCtrlRef.current?.abort();
    const ctrl = new AbortController();
    reqCtrlRef.current = ctrl;
    setLoading(true);
    setError(null);
    try {
      const res = await api.readFile(entry.path, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setFileView({ name: res.name, content: res.content });
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Could not open file");
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  };

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="Files" height="tall">
      {showContent ? (
      <VStack gap={3}>
        <HStack justify="between" align="center" gap={2}>
          <Button
            label={fileView ? "Back" : "Up"}
            variant="secondary"
            size="sm"
            icon={<ArrowLeft size={14} />}
            onClick={() => (fileView ? setFileView(null) : void loadDir(parent))}
          />
          <Text type="supporting" color="secondary" style={{ flex: 1, textAlign: "right" }}>
            {fileView ? fileView.name : path}
          </Text>
        </HStack>

        {error ? <Banner status="error" title="File error" description={error} /> : null}

        {loading ? (
          <VStack align="center" style={{ paddingBlock: "32px" }}>
            <Spinner size="md" />
          </VStack>
        ) : fileView ? (
          <CodeBlock code={fileView.content} title={fileView.name} hasCopyButton />
        ) : (
          <VStack gap={1.5}>
            {entries.slice(0, visibleEntries).map((entry) => (
              <ClickableCard
                key={entry.path}
                label={entry.name}
                padding={3}
                onClick={() => void openEntry(entry)}
              >
                <HStack gap={2} align="center">
                  {entry.isDir ? <Folder size={16} /> : <FileText size={16} />}
                  <Text style={{ flex: 1 }}>{entry.name}</Text>
                </HStack>
              </ClickableCard>
            ))}
            {entries.length > visibleEntries ? (
              <Button
                label={`Show more (${entries.length - visibleEntries} remaining)`}
                variant="secondary"
                size="sm"
                width="100%"
                onClick={() => setVisibleEntries((n) => n + 60)}
              />
            ) : null}
          </VStack>
        )}
      </VStack>
      ) : null}
    </BottomSheet>
  );
});

export const TerminalBottomSheet = memo(function TerminalBottomSheet({
  isOpen,
  onOpenChange,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const showContent = useSheetMounted(isOpen);
  const [cmd, setCmd] = useState("");
  const [cwd, setCwd] = useState("~");
  const [running, setRunning] = useState(false);
  const nextIdRef = useRef(1);
  const [history, setHistory] = useState<{ id: number; cmd: string; out: string; ok: boolean }[]>([]);

  const run = async () => {
    const trimmed = cmd.trim();
    if (!trimmed || running) return;
    setCmd("");
    setRunning(true);
    try {
      const res = await api.runTerminal(trimmed, cwd);
      setCwd(res.cwd);
      const out = [res.stdout, res.stderr].filter(Boolean).join("\n") || `(exit ${res.exitCode})`;
      const id = nextIdRef.current++;
      setHistory((prev) => [{ id, cmd: trimmed, out, ok: res.ok }, ...prev]);
    } catch (err) {
      const id = nextIdRef.current++;
      const msg = err instanceof Error ? err.message : "Command failed";
      setHistory((prev) => [{ id, cmd: trimmed, out: `Error: ${msg}`, ok: false }, ...prev]);
    } finally {
      setRunning(false);
    }
  };

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange} label="Terminal" height="tall">
      {showContent ? (
      <VStack gap={3}>
        <Heading level={3}>Terminal</Heading>
        <Text type="supporting" color="secondary">
          {cwd}
        </Text>
        <HStack gap={2} align="end">
          <div style={{ flex: 1 }}>
            <TextInput
              label="Shell command"
              isLabelHidden
              placeholder="Run command…"
              value={cmd}
              onChange={setCmd}
              onEnter={() => void run()}
              hasAutoFocus
            />
          </div>
          <Button
            label="Run"
            variant="primary"
            size="md"
            icon={<Play size={14} />}
            isLoading={running}
            onClick={() => void run()}
          />
        </HStack>

        <VStack gap={2}>
          {history.map((item) => (
            <CodeBlock
              key={item.id}
              title={`$ ${item.cmd}`}
              code={item.out}
              language="bash"
              hasCopyButton
            />
          ))}
        </VStack>
      </VStack>
      ) : null}
    </BottomSheet>
  );
});

export const AddBotBottomSheet = memo(function AddBotBottomSheet({
  isOpen,
  onOpenChange,
  onAdded,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => Promise<void>;
}) {
  const showContent = useSheetMounted(isOpen);
  const showToast = useToast();
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [systemPrompt, setSystemPrompt] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setName("");
      setRole("");
      setSystemPrompt("");
    }
  }, [isOpen]);

  const submit = async () => {
    if (!name.trim()) return;
    setAdding(true);
    try {
      await api.addBot({
        name: name.trim(),
        role: role.trim() || "Hermes Bot",
        color: "#6366f1",
        description: "Hermes agent profile",
        systemPrompt: systemPrompt.trim(),
        contextMode: "rolling",
      });
      setName("");
      setRole("");
      setSystemPrompt("");
      await onAdded();
      onOpenChange(false);
      showToast({ body: "Added Hermes bot", type: "info" });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : "Could not add bot",
        type: "error",
      });
    } finally {
      setAdding(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      label="Add a Hermes bot"
      purpose="form"
      height="hug"
    >
      {showContent ? (
      <VStack gap={3}>
        <Heading level={3}>Add a Hermes bot</Heading>
        <TextInput
          label="Bot name"
          placeholder="e.g. Research"
          value={name}
          onChange={setName}
          hasAutoFocus
        />
        <TextInput
          label="Role"
          placeholder="Optional role description"
          value={role}
          onChange={setRole}
        />
        <VStack gap={1} align="stretch">
          <Text weight="semibold" style={{ fontSize: "13px" }}>
            Instructions
          </Text>
          <textarea
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            rows={3}
            placeholder="Standing instructions for this bot's dedicated chat…"
            style={{
              width: "100%",
              boxSizing: "border-box",
              borderRadius: "var(--radius-element)",
              border: "1px solid var(--color-border)",
              backgroundColor: "var(--color-background-surface)",
              color: "var(--color-text-primary)",
              fontFamily: "var(--font-family-body)",
              fontSize: "13px",
              lineHeight: 1.45,
              padding: "8px 10px",
              resize: "vertical",
            }}
          />
        </VStack>
        <HStack justify="end" gap={2}>
          <Button label="Cancel" variant="secondary" onClick={() => onOpenChange(false)} />
          <Button
            label="Add bot"
            variant="primary"
            isLoading={adding}
            isDisabled={!name.trim()}
            onClick={() => void submit()}
          />
        </HStack>
      </VStack>
      ) : null}
    </BottomSheet>
  );
});

export const ServerBottomSheet = memo(function ServerBottomSheet({
  isOpen,
  onOpenChange,
  onSaved,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const showContent = useSheetMounted(isOpen);
  const showToast = useToast();
  const [url, setUrl] = useState(getServerUrl());

  useEffect(() => {
    if (isOpen) setUrl(getServerUrl());
  }, [isOpen]);

  const save = () => {
    const trimmed = url.trim();
    if (trimmed) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          showToast({ body: "Bridge URL must start with http:// or https://", type: "error" });
          return;
        }
      } catch {
        showToast({ body: "Enter a valid http:// or https:// URL", type: "error" });
        return;
      }
    }
    if (trimmed && new URL(trimmed).origin !== window.location.origin) {
      showToast({ body: "Open the other bridge in its own window to pair.", type: "error" });
      return;
    }
    setServerUrl(trimmed);
    onSaved();
    onOpenChange(false);
    showToast({ body: "Reconnecting to Jord bridge", type: "info" });
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      label="Server connection"
      purpose="form"
      height="hug"
    >
      {showContent ? (
      <VStack gap={3}>
        <Heading level={3}>Bridge connection</Heading>
        <TextInput
          type="url"
          label="Jord Bridge URL"
          description="Leave empty to use the current host origin."
          value={url}
          onChange={setUrl}
          onEnter={save}
          hasAutoFocus
        />
        <HStack justify="end" gap={2}>
          <Button label="Disconnect" variant="secondary" onClick={async () => {
            const response = await fetch("/api/logout", {method:"POST"});
            if (response.ok || response.status === 401) window.location.reload();
          }} />
          <Button label="Save & reconnect" variant="primary" onClick={save} />
        </HStack>
      </VStack>
      ) : null}
    </BottomSheet>
  );
});
