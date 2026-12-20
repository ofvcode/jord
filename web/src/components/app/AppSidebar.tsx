import { extensions } from "../../extensions";
import { memo, type Dispatch, type SetStateAction } from "react";
import { Text } from "@astryxdesign/core/Text";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  Gauge,
  Layers,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  PenSquare,
  Search,
  Server,
  Settings,
  X,
} from "lucide-react";
import { nativeBridge } from "../../native";
import { BotAvatar } from "../BotAvatar";
import { RenameRow } from "../ChatActions";
import { grokBotToProfile } from "../GrokBotView";
import { ChatProviderStack, ChatSourceBadge, RunElapsed } from "../chatParts";
import type { BotProfile, ChatSummary, GrokBotSummary } from "../../types";
import type { MobileTab } from "./appHelpers";
import { SidebarWakeupCountdown } from "./AppChrome";

export interface AppSidebarProps {
  isDesktop: boolean;
  navOpen: boolean;
  setNavOpen: Dispatch<SetStateAction<boolean>>;
  tab: MobileTab;
  setTab: Dispatch<SetStateAction<MobileTab>>;
  chatSearch: string;
  setChatSearch: Dispatch<SetStateAction<string>>;
  activeChatId: string | null;
  activeSession: ChatSummary | null;
  activeRoutineCount: number;
  isBotModeChat: boolean;
  activeGrokBotKey: string | null;
  setActiveGrokBotKey: Dispatch<SetStateAction<string | null>>;
  subagentsByParent: Map<string, ChatSummary[]>;
  expandedSubagents: Record<string, boolean>;
  setExpandedSubagents: Dispatch<SetStateAction<Record<string, boolean>>>;
  bots: BotProfile[];
  botChatByBotId: Map<string, ChatSummary>;
  currentBot: BotProfile | null;
  grokBots: GrokBotSummary[];
  grokBotsOpen: boolean;
  setGrokBotsOpen: Dispatch<SetStateAction<boolean>>;
  groupedChats: Array<{ label: string; items: ChatSummary[] }>;
  waitingChatIds: Set<string>;
  unreadChatIds: Set<string>;
  renamingChatId: string | null;
  setRenamingChatId: Dispatch<SetStateAction<string | null>>;
  chatMenu: { chatId: string; x: number; y: number } | null;
  setChatMenu: Dispatch<SetStateAction<{ chatId: string; x: number; y: number } | null>>;
  connectionError: string | null;
  setCmdkOpen: Dispatch<SetStateAction<boolean>>;
  openControls: () => void;
  openServer: () => void;
  refreshRoutines: () => Promise<void>;
  refreshBots: () => Promise<void>;
  handleNewChat: () => Promise<void>;
  handleSelectBot: (bot: BotProfile) => void;
  handleSelectChat: (id: string) => Promise<void>;
  requestDeleteChat: (chat: ChatSummary) => void;
  saveChatTitle: (chat: ChatSummary, title: string) => Promise<void>;
  formatChatTime: (ts?: number) => string;
}

export const AppSidebar = memo(function AppSidebar({
  isDesktop,
  navOpen,
  setNavOpen,
  tab,
  setTab,
  chatSearch,
  setChatSearch,
  activeChatId,
  activeSession,
  activeRoutineCount,
  isBotModeChat,
  activeGrokBotKey,
  setActiveGrokBotKey,
  subagentsByParent,
  expandedSubagents,
  setExpandedSubagents,
  bots,
  botChatByBotId,
  currentBot,
  grokBots,
  grokBotsOpen,
  setGrokBotsOpen,
  groupedChats,
  waitingChatIds,
  unreadChatIds,
  renamingChatId,
  setRenamingChatId,
  chatMenu,
  setChatMenu,
  connectionError,
  setCmdkOpen,
  openControls,
  openServer,
  refreshRoutines,
  refreshBots,
  handleNewChat,
  handleSelectBot,
  handleSelectChat,
  requestDeleteChat,
  saveChatTitle,
  formatChatTime,
}: AppSidebarProps) {
  const renderSubagentDrawer = (parentId: string) => {
    const rawKids = subagentsByParent.get(parentId);
    if (!rawKids || rawKids.length === 0) return null;
    const q = chatSearch.trim().toLowerCase();
    const matchingKids = q ? rawKids.filter((k) => k.title.toLowerCase().includes(q)) : rawKids;
    const kids = matchingKids.length > 0 ? matchingKids : rawKids;
    const hasActiveKid = kids.some((k) => k.id === activeChatId && tab === "chat" && !activeGrokBotKey);
    const hasRunningKid = kids.some((k) => k.isRunning);
    const explicit = expandedSubagents[parentId];
    const isOpen =
      explicit !== undefined ? explicit : hasActiveKid || hasRunningKid || Boolean(q && matchingKids.length > 0);

    return (
      <div className="jord-sub-drawer">
        <button
          type="button"
          className={`jord-sub-toggle${isOpen ? " is-open" : ""}${hasActiveKid ? " has-active" : ""}`}
          aria-expanded={isOpen}
          onClick={() =>
            setExpandedSubagents((prev) => ({
              ...prev,
              [parentId]: !isOpen,
            }))
          }
        >
          {isOpen ? (
            <ChevronDown size={12} className="jord-sub-chev" />
          ) : (
            <ChevronRight size={12} className="jord-sub-chev" />
          )}
          <span className={`jord-sub-toggle-label${hasRunningKid ? " jord-title-shimmer" : ""}`}>
            {kids.length} {kids.length === 1 ? "subagent" : "subagents"}
          </span>
        </button>
        {isOpen ? (
          <div className="jord-sub-list">
            {kids.map((sub) => {
              const subSelected = sub.id === activeChatId && tab === "chat" && !activeGrokBotKey;
              return (
                <button
                  key={sub.id}
                  type="button"
                  className={`jord-sub-row${subSelected ? " is-active" : ""}`}
                  title={sub.title}
                  onClick={() => {
                    setNavOpen(false);
                    void handleSelectChat(sub.id);
                  }}
                >
                  <CornerDownRight size={12} className="jord-sub-branch" aria-hidden="true" />
                  <span className={`jord-drawer-row-title${sub.isRunning ? " jord-title-shimmer" : ""}`}>{sub.title}</span>
                  <ChatProviderStack models={sub.modelsUsed} />
                  {sub.isRunning ? (
                    <RunElapsed id={sub.id} startedAt={sub.runStartedAt} />
                  ) : (
                    <span className="jord-drawer-row-meta">
                      {formatChatTime(sub.lastActivityAt)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  };

  const navPanel =
    isDesktop || navOpen ? (
      <div className="jord-drawer-split">
        {/* Left vertical icon rail */}
        <aside className="jord-drawer-rail" aria-label="App sections">
          <button
            type="button"
            className="jord-rail-brand"
            aria-label="Open Jord controls"
            onClick={() => {
              setNavOpen(false);
              openControls();
            }}
          >
            <img
              src="/apple-touch-icon.png?v=2"
              alt="Jord"
              width={30}
              height={30}
            />
          </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Chat"
            aria-current={tab === "chat" ? "page" : undefined}
            onClick={() => {
              setTab("chat");
              setNavOpen(false);
            }}
          >
            <MessageSquare size={18} strokeWidth={tab === "chat" ? 2.2 : 1.8} />
          </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Live Screen"
            aria-current={tab === "screen" ? "page" : undefined}
            onClick={() => {
              setTab("screen");
              setNavOpen(false);
            }}
          >
            <Monitor size={18} strokeWidth={tab === "screen" ? 2.2 : 1.8} />
          </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Routines"
            aria-current={tab === "routines" ? "page" : undefined}
            onClick={() => {
              void refreshRoutines();
              setTab("routines");
              setNavOpen(false);
            }}
          >
            <Clock size={18} strokeWidth={tab === "routines" ? 2.2 : 1.8} />
            {activeRoutineCount > 0 ? <span className="jord-rail-dot" aria-hidden="true" /> : null}
          </button>

          {extensions.panels.map(({ id, title, Icon }) => (
            <button
              key={id}
              type="button"
              className="jord-rail-btn"
              aria-label={title}
              aria-current={tab === id ? "page" : undefined}
              onClick={() => {
                setTab(id);
                setNavOpen(false);
              }}
            >
              <Icon size={18} strokeWidth={tab === id ? 2.2 : 1.8} />
            </button>
          ))}

            <button
              type="button"
              className="jord-rail-btn"
              aria-label="Usage"
              aria-current={tab === "usage" ? "page" : undefined}
              onClick={() => {
                setTab("usage");
                setNavOpen(false);
              }}
            >
              <Gauge size={18} strokeWidth={tab === "usage" ? 2.2 : 1.8} />
            </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Hub"
            aria-current={tab === "hub" ? "page" : undefined}
            onClick={() => {
              void refreshBots();
              setTab("hub");
              setNavOpen(false);
            }}
          >
            <Layers size={18} strokeWidth={tab === "hub" ? 2.2 : 1.8} />
          </button>

          <div className="jord-rail-spacer" />

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Jord controls"
            onClick={() => {
              setNavOpen(false);
              openControls();
            }}
          >
            <Settings size={17} strokeWidth={1.8} />
          </button>

          <button
            type="button"
            className="jord-rail-btn"
            aria-label="Server connection"
            onClick={() => {
              setNavOpen(false);
              openServer();
            }}
          >
            <Server size={17} strokeWidth={1.8} />
            <span
              className={`jord-rail-status${connectionError ? " is-offline" : ""}`}
              aria-hidden="true"
            />
          </button>
        </aside>

        {/* Right pane: Option 3 pill search + compose row, plus grouped chats */}
        <div className="jord-drawer-main">
          <div className="jord-drawer-topbar">
            <div className="jord-drawer-search">
              <Search size={14} className="jord-drawer-search-icon" />
              <input
                type="search"
                aria-label="Search chats"
                placeholder="Search"
                value={chatSearch}
                onChange={(e) => setChatSearch(e.target.value)}
              />
              {chatSearch ? (
                <button
                  type="button"
                  className="jord-drawer-search-clear"
                  aria-label="Clear search"
                  onClick={() => setChatSearch("")}
                >
                  <X size={13} />
                </button>
              ) : isDesktop ? (
                <button
                  type="button"
                  className="jord-drawer-cmdk-hint"
                  title="Open Command Palette (Ctrl+K)"
                  aria-label="Open Command Palette"
                  onClick={() => setCmdkOpen(true)}
                >
                  ⌘K
                </button>
              ) : null}
            </div>

            <button
              type="button"
              className="jord-drawer-compose"
              aria-label="New chat"
              onClick={() => {
                setNavOpen(false);
                void handleNewChat();
              }}
            >
              <PenSquare size={15} />
            </button>
          </div>

          <div className="jord-drawer-scroll">
            {bots.length > 0 && !chatSearch.trim() ? (
              <div className="jord-drawer-section">
                <div className="jord-drawer-sec-label">Bots</div>
                {bots.map((bot) => {
                  const isSelected =
                    isBotModeChat &&
                    bot.id === (activeSession?.botId || currentBot?.id || "jord") &&
                    tab === "chat" &&
                    !activeGrokBotKey;
                  const botChatSummary = botChatByBotId.get(bot.id);
                  const botRunning = Boolean(botChatSummary?.isRunning);
                  return (
                    <div key={bot.id} className="jord-drawer-thread-group">
                      <button
                        type="button"
                        className={`jord-drawer-row${isSelected ? " is-active" : ""}`}
                        onClick={() => {
                          setNavOpen(false);
                          void handleSelectBot(bot);
                        }}
                      >
                        <span className="jord-drawer-avatar">
                          <BotAvatar bot={bot} size={22} still={!botRunning} />
                        </span>
                        <span className={`jord-drawer-row-title${botRunning ? " jord-title-shimmer" : ""}`}>{bot.name}</span>
                        {botChatSummary && waitingChatIds.has(botChatSummary.id) ? (
                          <span className="jord-drawer-waiting" title="Waiting on you" aria-label="Waiting on you">?</span>
                        ) : botRunning ? (
                          <RunElapsed id={botChatSummary?.id || `bot-${bot.id}`} startedAt={botChatSummary?.runStartedAt} />
                        ) : (
                          <span className="jord-drawer-row-meta">
                            @{bot.handle || bot.id}
                          </span>
                        )}
                      </button>
                      {botChatSummary ? renderSubagentDrawer(botChatSummary.id) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {grokBots.length > 0 && !chatSearch.trim() ? (
              <div className="jord-drawer-section">
                <button
                  type="button"
                  className="jord-drawer-sec-toggle"
                  onClick={() => setGrokBotsOpen((v) => !v)}
                >
                  <span className="jord-drawer-sec-toggle-left">
                    {grokBotsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span className={grokBots.some((g) => g.working) ? "jord-title-shimmer" : undefined}>Grok Bots</span>
                    <span className="jord-drawer-sec-count">{grokBots.length}</span>
                  </span>
                  {grokBots.some((g) => g.working) ? null : grokBots.some((g) => g.unread) ? (
                    <span className="jord-drawer-unread-dot" aria-label="Unread Grok Bot activity" />
                  ) : null}
                </button>
                {grokBotsOpen ? (
                  <div className="jord-grok-sidebar-list">
                    {grokBots.map((gb) => {
                      const isSelected = tab === "chat" && activeGrokBotKey === gb.key;
                      const prof = grokBotToProfile(gb);
                      return (
                        <button
                          key={gb.key}
                          type="button"
                          className={`jord-drawer-row${isSelected ? " is-active" : ""}`}
                          onClick={() => {
                            nativeBridge.haptic("selection");
                            setNavOpen(false);
                            setActiveGrokBotKey(gb.key);
                            setTab("chat");
                          }}
                        >
                          <span className="jord-drawer-avatar">
                            <BotAvatar bot={prof} size={22} still />
                          </span>
                          <span className={`jord-drawer-row-title${gb.working ? " jord-title-shimmer" : ""}`}>{gb.displayName || gb.name}</span>
                          {gb.working ? (
                            <RunElapsed id={`grok-${gb.key}`} />
                          ) : gb.unread ? (
                            <span className="jord-drawer-unread-dot" aria-label="Unread" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}

            {groupedChats.length === 0 ? (
              <Text
                type="supporting"
                color="secondary"
                style={{ padding: "12px 10px", fontSize: "12.5px" }}
              >
                {chatSearch ? "No matching chats" : "No recent chats"}
              </Text>
            ) : (
              groupedChats.map((group) => (
                <div key={group.label} className="jord-drawer-section">
                  <div className="jord-drawer-sec-label">{group.label}</div>
                  {group.items.map((chat) => {
                    const isSelected = chat.id === activeChatId && tab === "chat" && !activeGrokBotKey;
                    if (renamingChatId === chat.id) {
                      return (
                        <div key={chat.id} className="jord-drawer-thread-group">
                          <RenameRow
                            initial={chat.title}
                            onSave={(t) => void saveChatTitle(chat, t)}
                            onCancel={() => setRenamingChatId(null)}
                          />
                        </div>
                      );
                    }
                    const menuOpen = chatMenu?.chatId === chat.id;
                    return (
                      <div key={chat.id} className="jord-drawer-thread-group">
                        <div className={`jord-drawer-row-wrap${menuOpen ? " is-menu-open" : ""}`}>
                          <button
                            type="button"
                            className={`jord-drawer-row${isSelected ? " is-active" : ""}`}
                            onClick={() => {
                              setNavOpen(false);
                              void handleSelectChat(chat.id);
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setChatMenu({ chatId: chat.id, x: e.clientX, y: e.clientY });
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Delete") {
                                e.preventDefault();
                                requestDeleteChat(chat);
                              } else if (e.key === "F2") {
                                e.preventDefault();
                                setRenamingChatId(chat.id);
                              }
                            }}
                          >
                            {unreadChatIds.has(chat.id) && !chat.isRunning ? (
                              <span
                                className="jord-drawer-unread-dot is-chat"
                                title="Finished in background"
                                aria-label="New reply"
                              />
                            ) : null}
                            <span className="jord-drawer-row-main">
                              <span className={`jord-drawer-row-title${chat.isRunning ? " jord-title-shimmer" : ""}`}>
                                {chat.title}
                              </span>
                              {chat.isRunning && chat.liveStatus ? (
                                <span className="jord-drawer-row-sub is-live">{chat.liveStatus}</span>
                              ) : chat.title === "New chat" && chat.preview ? (
                                <span className="jord-drawer-row-sub">{chat.preview}</span>
                              ) : null}
                            </span>
                            <ChatSourceBadge source={chat.source} />
                            <ChatProviderStack models={chat.modelsUsed} max={1} />
                            {waitingChatIds.has(chat.id) ? (
                              <span className="jord-drawer-waiting" title="Waiting on you" aria-label="Waiting on you">?</span>
                            ) : chat.isRunning ? (
                              <RunElapsed id={chat.id} startedAt={chat.runStartedAt} />
                            ) : chat.nextWakeup ? (
                              <SidebarWakeupCountdown
                                wakeup={chat.nextWakeup}
                                count={chat.wakeupCount || 1}
                              />
                            ) : (
                              <span className="jord-drawer-row-meta">
                                {formatChatTime(chat.lastActivityAt)}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            className="jord-drawer-row-more"
                            aria-label={`More actions for ${chat.title}`}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            onClick={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setChatMenu(menuOpen ? null : { chatId: chat.id, x: r.left, y: r.bottom + 4 });
                            }}
                          >
                            <MoreHorizontal size={15} />
                          </button>
                        </div>
                        {renderSubagentDrawer(chat.id)}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    ) : null;

  return navPanel;
});
