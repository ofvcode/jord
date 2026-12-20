import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { getEventsUrl, getServerUrl, onServerUrlChange, type InboxItem } from "../../api";
import { extensions } from "../../extensions";
import type { ChatSummary } from "../../types";
import { GROK_BOTS_ENABLED } from "../../extensions";

export interface UseAppEventsParams {
  refreshChats: () => Promise<unknown>;
  refreshGrokBots: () => Promise<void>;
  activeChatIdRef: MutableRefObject<string | null>;
  sseConnectedRef: MutableRefObject<boolean>;
  inboxPollRef: MutableRefObject<() => void>;
  setUnreadChatIds: Dispatch<SetStateAction<Set<string>>>;
  setChats: Dispatch<SetStateAction<ChatSummary[]>>;
  unreadChatIds: Set<string>;
  inboxItems: InboxItem[];
}

export function useAppEvents({
  refreshChats,
  refreshGrokBots,
  activeChatIdRef,
  sseConnectedRef,
  inboxPollRef,
  setUnreadChatIds,
  setChats,
  unreadChatIds,
  inboxItems,
}: UseAppEventsParams): void {
  // Unified real-time SSE event stream: pushes sidebar, inbox, quota, and status changes instantaneously
  useEffect(() => {
    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let chatsDebounce: number | null = null;
    let closed = false;

    const scheduleChatsRefresh = () => {
      if (chatsDebounce !== null) return;
      chatsDebounce = window.setTimeout(() => {
        chatsDebounce = null;
        if (!document.hidden) void refreshChats().catch(() => {});
      }, 140);
    };

    const connect = () => {
      if (closed || document.hidden || typeof EventSource === "undefined") return;
      if (es) {
        es.close();
        es = null;
      }
      try {
        es = new EventSource(getEventsUrl());
      } catch {
        sseConnectedRef.current = false;
        return;
      }
      es.onopen = () => {
        sseConnectedRef.current = true;
      };
      es.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type?: string; sessionId?: string; event?: string; text?: string };
          if (msg.type === "chats") {
            if (msg.event === "done" && msg.sessionId && msg.sessionId !== activeChatIdRef.current) {
              setUnreadChatIds((prev) => {
                if (prev.has(msg.sessionId!)) return prev;
                const next = new Set(prev);
                next.add(msg.sessionId!);
                return next;
              });
            }
            scheduleChatsRefresh();
          } else if (msg.type === "status" && msg.sessionId) {
            setChats((prev) => {
              let changed = false;
              const next = prev.map((c) => {
                if (c.id !== msg.sessionId) return c;
                if (c.liveStatus === (msg.text || null) && c.isRunning) return c;
                changed = true;
                return { ...c, isRunning: true, liveStatus: msg.text || null };
              });
              return changed ? next : prev;
            });
          } else if (msg.type === "inbox") {
            inboxPollRef.current();
          } else if (msg.type === "quota") {
            window.dispatchEvent(new CustomEvent("jord:quota-updated"));
          } else if (msg.type === "grok") {
            if (GROK_BOTS_ENABLED) void refreshGrokBots();
          }
        } catch {
          /* ignore malformed event */
        }
      };
      es.onerror = () => {
        sseConnectedRef.current = false;
        if (es) {
          es.close();
          es = null;
        }
        if (!closed && !document.hidden && reconnectTimer === null) {
          reconnectTimer = window.setTimeout(() => {
            reconnectTimer = null;
            connect();
          }, 4000);
        }
      };
    };

    connect();
    const onVis = () => {
      if (document.hidden) {
        sseConnectedRef.current = false;
        if (es) {
          es.close();
          es = null;
        }
      } else {
        connect();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    const unsubUrl = onServerUrlChange(() => connect());
    return () => {
      closed = true;
      sseConnectedRef.current = false;
      document.removeEventListener("visibilitychange", onVis);
      unsubUrl();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (chatsDebounce !== null) window.clearTimeout(chatsDebounce);
      if (es) es.close();
    };
  }, [refreshChats, refreshGrokBots]);

  useEffect(() => {
    if (!GROK_BOTS_ENABLED) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshGrokBots();
    }, 10_000);
    return () => window.clearInterval(id);
  }, [refreshGrokBots]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshChats().catch(() => {});
    }, 30_000);
    return () => window.clearInterval(id);
  }, [refreshChats]);

  const prevDesktopBadgeRef = useRef<{ unread: number; inbox: number } | null>(null);

  useEffect(() => {
    if ("__JORD_SHELL__" in window) {
      document.title = `Jord · ${unreadChatIds.size} · ${inboxItems.length}`;
      return;
    }
    const nativeBridge = extensions.desktop;
    if (!nativeBridge?.isDesktop()) return;
    const total = unreadChatIds.size + inboxItems.length;
    nativeBridge.setUnreadBadge(total);
    const prev = prevDesktopBadgeRef.current;
    prevDesktopBadgeRef.current = { unread: unreadChatIds.size, inbox: inboxItems.length };
    if (!prev) return;
    const unfocused = document.hidden || !document.hasFocus();
    if (!unfocused) return;
    if (inboxItems.length > prev.inbox) {
      nativeBridge.notify({
        title: "Jord needs your approval",
        body: "A pending request is waiting in your inbox.",
        urgent: true,
      });
    } else if (unreadChatIds.size > prev.unread) {
      nativeBridge.notify({
        title: "Jord replied",
        body: "New response ready in Jord.",
        urgent: false,
      });
    }
  }, [unreadChatIds, inboxItems]);

  useEffect(() => {
    const nativeBridge = extensions.desktop;
    const shell = "__JORD_SHELL__" in window;
    if (!shell && !nativeBridge?.isDesktop()) return;
    const onExternalLinkClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      const anchor = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute("href") || "";
      if (!/^https?:\/\//i.test(href)) return;
      if (anchor.target !== "_blank" && anchor.origin === new URL(getServerUrl()).origin) return;
      if (shell) {
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        return;
      }
      e.preventDefault();
      nativeBridge?.openExternal(href);
    };
    document.addEventListener("click", onExternalLinkClick);
    return () => document.removeEventListener("click", onExternalLinkClick);
  }, []);
}
