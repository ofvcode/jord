import { memo, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from "react";
import { MobileNav } from "@astryxdesign/core/MobileNav";
import { ChatRowMenu, DeleteChatDialog, UndoToast, type ChatAction } from "../ChatActions";
import { CommandPalette } from "../CommandPalette";
import { GrokBotControlSheet } from "../GrokBotView";
import {
  AddBotBottomSheet,
  ControlBottomSheet,
  FilesBottomSheet,
  ServerBottomSheet,
  TerminalBottomSheet,
} from "../Sheets";
import type { ThemeMode } from "@astryxdesign/core/theme";
import type { AstryxThemeId } from "../../themes";
import type { BotProfile, ChatSummary, GrokBotSummary, ModelOption } from "../../types";
import type { MobileTab } from "./appHelpers";

export interface AppOverlaysProps {
  isDesktop: boolean;
  tab: MobileTab;
  setTab: Dispatch<SetStateAction<MobileTab>>;
  navOpen: boolean;
  setNavOpen: Dispatch<SetStateAction<boolean>>;
  mobileNavRef: RefObject<HTMLDialogElement | null>;
  navPanel: ReactNode;
  chats: ChatSummary[];
  activeChatId: string | null;
  activeSession: ChatSummary | null;
  unreadChatIds: Set<string>;
  models: ModelOption[];
  defaultModel: string;
  defaultReasoning: string;
  defaultReasoningOptions: string[];
  currentBot: BotProfile | null;
  activeGrokBot: GrokBotSummary | null;
  setActiveGrokBotKey: Dispatch<SetStateAction<string | null>>;
  splitScreen: boolean;
  setSplitScreen: Dispatch<SetStateAction<boolean>>;
  themeId: AstryxThemeId;
  mode: ThemeMode;
  onChangeTheme: (id: AstryxThemeId) => void;
  onChangeMode: (m: ThemeMode) => void;
  cmdkOpen: boolean;
  setCmdkOpen: Dispatch<SetStateAction<boolean>>;
  controlsOpen: boolean;
  setControlsOpen: Dispatch<SetStateAction<boolean>>;
  grokControlsOpen: boolean;
  setGrokControlsOpen: Dispatch<SetStateAction<boolean>>;
  filesOpen: boolean;
  setFilesOpen: Dispatch<SetStateAction<boolean>>;
  terminalOpen: boolean;
  setTerminalOpen: Dispatch<SetStateAction<boolean>>;
  addBotOpen: boolean;
  setAddBotOpen: Dispatch<SetStateAction<boolean>>;
  serverOpen: boolean;
  setServerOpen: Dispatch<SetStateAction<boolean>>;
  chatMenu: { chatId: string; x: number; y: number } | null;
  confirmDeleteChat: ChatSummary | null;
  setConfirmDeleteChat: Dispatch<SetStateAction<ChatSummary | null>>;
  pendingRemoval: { chat: ChatSummary; kind: "delete" | "archive"; key: number } | null;
  undoMs: number;
  handleCloseChatMenu: () => void;
  handleChatAction: (chat: ChatSummary, action: ChatAction) => Promise<void>;
  handleCancelDelete: () => void;
  startChatRemoval: (chat: ChatSummary, kind: "delete" | "archive") => void;
  undoChatRemoval: () => void;
  handleSelectChat: (id: string) => Promise<void>;
  handleSelectModel: (modelId: string, setAsDefault: boolean) => Promise<void>;
  handleSelectReasoning: (effort: string, setAsDefault?: boolean) => Promise<void>;
  handleNewChat: () => Promise<void>;
  handleToggleSplitScreen: () => void;
  refreshRoutines: () => Promise<void>;
  refreshBots: () => Promise<void>;
  openFiles: () => void;
  openTerminal: () => void;
  openControls: () => void;
  openServer: () => void;
  handleBotUpdated: (updated: BotProfile) => void;
  handleCompactBot: (botId: string) => Promise<void>;
  handleResetBot: (botId: string) => Promise<void>;
  handleGrokUpdated: (updated: GrokBotSummary) => void;
  handleGrokOpenScreen: () => void;
  handleBootstrap: () => void;
}

export const AppTopOverlays = memo(function AppTopOverlays({
  chats,
  chatMenu,
  confirmDeleteChat,
  setConfirmDeleteChat,
  pendingRemoval,
  undoMs: UNDO_MS,
  handleCloseChatMenu,
  handleChatAction,
  handleCancelDelete,
  startChatRemoval,
  undoChatRemoval,
}: Pick<
  AppOverlaysProps,
  | "chats"
  | "chatMenu"
  | "confirmDeleteChat"
  | "setConfirmDeleteChat"
  | "pendingRemoval"
  | "undoMs"
  | "handleCloseChatMenu"
  | "handleChatAction"
  | "handleCancelDelete"
  | "startChatRemoval"
  | "undoChatRemoval"
>) {
  return (
    <>
      {chatMenu ? (() => {
        const menuChat = chats.find((c) => c.id === chatMenu.chatId);
        return menuChat ? (
          <ChatRowMenu
            x={chatMenu.x}
            y={chatMenu.y}
            pinned={Boolean(menuChat.pinned)}
            running={Boolean(menuChat.isRunning)}
            onClose={handleCloseChatMenu}
            onPick={(a) => void handleChatAction(menuChat, a)}
          />
        ) : null;
      })() : null}
      {confirmDeleteChat ? (
        <DeleteChatDialog
          title={confirmDeleteChat.title}
          undoSeconds={UNDO_MS / 1000}
          onCancel={handleCancelDelete}
          onConfirm={() => {
            const c = confirmDeleteChat;
            setConfirmDeleteChat(null);
            startChatRemoval(c, "delete");
          }}
        />
      ) : null}
      {pendingRemoval ? (
        <UndoToast
          key={pendingRemoval.key}
          label={pendingRemoval.kind === "delete" ? "Chat deleted" : "Chat archived"}
          icon={pendingRemoval.kind}
          durationMs={UNDO_MS}
          onUndo={undoChatRemoval}
        />
      ) : null}
    </>
  );
});

export const AppBottomOverlays = memo(function AppBottomOverlays({
  isDesktop,
  setTab,
  navOpen,
  setNavOpen,
  mobileNavRef,
  navPanel,
  chats,
  activeChatId,
  activeSession,
  unreadChatIds,
  models,
  defaultModel,
  defaultReasoning,
  defaultReasoningOptions,
  currentBot,
  activeGrokBot,
  setActiveGrokBotKey,
  splitScreen,
  setSplitScreen,
  themeId,
  mode,
  onChangeTheme,
  onChangeMode,
  cmdkOpen,
  setCmdkOpen,
  controlsOpen,
  setControlsOpen,
  grokControlsOpen,
  setGrokControlsOpen,
  filesOpen,
  setFilesOpen,
  terminalOpen,
  setTerminalOpen,
  addBotOpen,
  setAddBotOpen,
  serverOpen,
  setServerOpen,
  handleSelectChat,
  handleSelectModel,
  handleSelectReasoning,
  handleNewChat,
  handleToggleSplitScreen,
  refreshRoutines,
  refreshBots,
  openFiles,
  openTerminal,
  openControls,
  openServer,
  handleBotUpdated,
  handleCompactBot,
  handleResetBot,
  handleGrokUpdated,
  handleGrokOpenScreen,
  handleBootstrap,
}: Omit<
  AppOverlaysProps,
  | "tab"
  | "chatMenu"
  | "confirmDeleteChat"
  | "setConfirmDeleteChat"
  | "pendingRemoval"
  | "undoMs"
  | "handleCloseChatMenu"
  | "handleChatAction"
  | "handleCancelDelete"
  | "startChatRemoval"
  | "undoChatRemoval"
>) {
  return (
    <>
      <CommandPalette
        isOpen={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        chats={chats}
        activeChatId={activeChatId}
        unreadChatIds={unreadChatIds}
        models={models}
        activeModel={activeSession?.model || defaultModel}
        isDesktop={isDesktop}
        splitScreen={splitScreen}
        isDarkMode={mode !== "light"}
        onSelectChat={(id) => void handleSelectChat(id)}
        onSelectModel={(mid) => void handleSelectModel(mid, false)}
        onNewChat={() => void handleNewChat()}
        onNavigateTab={(t) => {
          setNavOpen(false);
          setActiveGrokBotKey(null);
          if (t === "screen") setSplitScreen(false);
          setTab(t);
          if (t === "routines") void refreshRoutines();
          if (t === "hub") void refreshBots();
        }}
        onToggleSplitScreen={handleToggleSplitScreen}
        onOpenFiles={openFiles}
        onOpenTerminal={openTerminal}
        onOpenControls={openControls}
        onToggleMode={() => onChangeMode(mode === "light" ? "dark" : "light")}
      />

      {/* Astryx MobileNav Slide-Out Drawer — Split Rail (Option 2) + Pill Search (Option 3) */}
      <MobileNav
        ref={mobileNavRef}
        isOpen={navOpen}
        onOpenChange={setNavOpen}
        label="Jord navigation"
        side="start"
      >
        {navOpen && !isDesktop ? navPanel : null}
      </MobileNav>

      {/* Native Astryx BottomSheets (stackable & swipe-to-dismiss) */}
      <GrokBotControlSheet
        isOpen={grokControlsOpen}
        onOpenChange={setGrokControlsOpen}
        bot={activeGrokBot}
        onUpdated={handleGrokUpdated}
        onOpenScreen={handleGrokOpenScreen}
      />

      <ControlBottomSheet
        isOpen={controlsOpen}
        onOpenChange={setControlsOpen}
        session={activeSession}
        models={models}
        defaultModel={defaultModel}
        defaultReasoning={defaultReasoning}
        defaultReasoningOptions={defaultReasoningOptions}
        bot={currentBot}
        onBotUpdated={handleBotUpdated}
        onCompactBot={handleCompactBot}
        onResetBot={handleResetBot}
        themeId={themeId}
        mode={mode}
        onChangeTheme={onChangeTheme}
        onChangeMode={onChangeMode}
        onSelectModel={handleSelectModel}
        onSelectReasoning={handleSelectReasoning}
        onOpenFiles={openFiles}
        onOpenTerminal={openTerminal}
        onOpenServer={openServer}
      />

      <FilesBottomSheet isOpen={filesOpen} onOpenChange={setFilesOpen} />
      <TerminalBottomSheet isOpen={terminalOpen} onOpenChange={setTerminalOpen} />
      <AddBotBottomSheet
        isOpen={addBotOpen}
        onOpenChange={setAddBotOpen}
        onAdded={refreshBots}
      />
      <ServerBottomSheet
        isOpen={serverOpen}
        onOpenChange={setServerOpen}
        onSaved={handleBootstrap}
      />
    </>
  );
});
