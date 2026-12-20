import { memo, useMemo, type Dispatch, type SetStateAction } from "react";
import { HStack } from "@astryxdesign/core/HStack";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Text } from "@astryxdesign/core/Text";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { VStack } from "@astryxdesign/core/VStack";
import { ChevronDown, Columns2, CornerDownRight, Menu, PenSquare } from "lucide-react";
import type { InboxItem } from "../../api";
import { nativeBridge } from "../../native";
import { AgentAtWork, BotAvatar } from "../BotAvatar";
import { CompressionStatus, type CompressionState } from "../CompressionStatus";
import { grokBotToProfile, type GrokLiveStatusInfo } from "../GrokBotView";
import { InboxTray } from "../InboxTray";
import type { MascotMode } from "../JordMascot";
import type { BotProfile, ChatSummary, GrokBotSummary } from "../../types";
import type { MobileTab } from "./appHelpers";
import { MobileTopbarTelemetry } from "./AppChrome";

export interface AppTopbarProps {
  isDesktop: boolean;
  tab: MobileTab;
  setTab: Dispatch<SetStateAction<MobileTab>>;
  setNavOpen: Dispatch<SetStateAction<boolean>>;
  activeChatId: string | null;
  activeSession: ChatSummary | null;
  activeParentChat: ChatSummary | null;
  activeGrokBot: GrokBotSummary | null;
  activeGrokBotKey: string | null;
  setActiveGrokBotKey: Dispatch<SetStateAction<string | null>>;
  grokBots: GrokBotSummary[];
  grokLiveStatus: GrokLiveStatusInfo;
  handleGrokOpenControls: () => void;
  headerName: string;
  isBotModeChat: boolean;
  chats: ChatSummary[];
  bots: BotProfile[];
  currentBot: BotProfile | null;
  defaultModel: string;
  mascotMode: MascotMode;
  liveStatus: string | null;
  compression: CompressionState | null;
  connectionError: string | null;
  openControls: () => void;
  trayItems: InboxItem[];
  approvalsToInbox: boolean;
  handleInboxRespond: (item: InboxItem, result: Record<string, unknown>) => void;
  handleInboxOpen: (item: InboxItem) => void;
  handleInboxTakeOver: (item: InboxItem) => Promise<void>;
  handleToggleApprovals: (next: boolean) => void;
  splitScreen: boolean;
  handleToggleSplitScreen: () => void;
  handleNewChat: () => Promise<void>;
  handleSelectChat: (id: string) => Promise<void>;
}

export const AppTopbar = memo(function AppTopbar({
  isDesktop,
  tab,
  setTab,
  setNavOpen,
  activeChatId,
  activeSession,
  activeParentChat,
  activeGrokBot,
  activeGrokBotKey,
  setActiveGrokBotKey,
  grokBots,
  grokLiveStatus,
  handleGrokOpenControls,
  headerName,
  isBotModeChat,
  chats,
  bots,
  currentBot,
  defaultModel,
  mascotMode,
  liveStatus,
  compression,
  connectionError,
  openControls,
  trayItems,
  approvalsToInbox,
  handleInboxRespond,
  handleInboxOpen,
  handleInboxTakeOver,
  handleToggleApprovals,
  splitScreen,
  handleToggleSplitScreen,
  handleNewChat,
  handleSelectChat,
}: AppTopbarProps) {
  const bgWorkers = useMemo(() => {
    type BgWorker = {
      id: string;
      label: string;
      bot: BotProfile;
      model: string;
      onClick: () => void;
    };
    const list: BgWorker[] = [];
    for (const gb of grokBots) {
      if (!gb.working) continue;
      if (tab === "chat" && activeGrokBotKey === gb.key) continue;
      const prof = grokBotToProfile(gb);
      const gbStatus =
        (gb.liveStatus && gb.liveStatus.trim()) ||
        (gb.preview && gb.preview.trim().length > 0 && gb.preview.trim().length <= 44
          ? gb.preview.trim()
          : "Working");
      list.push({
        id: `gb-${gb.key}`,
        label: `${prof.name} · ${gbStatus}`,
        bot: prof,
        model: "grok",
        onClick: () => {
          nativeBridge.haptic("selection");
          setActiveGrokBotKey(gb.key);
          setTab("chat");
        },
      });
    }
    for (const c of chats) {
      if (!c.isRunning) continue;
      if (tab === "chat" && !activeGrokBotKey && c.id === activeChatId) continue;
      const matchedBot =
        bots.find((b) => b.id === c.botId) ||
        bots.find((b) => b.id === "jord") ||
        bots[0] || {
          id: "jord",
          name: "Jord",
          role: "",
          status: "ready",
          engine: "hermes",
          color: "#3B82F6",
          description: "",
        };
      const statusText = c.liveStatus?.trim();
      const hasDistinctTitle = Boolean(c.title && c.title !== matchedBot.name);
      const workerLabel = statusText
        ? hasDistinctTitle
          ? `${matchedBot.name} · ${statusText} (${c.title})`
          : `${matchedBot.name} · ${statusText}`
        : `${matchedBot.name} working${hasDistinctTitle ? ` · ${c.title}` : ""}`;
      list.push({
        id: `chat-${c.id}`,
        label: workerLabel,
        bot: matchedBot,
        model: c.model || defaultModel,
        onClick: () => {
          void handleSelectChat(c.id);
        },
      });
    }
    return list;
  }, [grokBots, chats, bots, tab, activeGrokBotKey, activeChatId, defaultModel, handleSelectChat]);

  return (
      <header className="jord-topbar">
        {isDesktop ? (
          <span className="jord-topbar-spacer" />
        ) : (
          <IconButton
            label="Open chats and navigation"
            variant="ghost"
            size="md"
            icon={<Menu size={20} />}
            onClick={() => setNavOpen(true)}
          />
        )}

        <div className="jord-topbar-center">
        {tab === "chat" && activeGrokBot ? (() => {
          const activeGb = activeGrokBot;
          const activeGbProfile = grokBotToProfile(activeGb);
          const isGrokWorking =
            (grokLiveStatus.botKey === activeGb.key && grokLiveStatus.working) ||
            Boolean(activeGb.working);
          const grokTopStatus =
            grokLiveStatus.botKey === activeGb.key && grokLiveStatus.working
              ? grokLiveStatus.status || "Working…"
              : activeGb.working
                ? "Working…"
                : "";
          return (
            <button
              type="button"
              className="jord-identity-trigger"
              aria-label={`Open ${activeGbProfile.name} settings and avatar`}
              onClick={handleGrokOpenControls}
            >
              <BotAvatar
                bot={activeGbProfile}
                mode={isGrokWorking ? "thinking" : "idle"}
                still={!isGrokWorking}
                size={36}
              />
              <VStack gap={0} align="start" style={{ minWidth: 0 }}>
                <HStack gap={1} align="center">
                  <Text
                    weight="semibold"
                    style={{
                      fontSize: "15.5px",
                      letterSpacing: "-0.01em",
                      lineHeight: 1.15,
                    }}
                  >
                    {activeGbProfile.name}
                  </Text>
                  <ChevronDown size={13} style={{ flexShrink: 0, opacity: 0.45 }} />
                </HStack>
                {grokTopStatus ? (
                  <span
                    className="jord-status-shimmer"
                    style={{
                      fontSize: "11px",
                      lineHeight: 1.2,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      maxWidth: "220px",
                      display: "block",
                    }}
                  >
                    {grokTopStatus}
                  </span>
                ) : (
                  <span
                    style={{
                      fontSize: "11px",
                      lineHeight: 1.2,
                      color: "var(--color-text-secondary)",
                    }}
                  >
                    {activeGbProfile.role || "Grok Bot"}
                  </span>
                )}
              </VStack>
            </button>
          );
        })() : (
        <div className="jord-identity-wrap">
        <button
          type="button"
          className="jord-identity-trigger"
          aria-label="Open Jord controls"
          onClick={openControls}
        >
          <span className={compression?.state === "running" ? "jord-mascot-press" : "jord-mascot-plain"}>
            <BotAvatar bot={currentBot} mode={mascotMode} still={mascotMode === "idle"} size={36} />
          </span>
          <VStack gap={0} align="start" style={{ minWidth: 0 }}>
            <HStack gap={1} align="center">
              <Text
                weight="semibold"
                style={{
                  fontSize: "15.5px",
                  letterSpacing: "-0.01em",
                  lineHeight: 1.15,
                }}
              >
                {headerName}
              </Text>
              <ChevronDown size={13} style={{ flexShrink: 0, opacity: 0.45 }} />
            </HStack>
            {compression && tab === "chat" && !activeGrokBotKey ? (
              <CompressionStatus state={compression} />
            ) : liveStatus ? (
              <span
                className={
                  connectionError ? "jord-status-offline" : "jord-status-shimmer"
                }
                style={{
                  fontSize: "11px",
                  lineHeight: 1.2,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  maxWidth: isDesktop ? "280px" : "210px",
                  display: "block",
                }}
              >
                {liveStatus}
              </span>
            ) : activeSession?.isSubagent && tab === "chat" && !activeParentChat ? (
              <span className="jord-topbar-sub-parent" title="Subagent session">
                <CornerDownRight size={10} style={{ flexShrink: 0, opacity: 0.7 }} />
                <span>Subagent</span>
              </span>
            ) : isBotModeChat && tab === "chat" ? (
              <span
                style={{
                  fontSize: "11px",
                  lineHeight: 1.2,
                  color: "var(--color-text-secondary)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  maxWidth: isDesktop ? "280px" : "210px",
                  display: "block",
                }}
              >
                Bot Chat · @{currentBot?.handle || currentBot?.id || "hermes"}
              </span>
            ) : !isDesktop && tab === "chat" && !(activeSession?.isSubagent && activeParentChat) ? (
              <MobileTopbarTelemetry
                usedTokens={activeSession?.usedTokens}
                contextWindow={activeSession?.contextWindow}
              />
            ) : null}
          </VStack>
        </button>
        {activeSession?.isSubagent && tab === "chat" && activeParentChat && !compression && !liveStatus ? (
          <button
            type="button"
            className="jord-topbar-sub-parent jord-topbar-sub-parent-btn"
            title={`Back to ${activeParentChat.title}`}
            onClick={() => void handleSelectChat(activeParentChat.id)}
          >
            <CornerDownRight size={10} style={{ flexShrink: 0, opacity: 0.7 }} />
            <span>{activeParentChat.title}</span>
          </button>
        ) : null}
        </div>
        )}

        {bgWorkers.length > 0 ? (() => {
          const visible = bgWorkers.slice(0, 4);
          const extra = bgWorkers.length - visible.length;
          return (
            <div className="jord-topbar-coworkers" aria-label="Other agents working">
              <span className="jord-topbar-coworkers-sep" aria-hidden="true" />
              {visible.map((w) => (
                <Tooltip key={w.id} content={w.label} placement="below">
                  <button
                    type="button"
                    className="jord-topbar-coworker-btn"
                    aria-label={w.label}
                    onClick={w.onClick}
                  >
                    <AgentAtWork bot={w.bot} model={w.model} size={24} working />
                  </button>
                </Tooltip>
              ))}
              {extra > 0 ? (
                <span className="jord-topbar-coworkers-more">+{extra}</span>
              ) : null}
            </div>
          );
        })() : null}
        <InboxTray
          items={trayItems}
          approvalsToInbox={approvalsToInbox}
          onRespond={handleInboxRespond}
          onOpen={handleInboxOpen}
          onTakeOver={handleInboxTakeOver}
          onToggleApprovals={handleToggleApprovals}
        />
        </div>

        <HStack gap={1} align="center" style={{ flexShrink: 0 }}>
          {isDesktop && tab === "chat" ? (
            <Tooltip content={splitScreen ? "Close split screen" : "Split screen (Chat + Live Screen)"} placement="below">
              <IconButton
                label={splitScreen ? "Close split screen" : "Open split screen"}
                variant={splitScreen ? "secondary" : "ghost"}
                size="md"
                icon={<Columns2 size={17} />}
                onClick={handleToggleSplitScreen}
              />
            </Tooltip>
          ) : null}
          <IconButton
            label="New chat"
            variant="ghost"
            size="md"
            icon={<PenSquare size={18} />}
            onClick={() => void handleNewChat()}
          />
        </HStack>
      </header>
  );
});
