import type { WorkEntry } from "../DesktopWorkLog";
import type { ChatMessageItem, TurnQuotaDelta, TurnStatusNote } from "../../types";
import { resolveMediaUrl } from "../../api";
import { splitInlineMedia } from "./chatMedia";

export function toMs(ts?: number): number {
  if (!ts) return 0;
  return ts > 1e12 ? ts : ts * 1000;
}

export interface GroupedAssistantTurn {
  kind: "assistant";
  id: string;
  /** Every row in this turn was folded into a later compaction summary. */
  compacted?: boolean;
  content: string;
  images: string[];
  /** Caption per resolved media URL, from the link text Jord wrote for it. */
  captions: Record<string, string>;
  timestamp: number;
  /** Timestamp of the user message that started this turn (for "Worked for"). */
  startTs?: number;
  model?: string | null;
  routineTitle?: string;
  streaming: boolean;
  turnStatus?: TurnStatusNote | null;
  quotaDelta?: TurnQuotaDelta | null;
  workEntries: WorkEntry[];
  totalTools: number;
  totalThoughts: number;
  toolNames: string[];
}

export type GroupedTurn =
  | { kind: "user"; id: string; message: ChatMessageItem }
  | { kind: "compaction"; id: string; message: ChatMessageItem }
  | GroupedAssistantTurn;

/**
 * Collapse consecutive intermediate assistant rows (tool calls & reasoning steps
 * saved as separate DB rows by Hermes) into one organized assistant turn with a
 * unified Working/Worked umbrella above the final response.
 */
export function groupMessagesIntoTurns(messages: ChatMessageItem[]): GroupedTurn[] {
  const turns: GroupedTurn[] = [];
  let pendingUserTs: number | undefined;

  for (const msg of messages) {
    if (msg.compaction) {
      turns.push({ kind: "compaction", id: msg.id, message: msg });
      continue;
    }
    if (msg.role === "user") {
      turns.push({ kind: "user", id: msg.id, message: msg });
      pendingUserTs = msg.timestamp;
      continue;
    }

    const last = turns[turns.length - 1];
    // Merge all consecutive routine-free assistant rows belonging to the same turn
    // (including multi-step turns where the model emits progress text alongside tool calls).
    const canMerge =
      last &&
      last.kind === "assistant" &&
      !msg.routineTitle &&
      !last.routineTitle &&
      !last.turnStatus;

    const target: GroupedAssistantTurn = canMerge
      ? last
      : {
          kind: "assistant",
          id: msg.id,
          content: "",
          images: [],
          captions: {},
          timestamp: msg.timestamp,
          startTs: msg.routineTitle
            ? undefined
            : msg.streaming && msg.timestamp
              ? msg.timestamp
              : pendingUserTs,
          model: msg.model,
          routineTitle: msg.routineTitle,
          streaming: Boolean(msg.streaming),
          compacted: Boolean(msg.compacted),
          workEntries: [],
          totalTools: 0,
          totalThoughts: 0,
          toolNames: [],
        };

    if (canMerge && !msg.compacted) target.compacted = false;
    if (!canMerge) {
      turns.push(target);
      if (!msg.routineTitle) pendingUserTs = undefined;
    }

    if (msg.reasoning && msg.reasoning.trim()) {
      target.workEntries.push({
        kind: "thought",
        id: `${msg.id}-thought`,
        text: msg.reasoning.trim(),
      });
      target.totalThoughts += 1;
    }

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      const prevEntry = target.workEntries[target.workEntries.length - 1];
      if (prevEntry && prevEntry.kind === "tools") {
        prevEntry.tools = [...prevEntry.tools, ...msg.toolCalls];
      } else {
        target.workEntries.push({
          kind: "tools",
          id: `${msg.id}-tools`,
          tools: [...msg.toolCalls],
        });
      }
      target.totalTools += msg.toolCalls.length;
      for (const tc of msg.toolCalls) {
        const label = tc.title || tc.name;
        if (label && !target.toolNames.includes(label)) {
          target.toolNames.push(label);
        }
      }
    }

    if (msg.images && msg.images.length > 0) {
      for (const img of msg.images) {
        if (!img) continue;
        const norm = resolveMediaUrl(img);
        if (!target.images.some((u) => resolveMediaUrl(u) === norm)) {
          target.images.push(img);
        }
      }
    }

    if (msg.content && msg.content.trim()) {
      const { cleanText, mediaUrls, captions } = splitInlineMedia(msg.content);
      Object.assign(target.captions, captions);
      for (const mUrl of mediaUrls) {
        const norm = resolveMediaUrl(mUrl);
        if (!target.images.some((u) => resolveMediaUrl(u) === norm)) {
          target.images.push(mUrl);
        }
      }
      if (cleanText) {
        target.content = target.content
          ? `${target.content}\n\n${cleanText}`
          : cleanText;
      }
    }

    if (msg.timestamp) target.timestamp = msg.timestamp;
    if (msg.model) target.model = msg.model;
    if (msg.quotaDelta) target.quotaDelta = msg.quotaDelta;
    if (msg.streaming) target.streaming = true;
    if (msg.turnStatus) {
      target.turnStatus = msg.turnStatus;
    } else if (msg.interrupted && !target.turnStatus) {
      target.turnStatus = { kind: "interrupted", label: "Interrupted" };
    }
  }

  return turns;
}

export function dayKey(ts?: number): string {
  if (!ts) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export function formatDayLabel(ts?: number): string {
  if (!ts) return "";
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((today - target) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
