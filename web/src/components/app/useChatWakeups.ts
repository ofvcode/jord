import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { useToast } from "@astryxdesign/core/Toast";
import { api } from "../../api";
import type { ChatSummary, SessionWakeup } from "../../types";

interface WakeupOptions {
  activeChatId: string | null;
  activeChatIdRef: MutableRefObject<string | null>;
  sessionWakeups: SessionWakeup[];
  setSessionWakeups: Dispatch<SetStateAction<SessionWakeup[]>>;
  setChats: Dispatch<SetStateAction<ChatSummary[]>>;
  showToastRef: MutableRefObject<ReturnType<typeof useToast>>;
  refreshChats: () => Promise<unknown>;
}

export function useChatWakeups({
  activeChatId, activeChatIdRef, sessionWakeups, setSessionWakeups, setChats, showToastRef, refreshChats,
}: WakeupOptions) {
  // A create response and its socket notification can arrive in either order.
  // Update the sidebar only after React has committed the actual list.
  const changedSession = useRef<string | null>(null);
  useEffect(() => {
    const sid = changedSession.current;
    changedSession.current = null;
    if (!sid || sid !== activeChatId || sessionWakeups.some((w) => w.sessionId !== sid)) return;
    setChats((cs) => cs.map((c) => c.id === activeChatId
      ? { ...c, wakeupCount: sessionWakeups.length, nextWakeup: sessionWakeups[0] ?? null }
      : c));
  }, [activeChatId, sessionWakeups]);

  const save = useCallback((sid: string, item: SessionWakeup) => {
    if (sid !== activeChatIdRef.current) {
      void refreshChats().catch(() => {});
      return;
    }
    changedSession.current = sid;
    setSessionWakeups((prev) =>
      [...prev.filter((w) => w.id !== item.id), item].sort((a, b) => a.fireAt - b.fireAt),
    );
  }, [refreshChats]);

  const handleCreateWakeup = useCallback(
    async (payload: Parameters<typeof api.createWakeup>[0] extends infer P ? Omit<P, "session_id"> : never) => {
      const sid = activeChatIdRef.current;
      if (!sid) return;
      try {
        const res = await api.createWakeup({ session_id: sid, ...payload });
        const created = res.wakeup;
        save(sid, created);
        showToastRef.current({ body: `Wakeup armed for ${created.fireAtLocal}`, type: "info" });
      } catch (err) {
        showToastRef.current({
          body: err instanceof Error ? err.message : "Could not arm wakeup",
          type: "error",
        });
      }
    },
    [save],
  );

  const handleUpdateWakeup = useCallback(
    async (wakeupId: string, payload: Parameters<typeof api.updateWakeup>[1]) => {
      const sid = activeChatIdRef.current;
      if (!sid) return;
      try {
        const res = await api.updateWakeup(wakeupId, { session_id: sid, ...payload });
        const updated = res.wakeup;
        save(sid, updated);
        showToastRef.current({ body: `Updated → ${updated.fireAtLocal}`, type: "info" });
      } catch (err) {
        showToastRef.current({
          body: err instanceof Error ? err.message : "Could not update wakeup",
          type: "error",
        });
      }
    },
    [save],
  );

  const handleCancelWakeup = useCallback(
    async (wakeupId: string) => {
      const sid = activeChatIdRef.current;
      changedSession.current = sid;
      setSessionWakeups((prev) => prev.filter((w) => w.id !== wakeupId));
      try {
        await api.cancelWakeup(wakeupId);
        showToastRef.current({ body: "Wakeup cancelled", type: "info" });
      } catch {
        showToastRef.current({ body: "Could not cancel wakeup", type: "error" });
        if (sid) {
          api
            .getWakeups(sid)
            .then((r) => {
              const restored = r.wakeups || [];
              if (activeChatIdRef.current === sid) {
                changedSession.current = sid;
                setSessionWakeups(restored);
              } else {
                void refreshChats().catch(() => {});
              }
            })
            .catch(() => {});
        }
      }
    },
    [refreshChats],
  );

  return { handleCreateWakeup, handleUpdateWakeup, handleCancelWakeup };
}
