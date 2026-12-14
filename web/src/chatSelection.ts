import type { ChatSummary } from "./types";

type Chat = Pick<ChatSummary, "id" | "botId" | "isBotChat" | "isMain">;

// Keep browser tabs independent. The iOS app can recreate its web view on reload.
function storage(native: boolean): Storage {
  return native ? window.localStorage : window.sessionStorage;
}

function key(server: string): string {
  return "jord.open-chat.v1:" + server;
}

export function rememberChat(server: string, native: boolean, chat: Chat) {
  // A regular session can have the same botId. Only Bot Chat follows a bot across resets.
  const value = chat.isBotChat && chat.botId ? "bot:" + chat.botId : "session:" + chat.id;
  try {
    storage(native).setItem(key(server), value);
  } catch {
    // Storage may be unavailable in a restricted web view.
  }
}

export function initialChatId(
  server: string,
  native: boolean,
  { chats, mainSessionId }: { chats: Chat[]; mainSessionId: string | null },
): string | null {
  const botChat = (id: string) => chats.find((c) => c.isBotChat && c.botId === id);
  const url = new URL(window.location.href);
  const followUp = url.searchParams.has("attention") && botChat("jord");
  const linkedId = url.searchParams.get("chat");
  if (linkedId) {
    url.searchParams.delete("chat");
    window.history.replaceState(window.history.state, "", url);
  }
  if (followUp) return followUp.id;
  if (linkedId && chats.some((c) => c.id === linkedId)) return linkedId;

  try {
    const saved = storage(native).getItem(key(server));
    if (saved?.startsWith("bot:")) {
      const bot = botChat(saved.slice(4));
      if (bot) return bot.id;
    } else if (saved?.startsWith("session:")) {
      const id = saved.slice(8);
      if (chats.some((c) => c.id === id)) return id;
    }
  } catch {
    // Fall through to the normal first launch behavior.
  }
  return chats.find((c) => !c.isMain && !c.isBotChat)?.id || chats[0]?.id || mainSessionId || null;
}
