import type { ActiveRunState, ChatMessageItem } from "../../types";
import { overlayActiveRun } from "./appHelpers.ts";

// The initial history and socket snapshot race each other. Keep any newer
// streamed text and tools, while still filling in earlier turns from disk.
export function mergeLiveHistory(
  history: ChatMessageItem[],
  current: ChatMessageItem[],
  liveId: string | null,
  snapshot: ActiveRunState | null | undefined,
  model: string,
): ChatMessageItem[] {
  const live = current.find((m) => m.id === liveId);
  if (live && snapshot?.runId === liveId && snapshot.running) {
    const merged = overlayActiveRun(history, snapshot, model);
    const saved = merged[merged.length - 1];
    // The HTTP response may be ahead of queued socket deltas. Keep the
    // socket's text so that the next delta is appended exactly once.
    merged[merged.length - 1] = {
      ...saved,
      ...live,
      toolCalls: (saved.toolCalls?.length ?? 0) > (live.toolCalls?.length ?? 0) ? saved.toolCalls : live.toolCalls,
    };
    return merged;
  }
  // A turn began or ended while loading. Only add rows absent from the
  // just-loaded history, keeping local prompts and cancellations intact.
  const ids = new Set(history.map((m) => m.id));
  const tail = history.slice(-4);
  const missing = current.filter((m) => {
    if (ids.has(m.id)) return false;
    if (m.streaming || m.interrupted || m.attachments?.length) return true;
    return !tail.some((row) =>
      row.role === m.role && row.content === m.content && Math.abs(row.timestamp - m.timestamp) < 2,
    );
  });
  return [...history, ...missing];
}
